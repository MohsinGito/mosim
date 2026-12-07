import type { ClipLook } from "@/generated/ClipLook";
import type { ClipTransform } from "@/generated/ClipTransform";
import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditTrack } from "@/generated/EditTrack";
import type { Keyframe } from "@/generated/Keyframe";
import { clipEnd, timed } from "./ops";

/*
 * What plays at a time: the clips under the playhead, their source time, and their keyframed
 * values. Pure, shared by the engine worker, the audio planner and the timeline.
 */

/** A clip under the playhead, with the values it has at that moment. */
export interface Active {
  clip: EditClip;
  track: number;
  /** Source time (µs) the clip shows. */
  source: number;
  transform: ClipTransform;
  look: ClipLook;
  volume: number;
  /** Fade in/out multiplier, 0..1. */
  fade: number;
  /** Timeline time since the clip started (µs). */
  local: number;
  /**
   * A compound clip draws its inside as a group: `open` starts it, the clips inside follow,
   * `close` draws the group with the compound's own frame, look and effects.
   */
  mark?: "open" | "close";
}

const eased = (ease: Keyframe["ease"], u: number) => {
  switch (ease) {
    case "in":
      return u * u;
    case "out":
      return 1 - (1 - u) * (1 - u);
    case "inOut":
      return u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) * (1 - u);
    case "hold":
      return 0;
    default:
      return u;
  }
};

/** A keyframed value at clip-local time `t`, or `base` without keys. */
export function keyed(keys: readonly Keyframe[] | undefined, t: number, base: number): number {
  if (!keys?.length) return base;
  const first = keys[0] as Keyframe;
  if (t <= first.t) return first.value;
  for (let i = 1; i < keys.length; i++) {
    const b = keys[i] as Keyframe;
    if (t < b.t) {
      const a = keys[i - 1] as Keyframe;
      return a.value + (b.value - a.value) * eased(a.ease, (t - a.t) / (b.t - a.t));
    }
  }
  return (keys[keys.length - 1] as Keyframe).value;
}

/** Samples of a ramp's running total (normalized 0..1), per keys list. */
const RAMP_STEPS = 128;
const ramps = new WeakMap<readonly Keyframe[], Map<number, Float64Array>>();

/**
 * A speed ramp (plan `studio-video`, Phase 6): `speed` keys shape how fast the clip plays over
 * its length while it keeps its length and its in and out points. Answers the share (0..1) of
 * the clip's file span shown by clip-local time `local`. A key at 0 holds the picture there.
 */
export function rampShare(keys: readonly Keyframe[], len: number, local: number): number {
  let byLen = ramps.get(keys);
  if (!byLen) {
    byLen = new Map();
    ramps.set(keys, byLen);
  }
  let table = byLen.get(len);
  if (!table) {
    table = new Float64Array(RAMP_STEPS + 1);
    let total = 0;
    for (let i = 0; i < RAMP_STEPS; i++) {
      // Midpoint of each step, in clip-local time of a clip `len` long… keys are in µs, so the
      // table is built for this length.
      const t = ((i + 0.5) / RAMP_STEPS) * len;
      total += Math.max(0, keyed(keys, t, 1));
      table[i + 1] = total;
    }
    for (let i = 0; i <= RAMP_STEPS; i++)
      table[i] = total > 0 ? (table[i] as number) / total : i / RAMP_STEPS;
    byLen.set(len, table);
  }
  const x = Math.max(0, Math.min(1, local / Math.max(1, len))) * RAMP_STEPS;
  const i = Math.min(RAMP_STEPS - 1, Math.floor(x));
  const a = table[i] as number;
  const b = table[i + 1] as number;
  return a + (b - a) * (x - i);
}

/** Whether a clip has a speed ramp (its sound is left out: it can't follow the ramp). */
export const ramped = (c: EditClip) => (c.keyframes.speed?.length ?? 0) > 0;

/** The file time a clip shows at clip-local time `local` (speed, ramp and direction applied). */
export function sourceAt(clip: EditClip, local: number): number {
  let into = Math.round(local * clip.speed);
  if (ramped(clip)) {
    const len = clipEnd(clip) - clip.start;
    into = Math.round(
      rampShare(clip.keyframes.speed as Keyframe[], len, local) * (clip.out - clip.in),
    );
  }
  return clip.reverse ? clip.out - 1 - into : clip.in + into;
}

/** How fast the file plays at clip-local time `local` (file µs per timeline µs). */
export function rateAt(clip: EditClip, local: number): number {
  if (!ramped(clip)) return clip.speed;
  const len = clipEnd(clip) - clip.start;
  const d = Math.max(1, len / RAMP_STEPS);
  return Math.abs(sourceAt(clip, local + d) - sourceAt(clip, local)) / d;
}

/** The clip's values at timeline time `t` (it must be under the playhead). */
export function activeAt(clip: EditClip, track: number, t: number): Active {
  const local = t - clip.start;
  const k = clip.keyframes;
  const tr = clip.transform;
  const lk = clip.look;
  const len = clipEnd(clip) - clip.start;
  let fade = 1;
  if (clip.fadeIn > 0 && local < clip.fadeIn) fade = local / clip.fadeIn;
  if (clip.fadeOut > 0 && local > len - clip.fadeOut) {
    fade = Math.min(fade, (len - local) / clip.fadeOut);
  }
  return {
    clip,
    track,
    // A reversed clip runs from its out point back to its in point; a ramp reshapes the pace.
    source: sourceAt(clip, local),
    transform: {
      ...tr,
      x: keyed(k["transform.x"], local, tr.x),
      y: keyed(k["transform.y"], local, tr.y),
      scale: keyed(k["transform.scale"], local, tr.scale),
      rotate: keyed(k["transform.rotate"], local, tr.rotate),
      opacity: keyed(k["transform.opacity"], local, tr.opacity),
    },
    look: {
      brightness: keyed(k["look.brightness"], local, lk.brightness),
      contrast: keyed(k["look.contrast"], local, lk.contrast),
      saturation: keyed(k["look.saturation"], local, lk.saturation),
      warmth: keyed(k["look.warmth"], local, lk.warmth),
    },
    volume: keyed(k.volume, local, clip.volume),
    fade: Math.max(0, Math.min(1, fade)),
    local,
  };
}

/** The clip on a track under time `t` (clips are sorted and don't overlap). */
export function clipAt(clips: readonly EditClip[], t: number): EditClip | undefined {
  let lo = 0;
  let hi = clips.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = clips[mid] as EditClip;
    if (t < c.start) hi = mid - 1;
    else if (t >= clipEnd(c)) lo = mid + 1;
    else return c;
  }
  return undefined;
}

/** The clip before `c` on its track when it ends exactly where `c` starts. */
export function touching(clips: readonly EditClip[], c: EditClip): EditClip | undefined {
  const i = clips.indexOf(c);
  const prev = i > 0 ? clips[i - 1] : undefined;
  return prev && clipEnd(prev) === c.start ? prev : undefined;
}

const smooth = (u: number) => u * u * (3 - 2 * u);

/**
 * The layers a clip in its transition shows: the clip before keeps going under it (its file past
 * its end, or its last frame) while the transition brings the new one in.
 */
function inTransition(doc: EditDoc, track: EditTrack, i: number, c: EditClip, t: number): Active[] {
  const b = activeAt(c, i, t);
  const tr = c.transition;
  const local = t - c.start;
  const prev = tr && local < tr.duration ? touching(track.clips, c) : undefined;
  if (!tr || !prev) return [b];
  const u = Math.max(0, Math.min(1, local / tr.duration));
  const a = activeAt(prev, i, t);
  const d = timed(prev);
  if (d !== null) a.source = Math.max(0, Math.min(a.source, d - 1));
  a.fade = prev.fadeOut > 0 ? 0 : 1;
  const w = doc.settings.width;
  switch (tr.kind) {
    case "black":
      if (u < 0.5) {
        a.fade *= 1 - 2 * u;
        return [a];
      }
      b.fade *= 2 * u - 1;
      return [b];
    case "slide": {
      const e = smooth(u);
      a.transform.x -= e * w;
      b.transform.x += (1 - e) * w;
      return [a, b];
    }
    case "zoom": {
      const e = 1 - (1 - u) * (1 - u);
      b.transform.scale *= 1 + 0.35 * (1 - e);
      b.fade *= u;
      return [a, b];
    }
    default:
      b.fade *= u;
      return [a, b];
  }
}

/** Picture layers under the playhead, bottom first (hidden tracks left out). */
export function layersAt(doc: EditDoc, t: number): Active[] {
  const out: Active[] = [];
  doc.tracks.forEach((track, i) => {
    if (track.hidden || track.kind === "audio") return;
    const c = clipAt(track.clips, t);
    if (!c) return;
    for (const a of inTransition(doc, track, i, c, t)) {
      if (a.clip.source.kind !== "compound") {
        out.push(a);
        continue;
      }
      // The inside at the compound's own time (it plays at speed 1).
      out.push({ ...a, mark: "open" });
      const inner = { ...doc, tracks: a.clip.source.tracks };
      out.push(...layersAt(inner, a.source));
      out.push({ ...a, mark: "close" });
    }
  });
  return out;
}

/** Clips that start within `ahead` µs after `t` on picture tracks (to warm their decoders). */
export function upcoming(doc: EditDoc, t: number, ahead: number): EditClip[] {
  const out: EditClip[] = [];
  for (const track of doc.tracks) {
    if (track.hidden || track.kind === "audio") continue;
    for (const c of track.clips) {
      if (c.start > t && c.start <= t + ahead) out.push(c);
      if (c.source.kind === "compound" && c.start <= t + ahead && clipEnd(c) > t) {
        // Clips inside, by when they start on the outer timeline.
        const shift = c.start - c.in;
        for (const i of c.source.tracks) {
          if (i.hidden || i.kind === "audio") continue;
          for (const x of i.clips) {
            const at = x.start + shift;
            if (at > t && at <= t + ahead && at < clipEnd(c)) out.push(x);
          }
        }
      }
    }
  }
  return out;
}

/** A clip that makes sound, with the track (index) whose channel it plays through. */
export interface SoundClip {
  clip: EditClip;
  track: number;
  /** Inside a compound clip: heard only from `from` to `to`, times `outer` (its volume). */
  window?: { from: number; to: number; outer: number };
}

/** Every clip that makes sound: sound tracks and the videos' own sound (unmuted tracks). */
export function soundClips(doc: EditDoc): SoundClip[] {
  const out: SoundClip[] = [];
  doc.tracks.forEach((track, i) => {
    if (track.muted || track.kind === "text") return;
    // Reversed and speed-ramped clips are silent.
    for (const c of track.clips) {
      if (c.source.kind === "media" && !c.reverse && !ramped(c)) out.push({ clip: c, track: i });
      if (c.source.kind !== "compound") continue;
      // A compound's sound: the clips inside, moved to the outer timeline, heard while it plays.
      const shift = c.start - c.in;
      const window = { from: c.start, to: clipEnd(c), outer: c.volume };
      for (const inner of c.source.tracks) {
        if (inner.muted || inner.kind === "text") continue;
        for (const x of inner.clips) {
          if (x.source.kind !== "media" || x.reverse || ramped(x)) continue;
          if (clipEnd(x) + shift <= window.from || x.start + shift >= window.to) continue;
          out.push({ clip: { ...x, start: x.start + shift }, track: i, window });
        }
      }
    }
  });
  return out;
}

/** `m:ss.ff` (frames) for the play deck. */
export function timecode(t: number, fps: number): string {
  const s = Math.max(0, t) / 1_000_000;
  const m = Math.floor(s / 60);
  const sec = Math.floor(s % 60);
  const f = Math.floor((s % 1) * fps + 1e-6);
  return `${m}:${String(sec).padStart(2, "0")}.${String(f).padStart(2, "0")}`;
}
