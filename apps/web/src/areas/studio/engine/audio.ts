import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { IndexTrackView } from "@/generated/IndexTrackView";
import type { MixClip, MixTrack } from "./mix";
import type { MixerMessage } from "./mixer.worklet";
import { clipEnd, PLAIN_MIX } from "./ops";
import { soundClips } from "./time";
import { type RangeReader, readRange } from "./video";

/*
 * Feeds the mixer while playing: for each clip that makes sound, the engine worker decodes its
 * sound (`AudioDecoder`) a little ahead of the playhead, converts it to the mixer's rate and the
 * clip's speed, and sends it with the timeline time it starts at.
 */

/** How far ahead of the playhead sound is decoded (µs). */
const AHEAD = 1_200_000;
/** Bytes per range request. */
const READ = 256 * 1024;
/** Exports: how far past the needed time packets are fed (µs). */
const FILL_LEAD = 250_000;
/** Exports: waits (20 ms each) with no sound back before the decoder is flushed anyway. */
const STALL = 50;

export interface SoundFile {
  url: string;
  track: IndexTrackView;
}

/** Resamples planar sound by `ratio` (source frames per output frame), linear. */
export function resample(ch: Float32Array[], ratio: number): Float32Array[] {
  if (Math.abs(ratio - 1) < 1e-6) return ch;
  const n = ch[0]?.length ?? 0;
  const len = Math.max(0, Math.floor(n / ratio));
  return ch.map((src) => {
    const out = new Float32Array(len);
    for (let i = 0; i < len; i++) {
      const x = i * ratio;
      const a = Math.floor(x);
      const f = x - a;
      const s0 = src[a] ?? 0;
      const s1 = src[a + 1] ?? s0;
      out[i] = s0 + (s1 - s0) * f;
    }
    return out;
  });
}

/** The mixer's view of the clips that make sound. */
export function mixClips(doc: EditDoc): MixClip[] {
  return soundClips(doc).map(({ clip: c, track, window }) => ({
    id: c.id,
    track: doc.tracks[track]?.id ?? "",
    clean: c.clean,
    ...(window ? { window } : {}),
    start: c.start,
    end: clipEnd(c),
    volume: c.volume,
    keys: c.keyframes.volume,
    fadeIn: c.fadeIn,
    fadeOut: c.fadeOut,
    duck: c.duck,
  }));
}

/** The mixer's channels: every track's mix (plain when it has none). */
export function mixTracks(doc: EditDoc): MixTrack[] {
  return doc.tracks.map((t) => ({ id: t.id, mix: t.mix ?? PLAIN_MIX }));
}

/** One clip's sound being decoded. */
export class ClipSound {
  private dec: AudioDecoder;
  /** Next sample (index) to feed. */
  private next: number;
  /** Source time (µs) sent up to; nothing before it is sent again. */
  private sent: number;
  private bytes: { start: number; buf: Uint8Array } | null = null;
  private reading = false;
  private flushed = false;
  /** `fill` waiting for the decoder. */
  private wake: (() => void) | null = null;
  dead = false;

  constructor(
    private clip: EditClip,
    private file: SoundFile,
    from: number,
    private rate: number,
    private send: (m: MixerMessage, transfer: Transferable[]) => void,
    private epoch: number,
    private read: RangeReader,
  ) {
    const t = file.track;
    this.dec = new AudioDecoder({
      output: (d) => this.output(d),
      error: () => {
        this.dead = true;
      },
    });
    this.dec.ondequeue = () => this.wake?.();
    this.dec.configure({
      codec: t.codec,
      sampleRate: t.sampleRate,
      numberOfChannels: t.channels,
      ...(t.description.length ? { description: new Uint8Array(t.description) } : {}),
    });
    // Start one packet early (AAC needs the one before to settle).
    let i = 0;
    while (i + 1 < t.pts.length && (t.pts[i + 1] as number) <= from) i++;
    this.next = Math.max(0, i - 1);
    this.sent = from;
  }

  /** Source time a timeline time maps to. */
  private source(t: number) {
    return this.clip.in + Math.round((t - this.clip.start) * this.clip.speed);
  }

  /** Feeds packets until the sound reaches timeline time `until`. */
  async feed(until: number) {
    if (this.reading || this.dead) return;
    const t = this.file.track;
    const stop = Math.min(this.clip.out, this.source(until));
    this.reading = true;
    try {
      while (!this.dead && this.next < t.pts.length && (t.pts[this.next] as number) < stop) {
        if (this.dec.decodeQueueSize > 16) break;
        const i = this.next;
        const off = t.offset[i] as number;
        const size = t.size[i] as number;
        let b = this.bytes;
        if (!b || off < b.start || off + size > b.start + b.buf.length) {
          b = { start: off, buf: await this.read(this.file.url, off, off + Math.max(size, READ)) };
          this.bytes = b;
        }
        if (this.dead) return;
        this.dec.decode(
          new EncodedAudioChunk({
            type: "key",
            timestamp: t.pts[i] as number,
            duration: t.dur[i] as number,
            data: b.buf.subarray(off - b.start, off - b.start + size),
          }),
        );
        this.next = i + 1;
      }
    } catch {
      this.dead = true;
    } finally {
      this.reading = false;
    }
  }

  /**
   * Exports: decodes until the sound reaches timeline time `until` (or the file or clip ends),
   * waiting for the decoder's output.
   */
  async fill(until: number): Promise<void> {
    const t = this.file.track;
    const target = Math.min(this.clip.out, this.source(until));
    let waits = 0;
    for (;;) {
      // Packets a little past `until`, so the decoder never has to be flushed mid-clip: a flush
      // resets it, and the next packet then starts cold (a click at every stretch).
      await this.feed(until + FILL_LEAD);
      if (this.dead || this.sent >= target - 1) return;
      const fileEnd = this.next >= t.pts.length || (t.pts[this.next] as number) >= this.clip.out;
      if ((fileEnd || waits > STALL) && this.dec.decodeQueueSize === 0) {
        // The decoder may hold its last packets back until told nothing more is coming.
        if (this.flushed) return;
        this.flushed = true;
        await this.dec.flush().catch(() => {
          this.dead = true;
        });
        continue;
      }
      this.flushed = false;
      waits++;
      // Until the decoder hands back sound or takes more packets.
      await new Promise<void>((r) => {
        const done = () => {
          this.wake = null;
          clearTimeout(timer);
          r();
        };
        const timer = setTimeout(done, 20);
        this.wake = done;
      });
    }
  }

  private output(d: AudioData) {
    this.wake?.();
    try {
      const n = d.numberOfFrames;
      const rate = d.sampleRate;
      const start = d.timestamp;
      const end = start + (n / rate) * 1e6;
      // Only what's new and inside the clip.
      const from = Math.max(start, this.sent, this.clip.in);
      const to = Math.min(end, this.clip.out);
      if (to <= from || this.dead) return;
      const a = Math.round(((from - start) * rate) / 1e6);
      const b = Math.min(n, Math.round(((to - start) * rate) / 1e6));
      if (b <= a) return;
      const chans = Math.min(2, d.numberOfChannels);
      const ch: Float32Array[] = [];
      for (let c = 0; c < chans; c++) {
        const all = new Float32Array(n);
        d.copyTo(all, { planeIndex: c, format: "f32-planar" });
        ch.push(all.slice(a, b));
      }
      const out = resample(ch, (rate * this.clip.speed) / this.rate);
      this.sent = to;
      const t0 = this.clip.start + (from - this.clip.in) / this.clip.speed;
      this.send(
        { type: "pcm", epoch: this.epoch, clip: this.clip.id, t0, ch: out },
        out.map((x) => x.buffer),
      );
    } finally {
      d.close();
    }
  }

  close() {
    this.dead = true;
    if (this.dec.state !== "closed") this.dec.close();
  }
}

export class AudioFeed {
  private files = new Map<string, SoundFile>();
  private live = new Map<string, ClipSound>();
  /** Clips whose sound failed this play (not tried again until the next). */
  private failed = new Set<string>();
  private port: MessagePort | null = null;
  private rate = 48_000;
  private epoch = 0;
  private playing = false;

  constructor(private read: RangeReader = readRange) {}

  connect(port: MessagePort, rate: number) {
    this.port = port;
    this.rate = rate;
  }

  /** A file's sound track (videos with sound, sound files). */
  addFile(path: string, file: SoundFile) {
    this.files.set(path, file);
  }

  private send = (m: MixerMessage, transfer: Transferable[]) => {
    this.port?.postMessage(m, transfer);
  };

  /** Starts a play (matching the mixer's epoch) at timeline time `t`. */
  start(epoch: number) {
    this.stop();
    this.failed.clear();
    this.epoch = epoch;
    this.playing = true;
  }

  stop() {
    this.playing = false;
    for (const s of this.live.values()) s.close();
    this.live.clear();
  }

  /** Keeps sound decoded ahead of `t` for every clip under or near it. */
  tick(doc: EditDoc, t: number) {
    if (!this.playing || !this.port) return;
    const near = new Set<string>();
    for (const { clip } of soundClips(doc)) {
      if (clip.source.kind !== "media") continue;
      const end = clipEnd(clip);
      if (end <= t || clip.start > t + AHEAD) continue;
      const file = this.files.get(clip.source.path);
      if (!file || this.failed.has(clip.id)) continue;
      near.add(clip.id);
      let s = this.live.get(clip.id);
      if (!s) {
        const from = clip.in + Math.round((Math.max(t, clip.start) - clip.start) * clip.speed);
        try {
          s = new ClipSound(clip, file, from, this.rate, this.send, this.epoch, this.read);
        } catch {
          this.failed.add(clip.id);
          continue;
        }
        this.live.set(clip.id, s);
      }
      void s.feed(t + AHEAD);
    }
    for (const [id, s] of this.live) {
      if (!near.has(id) || s.dead) {
        if (s.dead) this.failed.add(id);
        s.close();
        this.live.delete(id);
      }
    }
  }
}
