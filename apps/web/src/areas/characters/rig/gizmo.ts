/**
 * Shared drawing and picking for the stage gizmos (Animate's joint tools, Scene's joint and sway
 * tools): bone outlines, axis arrows, distances, all in screen pixels.
 */

import type { Pt } from "@mosim/runtime/rig";

/** A unit screen direction from a to b (x right, y down). */
export function unit(a: Pt, b: Pt): Pt {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
  return [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
}

/** Distance from p to the segment a–b. */
export function toSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** A Spine-style bone outline in screen space: wide just past the joint, pointed at the tip. */
export function boneShape(o: Pt, t: Pt): string {
  const dx = t[0] - o[0];
  const dy = t[1] - o[1];
  const len = Math.hypot(dx, dy) || 1;
  const w = Math.max(2.5, Math.min(7, len * 0.14));
  const nx = (-dy / len) * w;
  const ny = (dx / len) * w;
  const mx = o[0] + dx * 0.18;
  const my = o[1] + dy * 0.18;
  return `M${o[0]} ${o[1]}L${mx + nx} ${my + ny}L${t[0]} ${t[1]}L${mx - nx} ${my - ny}Z`;
}

/** A filled arrow head at `end`, pointing away from `from`. */
export function arrowHead(from: Pt, end: Pt): string {
  const [ux, uy] = unit(from, end);
  const bx = end[0] - ux * 9;
  const by = end[1] - uy * 9;
  return `M${end[0] + ux * 3} ${end[1] + uy * 3}L${bx - uy * 5} ${by + ux * 5}L${bx + uy * 5} ${by - ux * 5}Z`;
}
