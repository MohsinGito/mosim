import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { EditTrack } from "@/generated/EditTrack";
import { clipEnd, clipLen } from "./ops";

/*
 * The timeline's drag rules, kept pure: where a moved or trimmed clip may go, snapping to other
 * clips' edges and the playhead, and the op a drag ends in.
 */

/** Times worth snapping to: every clip edge (but the dragged clip's), 0, the playhead, markers. */
export function snapTargets(doc: EditDoc, skip: string, playhead: number): number[] {
  const out = [0, playhead, ...doc.markers.map((m) => m.t)];
  for (const t of doc.tracks) {
    for (const c of t.clips) {
      if (c.id === skip) continue;
      out.push(c.start, clipEnd(c));
    }
  }
  return out;
}

/** `t` pulled to the nearest target within `slack` (µs), else `t`. */
export function snap(t: number, targets: readonly number[], slack: number): number {
  let best = t;
  let dist = slack;
  for (const x of targets) {
    const d = Math.abs(x - t);
    if (d <= dist) {
      dist = d;
      best = x;
    }
  }
  return best;
}

/** Whether `[start, start+len)` is free on a track (the clip `skip` aside). */
export function fits(track: EditTrack, start: number, len: number, skip: string): boolean {
  if (start < 0) return false;
  for (const c of track.clips) {
    if (c.id === skip) continue;
    if (start < clipEnd(c) && c.start < start + len) return false;
  }
  return true;
}

/** Where a moved clip lands: its snapped start (either edge may snap). */
export function moveTo(
  clip: EditClip,
  start: number,
  targets: readonly number[],
  slack: number,
): number {
  const len = clipLen(clip);
  const head = snap(start, targets, slack);
  const tail = snap(start + len, targets, slack);
  const byHead = Math.abs(head - start);
  const byTail = Math.abs(tail - (start + len));
  if (head !== start && (tail === start + len || byHead <= byTail)) return Math.max(0, head);
  if (tail !== start + len) return Math.max(0, tail - len);
  return Math.max(0, Math.round(start));
}

/**
 * The furthest a clip's head or tail may go: its file's start or end (videos and sounds), the
 * neighbouring clips, and one frame of length.
 */
export function trimRange(
  track: EditTrack,
  clip: EditClip,
  edge: "head" | "tail",
  frame: number,
): [number, number] {
  const i = track.clips.findIndex((c) => c.id === clip.id);
  const prev = i > 0 ? track.clips[i - 1] : undefined;
  const next = track.clips[i + 1];
  const end = clipEnd(clip);
  const d = clip.source.kind === "media" ? clip.source.duration : null;
  if (edge === "head") {
    let lo = prev ? clipEnd(prev) : 0;
    if (d !== null) lo = Math.max(lo, Math.ceil(clip.start - clip.in / clip.speed));
    return [lo, end - frame];
  }
  let hi = next ? next.start : Number.POSITIVE_INFINITY;
  if (d !== null) hi = Math.min(hi, Math.floor(clip.start + (d - clip.in) / clip.speed));
  return [clip.start + frame, hi];
}

/** A head or tail trim to `to`, clamped to what's allowed and snapped. */
export function trimTo(
  track: EditTrack,
  clip: EditClip,
  edge: "head" | "tail",
  to: number,
  targets: readonly number[],
  slack: number,
  frame: number,
): number {
  const [lo, hi] = trimRange(track, clip, edge, frame);
  return Math.round(Math.min(hi, Math.max(lo, snap(to, targets, slack))));
}

/** The ops for a split at the playhead of every selected clip under it (or any clip under it). */
export function splitOps(
  doc: EditDoc,
  at: number,
  selected: ReadonlySet<string>,
  newId: (n: number) => string,
): EditOp[] {
  const under = doc.tracks.flatMap((t) => t.clips.filter((c) => c.start < at && clipEnd(c) > at));
  const pick = under.some((c) => selected.has(c.id))
    ? under.filter((c) => selected.has(c.id))
    : under;
  return pick.map((c, n) => ({ op: "split", clip: c.id, at, newId: newId(n) }));
}
