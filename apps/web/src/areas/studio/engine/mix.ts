import type { ClipClean } from "@/generated/ClipClean";
import type { Keyframe } from "@/generated/Keyframe";
import type { TrackMix } from "@/generated/TrackMix";
import { CLEAN_DELAY, Cleaner, Compressor, Eq, Reverb } from "./dsp";
import { keyed } from "./time";

/*
 * Mixing, shared by the live mixer (`mixer.worklet.ts`) and exports (which mix offline, block by
 * block, the same way): every clip's sound with its volume, volume keys, fades, ducking and
 * clean-up, through its track's channel, into the master.
 */

/** Frames per block (the `AudioWorklet` render quantum; exports use the same). */
export const BLOCK = 128;

export interface MixClip {
  id: string;
  /** The track whose channel it plays through. */
  track: string;
  start: number;
  end: number;
  volume: number;
  keys: Keyframe[] | undefined;
  fadeIn: number;
  fadeOut: number;
  /** How far it goes quieter while other clips make sound (0..1). */
  duck: number;
  clean: ClipClean;
  /** Inside a compound clip: heard only from `from` to `to` (timeline µs), times `outer`. */
  window?: { from: number; to: number; outer: number };
}

/** Decoded sound of one clip from timeline time `t0` (µs), at the mix's rate and the clip's speed. */
export interface Seg {
  epoch: number;
  clip: string;
  t0: number;
  ch: Float32Array[];
}

export function gain(c: MixClip, t: number): number {
  const w = c.window;
  if (w && (t < w.from || t >= w.to)) return 0;
  const local = t - c.start;
  let g = keyed(c.keys, local, c.volume);
  if (c.fadeIn > 0 && local < c.fadeIn) g *= Math.max(0, local / c.fadeIn);
  const left = c.end - t;
  if (c.fadeOut > 0 && left < c.fadeOut) g *= Math.max(0, left / c.fadeOut);
  return w ? g * w.outer : g;
}

/** A track's mixer channel, by track id. */
export interface MixTrack {
  id: string;
  mix: TrackMix;
}

/** Peak levels (0..1+) since the last read: each track's and the whole mix's left and right. */
export interface Meters {
  tracks: Record<string, number>;
  master: [number, number];
}

interface Bus {
  l: Float32Array;
  r: Float32Array;
  eq: Eq;
  comp: Compressor;
  peak: number;
  used: boolean;
}

/**
 * The mix (plan `studio-video`, Phase 6 item 6): each clip's sound (cleaned up when asked) with
 * its volume, keys, fades and ducking goes into its track's channel (EQ, compressor, volume, pan
 * and a reverb send); the channels and the room reverb sum into the master, which a limiter keeps
 * from clipping. The live mixer and exports both run this, block by block.
 */
export class Mixer {
  private clips = new Map<string, MixClip>();
  private tracks = new Map<string, TrackMix>();
  /** 0..1: how much other sound is playing now (smoothed), for ducking. */
  private voice = 0;
  private buses = new Map<string, Bus>();
  private cleaners = new Map<string, Cleaner>();
  private reverb: Reverb;
  private limiter: Limiter;
  private epoch = -1;
  private cl = new Float32Array(BLOCK);
  private cr = new Float32Array(BLOCK);
  private al = new Float32Array(BLOCK);
  private ar = new Float32Array(BLOCK);
  private sendL = new Float32Array(BLOCK);
  private sendR = new Float32Array(BLOCK);
  private prime = [new Float32Array(CLEAN_DELAY), new Float32Array(CLEAN_DELAY)];
  private primeOut = [new Float32Array(CLEAN_DELAY), new Float32Array(CLEAN_DELAY)];
  private peaks: [number, number] = [0, 0];

  constructor(readonly rate: number) {
    this.reverb = new Reverb(rate);
    this.limiter = new Limiter(0.98, rate, 60);
  }

  setClips(clips: readonly MixClip[]) {
    this.clips = new Map(clips.map((c) => [c.id, c]));
    for (const id of this.cleaners.keys()) if (!this.clips.has(id)) this.cleaners.delete(id);
  }

  setTracks(tracks: readonly MixTrack[]) {
    this.tracks = new Map(tracks.map((t) => [t.id, t.mix]));
  }

  /** Peaks since the last call. */
  meters(): Meters {
    const tracks: Record<string, number> = {};
    for (const [id, b] of this.buses) {
      tracks[id] = b.peak;
      b.peak = 0;
    }
    const master: [number, number] = [...this.peaks];
    this.peaks = [0, 0];
    return { tracks, master };
  }

  private bus(id: string): Bus {
    let b = this.buses.get(id);
    if (!b) {
      b = {
        l: new Float32Array(BLOCK),
        r: new Float32Array(BLOCK),
        eq: new Eq(this.rate),
        comp: new Compressor(this.rate),
        peak: 0,
        used: false,
      };
      this.buses.set(id, b);
    }
    if (!b.used) {
      b.l.fill(0);
      b.r.fill(0);
      b.used = true;
    }
    return b;
  }

  /** A clip's own sound from its segments, `ahead` frames past timeline time `t`. */
  private read(
    segs: readonly Seg[],
    t: number,
    ahead: number,
    l: Float32Array,
    r: Float32Array,
    n: number,
    skip: number,
  ) {
    l.fill(0, 0, n);
    r.fill(0, 0, n);
    for (const s of segs) {
      const len = s.ch[0]?.length ?? 0;
      const off = Math.round(((t - s.t0) * this.rate) / 1e6) + ahead;
      const sl = s.ch[0] as Float32Array;
      const sr = s.ch[1] ?? sl;
      for (let j = Math.max(0, -off, skip); j < n; j++) {
        const k = off + j;
        if (k >= len) break;
        l[j] = (l[j] as number) + (sl[k] as number);
        r[j] = (r[j] as number) + (sr[k] as number);
      }
    }
  }

  /**
   * Adds one block at timeline time `t` (µs) into `left`/`right` (`n` ≤ `BLOCK` frames; `skip`
   * frames at the start are left alone). Answers the segments still needed (those not finished
   * by `t`).
   */
  block(
    segs: readonly Seg[],
    epoch: number,
    t: number,
    left: Float32Array,
    right: Float32Array,
    n: number,
    skip: number,
  ): Seg[] {
    // A new play: clean-up starts afresh (it only knows sound that follows on).
    if (epoch !== this.epoch) {
      this.epoch = epoch;
      this.cleaners.clear();
    }
    const clips = this.clips;
    const byClip = new Map<string, Seg[]>();
    const keep: Seg[] = [];
    for (const s of segs) {
      const len = s.ch[0]?.length ?? 0;
      const off = Math.round(((t - s.t0) * this.rate) / 1e6);
      if (off >= len || s.epoch < epoch) continue;
      keep.push(s);
      if (s.epoch !== epoch || off + n + CLEAN_DELAY <= 0) continue;
      const list = byClip.get(s.clip);
      if (list) list.push(s);
      else byClip.set(s.clip, [s]);
    }
    // Is any clip that doesn't duck making sound now? Ducked music follows it smoothly.
    let speaking = false;
    for (const [id, list] of byClip) {
      const c = clips.get(id);
      if (!c || c.duck > 0 || gain(c, t) <= 0.001) continue;
      if (
        list.some((s) => {
          const off = Math.round(((t - s.t0) * this.rate) / 1e6);
          return off >= 0 && off < (s.ch[0]?.length ?? 0);
        })
      ) {
        speaking = true;
        break;
      }
    }
    // About 40 ms down, 150 ms back up (blocks of 128 frames).
    this.voice += ((speaking ? 1 : 0) - this.voice) * (speaking ? 0.07 : 0.02);
    for (const b of this.buses.values()) b.used = false;
    const { cl, cr, al, ar } = this;
    for (const [id, list] of byClip) {
      const c = clips.get(id);
      if (!c) continue;
      const g = gain(c, t) * (c.duck > 0 ? 1 - c.duck * this.voice : 1);
      const cleaning = c.clean.gate > 0 || c.clean.denoise > 0;
      if (cleaning) {
        let k = this.cleaners.get(id);
        if (!k) {
          // Prime with the sound just before the look-ahead so the first block lines up.
          k = new Cleaner(this.rate);
          this.cleaners.set(id, k);
          const [pl, pr] = this.prime as [Float32Array, Float32Array];
          const [ql, qr] = this.primeOut as [Float32Array, Float32Array];
          for (let at = 0; at < CLEAN_DELAY; at += BLOCK) {
            const m = Math.min(BLOCK, CLEAN_DELAY - at);
            this.read(list, t, at, al, ar, m, 0);
            pl.set(al.subarray(0, m), at);
            pr.set(ar.subarray(0, m), at);
          }
          k.run(pl, pr, ql, qr, CLEAN_DELAY, c.clean.denoise, 0);
        }
        this.read(list, t, CLEAN_DELAY, al, ar, n, 0);
        k.run(al, ar, cl, cr, n, c.clean.denoise, c.clean.gate);
      } else {
        if (g <= 0) continue;
        this.read(list, t, 0, cl, cr, n, skip);
      }
      if (g <= 0) continue;
      const b = this.bus(this.tracks.has(c.track) ? c.track : "");
      for (let j = skip; j < n; j++) {
        b.l[j] = (b.l[j] as number) + (cl[j] as number) * g;
        b.r[j] = (b.r[j] as number) + (cr[j] as number) * g;
      }
    }
    // Channels into the master.
    const { sendL, sendR } = this;
    sendL.fill(0, 0, n);
    sendR.fill(0, 0, n);
    let sent = false;
    for (const [id, b] of this.buses) {
      if (!b.used) continue;
      const m = this.tracks.get(id) ?? PLAIN;
      b.eq.run(b.l, b.r, n, m.low, m.mid, m.high);
      b.comp.run(b.l, b.r, n, m.compress);
      // Balance: the far side comes down, the centre stays as it was.
      const gl = m.volume * (m.pan > 0 ? 1 - m.pan : 1);
      const gr = m.volume * (m.pan < 0 ? 1 + m.pan : 1);
      let peak = b.peak;
      for (let j = skip; j < n; j++) {
        const l = (b.l[j] as number) * gl;
        const r = (b.r[j] as number) * gr;
        peak = Math.max(peak, Math.abs(l), Math.abs(r));
        left[j] = (left[j] as number) + l;
        if (right !== left) right[j] = (right[j] as number) + r;
        if (m.reverb > 0) {
          sendL[j] = (sendL[j] as number) + l * m.reverb;
          sendR[j] = (sendR[j] as number) + r * m.reverb;
        }
      }
      if (m.reverb > 0) sent = true;
      b.peak = peak;
    }
    this.reverb.run(sendL, sendR, left, right === left ? sendL : right, n, sent);
    const ls = left.subarray(skip, n);
    const rs = right === left ? ls : right.subarray(skip, n);
    this.limiter.run(ls, rs, 1);
    let [pl, pr] = this.peaks;
    for (let j = 0; j < ls.length; j++) {
      pl = Math.max(pl, Math.abs(ls[j] as number));
      pr = Math.max(pr, Math.abs(rs[j] as number));
    }
    this.peaks = [pl, pr];
    return keep;
  }
}

const PLAIN: TrackMix = { volume: 1, pan: 0, low: 0, mid: 0, high: 0, compress: 0, reverb: 0 };

/**
 * A peak limiter for exports: the gain drops at once to keep every sample under `ceiling`
 * (linear) and comes back over about `releaseMs`. Stereo-linked.
 */
export class Limiter {
  private g = 1;
  private release: number;

  constructor(
    private ceiling: number,
    rate: number,
    releaseMs = 80,
  ) {
    this.release = 1 - Math.exp(-1 / ((releaseMs / 1000) * rate));
  }

  /** Applies `gain` then limits, in place. */
  run(left: Float32Array, right: Float32Array, gain: number) {
    for (let i = 0; i < left.length; i++) {
      const l = (left[i] as number) * gain;
      const r = (right[i] as number) * gain;
      const peak = Math.max(Math.abs(l), Math.abs(r));
      const want = peak > this.ceiling ? this.ceiling / peak : 1;
      if (want < this.g) this.g = want;
      else this.g += (want - this.g) * this.release;
      left[i] = l * this.g;
      right[i] = r * this.g;
    }
  }
}
