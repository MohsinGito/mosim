import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { Keyframe } from "@/generated/Keyframe";
import { clipEnd, keyable } from "../engine/ops";
import { keyed } from "../engine/time";

/*
 * Keyframes in the editor (plan `studio-video`, Phase 6): once a setting has keys, changing it
 * sets the key at the playhead instead of the clip's plain value, so every slider in the
 * inspector keyframes without knowing about it.
 */

export const EASES: { id: Keyframe["ease"]; name: string }[] = [
  { id: "linear", name: "Even" },
  { id: "inOut", name: "Smooth" },
  { id: "in", name: "Speed up" },
  { id: "out", name: "Slow down" },
  { id: "hold", name: "Jump" },
];

/** Where the playhead is in a clip (clip-local µs), kept inside the clip. */
export const localAt = (clip: EditClip, t: number) =>
  Math.max(0, Math.min(clipEnd(clip) - clip.start - 1, Math.round(t - clip.start)));

/** A clip's plain value for a keyable property (the value keys start from). */
export function plainValue(clip: EditClip, prop: string): number {
  const m = /^effects\.([^.]+)\.(.+)$/.exec(prop);
  if (m) return clip.effects.find((e) => e.id === m[1])?.params[m[2] as string] ?? 0;
  let at: unknown = clip;
  for (const p of prop.split(".")) at = (at as Record<string, unknown> | undefined)?.[p];
  return typeof at === "number" ? at : 0;
}

/** The value a property has at clip-local time `local` (keys applied). */
export const valueAt = (clip: EditClip, prop: string, local: number) =>
  keyed(clip.keyframes[prop], local, plainValue(clip, prop));

/** The key at clip-local time `local` (within half a frame), if any. */
export function keyAt(clip: EditClip, prop: string, local: number, frame: number) {
  return clip.keyframes[prop]?.find((k) => Math.abs(k.t - local) <= frame / 2);
}

/** Puts a key at `local` with `value` (keeping the ease of a key already there). */
export function setKeyOp(
  clip: EditClip,
  prop: string,
  local: number,
  value: number,
  frame: number,
): EditOp {
  const there = keyAt(clip, prop, local, frame);
  return {
    op: "setKeyframe",
    clip: clip.id,
    prop,
    key: { t: there?.t ?? local, value, ease: there?.ease ?? "inOut" },
  };
}

/** Turns a key on or off at the playhead: on = the value the property has there now. */
export function toggleKeyOps(
  clip: EditClip,
  prop: string,
  playhead: number,
  frame: number,
): EditOp[] {
  const local = localAt(clip, playhead);
  const there = keyAt(clip, prop, local, frame);
  if (there) return [{ op: "removeKeyframe", clip: clip.id, prop, t: there.t }];
  return [setKeyOp(clip, prop, local, valueAt(clip, prop, local), frame)];
}

/**
 * Rewrites `set` ops on properties that have keys into keys at the playhead (other ops pass
 * through). `frame` is one frame in µs.
 */
export function keyAware(doc: EditDoc, ops: EditOp[], playhead: number, frame: number): EditOp[] {
  return ops.map((op) => {
    if (op.op !== "set" || typeof op.value !== "number") return op;
    const clip = doc.tracks.flatMap((t) => t.clips).find((c) => c.id === op.clip);
    if (!clip?.keyframes[op.path]?.length || !keyable(clip, op.path)) return op;
    return setKeyOp(clip, op.path, localAt(clip, playhead), op.value, frame);
  });
}

/** Every property of a clip that has keys, in a stable order. */
export const keyedProps = (clip: EditClip) =>
  Object.entries(clip.keyframes)
    .filter(([, keys]) => (keys?.length ?? 0) > 0)
    .map(([p]) => p)
    .sort();

const NAMES: Record<string, string> = {
  "transform.x": "Across",
  "transform.y": "Down",
  "transform.scale": "Zoom",
  "transform.rotate": "Rotate",
  "transform.opacity": "Opacity",
  "look.brightness": "Brightness",
  "look.contrast": "Contrast",
  "look.saturation": "Color",
  "look.warmth": "Warmth",
  volume: "Volume",
  speed: "Speed",
};

/** A property's name for people. */
export function propName(clip: EditClip, prop: string, effectName?: (kind: string) => string) {
  const m = /^effects\.([^.]+)\.(.+)$/.exec(prop);
  if (m) {
    const e = clip.effects.find((x) => x.id === m[1]);
    return `${e ? (effectName?.(e.kind) ?? e.kind) : m[1]} · ${m[2]}`;
  }
  return NAMES[prop] ?? prop;
}
