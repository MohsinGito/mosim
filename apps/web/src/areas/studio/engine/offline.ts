import type { EditDoc } from "@/generated/EditDoc";
import { ClipSound, mixClips, mixTracks, type SoundFile } from "./audio";
import { BLOCK, Mixer, type Seg } from "./mix";
import type { MixerMessage } from "./mixer.worklet";
import { clipEnd } from "./ops";
import { soundClips } from "./time";
import { type RangeReader, readRange } from "./video";

/*
 * The edit's sound mixed offline for exports, a stretch at a time: each clip's sound is decoded
 * just ahead of where the mix is (memory stays flat however long the edit), then mixed block by
 * block exactly as the live mixer does.
 */

/** How far ahead of the mix a clip's decoder is started (µs). */
const WARM = 500_000;
/** Sound decoded past the stretch for the clean-up's look-ahead (µs, more than `CLEAN_DELAY`). */
const CLEAN_AHEAD = 20_000;

export class OfflineMix {
  private mixer: Mixer;
  private sounds = new Map<string, ClipSound>();
  private failed = new Set<string>();
  private segs: Seg[] = [];
  /** Frames mixed so far. */
  private frame = 0;

  constructor(
    private doc: EditDoc,
    private files: ReadonlyMap<string, SoundFile>,
    readonly rate: number,
    private read: RangeReader = readRange,
  ) {
    this.mixer = new Mixer(rate);
    this.mixer.setClips(mixClips(doc));
    this.mixer.setTracks(mixTracks(doc));
  }

  /** Timeline time (µs) of the next frame. */
  get time() {
    return (this.frame / this.rate) * 1e6;
  }

  private send = (m: MixerMessage) => {
    if (m.type === "pcm" && m.ch.length) {
      this.segs.push({ epoch: 0, clip: m.clip, t0: m.t0, ch: m.ch });
    }
  };

  /** The next `n` frames (stereo). */
  async next(n: number): Promise<[Float32Array, Float32Array]> {
    const t0 = this.time;
    const t1 = t0 + (n / this.rate) * 1e6;
    const near = new Set<string>();
    for (const { clip } of soundClips(this.doc)) {
      if (clip.source.kind !== "media") continue;
      const end = clipEnd(clip);
      if (end <= t0 || clip.start > t1 + WARM) continue;
      const file = this.files.get(clip.source.path);
      if (!file || this.failed.has(clip.id)) continue;
      near.add(clip.id);
      let s = this.sounds.get(clip.id);
      if (!s) {
        const from = clip.in + Math.round((Math.max(t0, clip.start) - clip.start) * clip.speed);
        try {
          s = new ClipSound(clip, file, from, this.rate, this.send, 0, this.read);
        } catch {
          this.failed.add(clip.id);
          continue;
        }
        this.sounds.set(clip.id, s);
      }
      // A little past the stretch: clean-up listens ahead.
      await s.fill(Math.min(t1 + CLEAN_AHEAD, end));
      if (s.dead) this.failed.add(clip.id);
    }
    for (const [id, s] of this.sounds) {
      if (!near.has(id) || s.dead) {
        s.close();
        this.sounds.delete(id);
      }
    }
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let at = 0; at < n; at += BLOCK) {
      const m = Math.min(BLOCK, n - at);
      const t = ((this.frame + at) / this.rate) * 1e6;
      this.segs = this.mixer.block(
        this.segs,
        0,
        t,
        left.subarray(at, at + m),
        right.subarray(at, at + m),
        m,
        0,
      );
    }
    this.frame += n;
    return [left, right];
  }

  close() {
    for (const s of this.sounds.values()) s.close();
    this.sounds.clear();
    this.segs = [];
  }
}
