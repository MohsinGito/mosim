import {
  anchored,
  type BakedMove,
  type BuiltBody,
  CH,
  CHANNELS,
  type CurveChannel,
  type CurveKey,
  type CurveSet,
  feelTiming,
  fineValue,
  type MoveFile,
  sortKeys,
  timeOfFrame,
  wrapDeg,
} from "@mosim/runtime/rig";

/**
 * Keying a joint at a frame (doc 19, Animate): pick a part, turn, move, size or shear it, and the move
 * keeps that change at the frame on screen. Changes are written as fine curve keys (`move.curves`,
 * a change on top of the poses), easing back to nothing at the poses either side, so a tweak at
 * one frame stays at that frame.
 */

/** The channels a part can be keyed on from the stage and the inspector. */
export const KEYED_CHANNELS = ["rotate", "x", "y", "scaleX", "scaleY", "shearX", "shearY"] as const;
export type KeyedChannel = (typeof KEYED_CHANNELS)[number];

const INDEX: Record<CurveChannel, number> = {
  rotate: CH.rotate,
  x: CH.x,
  y: CH.y,
  scaleX: CH.scaleX,
  scaleY: CH.scaleY,
  shearX: CH.shearX,
  shearY: CH.shearY,
};

const round = (v: number, ch: CurveChannel) =>
  ch.startsWith("scale") ? Math.round(v * 1000) / 1000 : Math.round(v * 10) / 10;

/** A curve set without empty channels or joints. */
function clean(set: CurveSet): CurveSet {
  const out: CurveSet = {};
  for (const [joint, chans] of Object.entries(set)) {
    const kept: Partial<Record<CurveChannel, CurveKey[]>> = {};
    for (const [ch, keys] of Object.entries(chans) as [CurveChannel, CurveKey[] | undefined][]) {
      if (keys?.length) kept[ch] = keys;
    }
    if (Object.keys(kept).length) out[joint] = kept;
  }
  return out;
}

/** The move with these fine curves (none: the field goes). */
function withCurves(move: MoveFile, curves: CurveSet): MoveFile {
  const tidy = clean(curves);
  const { curves: _old, ...rest } = move;
  return Object.keys(tidy).length ? { ...rest, curves: tidy } : rest;
}

/** The written frame (before feel retiming) for a frame on screen. */
export function writtenFrame(move: MoveFile, t: number): number {
  const timing = feelTiming(move);
  const toTimed = (f: number) => timeOfFrame(f, move, timing);
  if (Math.abs(toTimed(t) - t) < 1e-6) return t;
  let lo = 0;
  let hi = Math.max(1, move.length * 4);
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (toTimed(mid) < t) lo = mid;
    else hi = mid;
  }
  return Math.round(((lo + hi) / 2) * 100) / 100;
}

/** A joint's local channels at a frame on screen, as the move plays them. */
export function jointValues(
  baked: BakedMove,
  built: BuiltBody,
  joint: string,
  frame: number,
): Record<KeyedChannel, number> | null {
  const j = built.joint(joint);
  const local = baked.locals[Math.max(0, Math.min(baked.locals.length - 1, Math.round(frame)))];
  if (j < 0 || !local) return null;
  const at = (ch: KeyedChannel) => local[j * CHANNELS + INDEX[ch]] ?? 0;
  return {
    rotate: at("rotate"),
    x: at("x"),
    y: at("y"),
    scaleX: at("scaleX"),
    scaleY: at("scaleY"),
    shearX: at("shearX"),
    shearY: at("shearY"),
  };
}

/** Frames on screen where the joint has its own keys. */
export function jointKeyFrames(move: MoveFile, joint: string): Set<number> {
  const timing = feelTiming(move);
  const out = new Set<number>();
  for (const keys of Object.values(move.curves?.[joint] ?? {}))
    for (const k of keys ?? [])
      if (k[1] !== 0) out.add(Math.round(timeOfFrame(k[0], move, timing)));
  return out;
}

/**
 * The move with the joint keyed so its channels read `want` at the frame on screen. Each value is
 * the change still needed on top of what plays there now; a part keyed for the first time eases
 * in from the pose before and out to the pose after.
 */
export function keyJoint(
  move: MoveFile,
  baked: BakedMove,
  built: BuiltBody,
  joint: string,
  frame: number,
  want: Partial<Record<KeyedChannel, number>>,
): MoveFile {
  const now = jointValues(baked, built, joint, frame);
  if (!now) return move;
  const timing = feelTiming(move);
  const toTimed = (f: number) => timeOfFrame(f, move, timing);
  const poseTimes = baked.poses.map((p) => p.at);
  const written = writtenFrame(move, frame);
  const posesWritten = move.poses.map((p) => p.at);
  const chans = { ...move.curves?.[joint] };
  for (const [ch, value] of Object.entries(want) as [KeyedChannel, number][]) {
    const keys = sortKeys(chans[ch] ?? []);
    const timed = sortKeys(keys.map((k) => [toTimed(k[0]), ...k.slice(1)] as CurveKey));
    const had = fineValue(anchored(timed, poseTimes), frame);
    const cur = now[ch];
    let change: number;
    if (ch === "scaleX" || ch === "scaleY") {
      const base = Math.abs(1 + had) > 1e-6 ? cur / (1 + had) : cur;
      change = Math.abs(base) > 1e-6 ? value / base - 1 : had;
    } else {
      change =
        had + (ch === "rotate" || ch.startsWith("shear") ? wrapDeg(value - cur) : value - cur);
    }
    const next = keys.filter((k) => k[0] !== written);
    next.push([written, round(change, ch), "smooth"]);
    if (!keys.some((k) => k[0] < written)) {
      const before = Math.max(-1, ...posesWritten.filter((p) => p < written));
      if (before >= 0) next.push([before, 0, "smooth"]);
    }
    if (!keys.some((k) => k[0] > written)) {
      const after = Math.min(...posesWritten.filter((p) => p > written));
      if (Number.isFinite(after)) next.push([after, 0, "smooth"]);
    }
    chans[ch] = sortKeys(next);
  }
  return withCurves(move, { ...move.curves, [joint]: chans });
}

/** The move without the joint's keys at the frame on screen (a channel left all zero goes). */
export function unkeyJoint(move: MoveFile, joint: string, frame: number): MoveFile {
  const timing = feelTiming(move);
  const chans = { ...move.curves?.[joint] };
  for (const ch of Object.keys(chans) as CurveChannel[]) {
    const keys = (chans[ch] ?? []).filter(
      (k) => Math.round(timeOfFrame(k[0], move, timing)) !== Math.round(frame),
    );
    chans[ch] = keys.some((k) => k[1] !== 0) ? keys : [];
  }
  return withCurves(move, { ...move.curves, [joint]: chans });
}
