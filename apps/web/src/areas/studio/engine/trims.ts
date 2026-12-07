import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { EditTrack } from "@/generated/EditTrack";
import { clipEnd } from "./ops";

/*
 * The pro trims (plan `studio-video`, Phase 6), as ops:
 * - ripple: trim an edge and move everything after it on the track by the same amount;
 * - roll: move the cut between two touching clips (one gets longer, the other shorter);
 * - slip: show another part of the file in the same place and length;
 * - slide: move a clip between its neighbours, which give and take the time.
 * Each takes where the pointer wants to go and keeps it inside what the files and clips allow.
 */

const HOUR = 3_600_000_000;

function locate(doc: EditDoc, id: string): { track: EditTrack; i: number; clip: EditClip } | null {
  for (const track of doc.tracks) {
    const i = track.clips.findIndex((c) => c.id === id);
    if (i >= 0) return { track, i, clip: track.clips[i] as EditClip };
  }
  return null;
}

/** How far a clip's head can reach back in its file (timeline µs before its start). */
const headRoom = (c: EditClip) =>
  c.source.kind === "media" && c.source.duration !== null ? c.in / c.speed : HOUR;
/** How far its tail can reach on in its file. */
const tailRoom = (c: EditClip) =>
  c.source.kind === "media" && c.source.duration !== null
    ? Math.max(0, (c.source.duration - c.out) / c.speed)
    : HOUR;

const clamp = (v: number, lo: number, hi: number) => Math.round(Math.min(hi, Math.max(lo, v)));

/** Ripple trim: `to` is where the dragged edge goes; later clips on the track follow. */
export function rippleOps(
  doc: EditDoc,
  id: string,
  edge: "head" | "tail",
  to: number,
  frame: number,
): EditOp[] {
  const at = locate(doc, id);
  if (!at) return [];
  const { track, clip } = at;
  const end = clipEnd(clip);
  const later = track.clips.filter((c) => c.id !== id && c.start >= end);
  if (edge === "tail") {
    const t = clamp(to, clip.start + frame, end + tailRoom(clip));
    const delta = t - end;
    if (!delta) return [];
    return [
      { op: "trim", clip: id, edge: "tail", to: t },
      ...later.map((c): EditOp => ({ op: "move", clip: c.id, start: c.start + delta })),
    ];
  }
  // The clip stays where it starts; its in point moves and what follows closes up or opens.
  const t = clamp(to, clip.start - headRoom(clip), end - frame);
  const delta = t - clip.start;
  if (!delta) return [];
  return [
    { op: "trim", clip: id, edge: "head", to: t },
    { op: "move", clip: id, start: clip.start },
    ...later.map((c): EditOp => ({ op: "move", clip: c.id, start: c.start - delta })),
  ];
}

/** The clip that starts where `c` ends on its track, if they touch. */
export function nextTouching(track: EditTrack, c: EditClip): EditClip | undefined {
  const end = clipEnd(c);
  return track.clips.find((x) => x.id !== c.id && x.start === end);
}

/** The clip that ends where `c` starts on its track, if they touch. */
export function prevTouching(track: EditTrack, c: EditClip): EditClip | undefined {
  return track.clips.find((x) => x.id !== c.id && clipEnd(x) === c.start);
}

/** Roll: the cut at the end of `leftId` (it must touch the next clip) moves to `t`. */
export function rollOps(doc: EditDoc, leftId: string, t: number, frame: number): EditOp[] {
  const at = locate(doc, leftId);
  if (!at) return [];
  const left = at.clip;
  const right = nextTouching(at.track, left);
  if (!right) return [];
  const cut = clipEnd(left);
  const lo = Math.max(left.start + frame, cut - headRoom(right));
  const hi = Math.min(clipEnd(right) - frame, cut + tailRoom(left));
  const to = clamp(t, lo, hi);
  if (to === cut) return [];
  // Order so the two never pass each other mid-way (only the end result is checked anyway).
  return [
    { op: "trim", clip: left.id, edge: "tail", to },
    { op: "trim", clip: right.id, edge: "head", to },
  ];
}

/** Slip: the clip shows its file `by` µs of file time later (negative = earlier). */
export function slipOps(doc: EditDoc, id: string, by: number): EditOp[] {
  const at = locate(doc, id);
  if (!at) return [];
  const c = at.clip;
  if (c.source.kind !== "media" || c.source.duration === null) return [];
  const d = Math.round(Math.max(-c.in, Math.min(c.source.duration - c.out, by)));
  if (!d) return [];
  return [
    { op: "set", clip: id, path: "in", value: c.in + d },
    { op: "set", clip: id, path: "out", value: c.out + d },
  ];
}

/**
 * Slide: the clip moves to `start`; a clip touching it before gets longer or shorter to meet it,
 * and one touching it after starts where it now ends.
 */
export function slideOps(doc: EditDoc, id: string, start: number, frame: number): EditOp[] {
  const at = locate(doc, id);
  if (!at) return [];
  const { track, clip } = at;
  const len = clipEnd(clip) - clip.start;
  const prev = prevTouching(track, clip);
  const next = nextTouching(track, clip);
  const i = at.i;
  const before = track.clips[i - 1];
  const after = track.clips[i + 1];
  let lo = prev ? prev.start + frame : before ? clipEnd(before) : 0;
  let hi = next ? clipEnd(next) - frame - len : after ? after.start - len : HOUR;
  if (prev) hi = Math.min(hi, clip.start + tailRoom(prev));
  if (next) lo = Math.max(lo, clip.start - headRoom(next));
  const s = clamp(start, lo, hi);
  if (s === clip.start) return [];
  const ops: EditOp[] = [{ op: "move", clip: id, start: s }];
  if (prev) ops.unshift({ op: "trim", clip: prev.id, edge: "tail", to: s });
  if (next) ops.push({ op: "trim", clip: next.id, edge: "head", to: s + len });
  return ops;
}
