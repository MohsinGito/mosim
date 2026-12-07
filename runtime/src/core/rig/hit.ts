/**
 * Hit shapes and points on a posed rig (doc 19, engine split): world polygons of the box looks shown,
 * "is this point inside", "does this line cross", "do two rigs touch", and where point looks
 * (muzzles, hands) are. Game-side and cheap: plain polygons, a bounds check first.
 */

import { lookVertices } from "./draw";
import type { Rig } from "./pose";

export interface HitBox {
  piece: number;
  /** The piece's name (what the game asks about: `hurt`, `body`, `blade`). */
  name: string;
  /** World x, y per corner (rig space, y up). */
  polygon: Float32Array;
  /** Bounds: x0, y0, x1, y1. */
  bounds: [number, number, number, number];
}

/** World polygons of every box look the rig shows now. */
export function hitBoxes(rig: Rig): HitBox[] {
  const out: HitBox[] = [];
  rig.data.pieces.forEach((p, i) => {
    if (!rig.active[p.joint]) return;
    const look = rig.lookOf(i);
    if (look?.type !== "box" || look.count < 3) return;
    const polygon = lookVertices(rig, p.joint, look, rig.deform.get(`${i}|${rig.looks[i]}`));
    out.push({ piece: i, name: p.name, polygon, bounds: boundsOf(polygon) });
  });
  return out;
}

function boundsOf(poly: ArrayLike<number>): [number, number, number, number] {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (let i = 0; i + 1 < poly.length; i += 2) {
    const x = poly[i] ?? 0;
    const y = poly[i + 1] ?? 0;
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

/** Even-odd point in polygon (flat x, y pairs). */
export function polygonContains(poly: ArrayLike<number>, x: number, y: number): boolean {
  let inside = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2] ?? 0;
    const yi = poly[i * 2 + 1] ?? 0;
    const xj = poly[j * 2] ?? 0;
    const yj = poly[j * 2 + 1] ?? 0;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

function segmentsCross(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number,
): boolean {
  const d = (bx - ax) * (dy - cy) - (by - ay) * (dx - cx);
  if (d === 0) return false;
  const u = ((cx - ax) * (dy - cy) - (cy - ay) * (dx - cx)) / d;
  const v = ((cx - ax) * (by - ay) - (cy - ay) * (bx - ax)) / d;
  return u >= 0 && u <= 1 && v >= 0 && v <= 1;
}

/** Whether a line from (x1, y1) to (x2, y2) crosses a polygon's edge or lies inside it. */
export function polygonCrossed(
  poly: ArrayLike<number>,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): boolean {
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const hit = segmentsCross(
      x1,
      y1,
      x2,
      y2,
      poly[j * 2] ?? 0,
      poly[j * 2 + 1] ?? 0,
      poly[i * 2] ?? 0,
      poly[i * 2 + 1] ?? 0,
    );
    if (hit) return true;
  }
  return polygonContains(poly, x1, y1);
}

/** Whether two polygons touch (an edge crosses, or one holds the other). */
export function polygonsOverlap(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  const n = a.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    if (polygonCrossed(b, a[j * 2] ?? 0, a[j * 2 + 1] ?? 0, a[i * 2] ?? 0, a[i * 2 + 1] ?? 0))
      return true;
  }
  return polygonContains(a, b[0] ?? 0, b[1] ?? 0);
}

const boundsMeet = (a: HitBox["bounds"], b: HitBox["bounds"], dx = 0, dy = 0) =>
  a[0] <= b[2] + dx && a[2] >= b[0] + dx && a[1] <= b[3] + dy && a[3] >= b[1] + dy;

/** Names of the boxes holding a point. */
export function boxesAt(boxes: HitBox[], x: number, y: number): string[] {
  return boxes
    .filter((b) => boundsMeet(b.bounds, [x, y, x, y]) && polygonContains(b.polygon, x, y))
    .map((b) => b.name);
}

/** Names of the boxes a line crosses (a sword swing, a bullet's path). */
export function boxesCrossed(
  boxes: HitBox[],
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): string[] {
  const line: HitBox["bounds"] = [
    Math.min(x1, x2),
    Math.min(y1, y2),
    Math.max(x1, x2),
    Math.max(y1, y2),
  ];
  return boxes
    .filter((b) => boundsMeet(b.bounds, line) && polygonCrossed(b.polygon, x1, y1, x2, y2))
    .map((b) => b.name);
}

/** Pairs of boxes that touch, the second set moved by (dx, dy) (another rig's place minus this one's). */
export function boxesOverlap(
  mine: HitBox[],
  theirs: HitBox[],
  dx = 0,
  dy = 0,
): { mine: string; theirs: string }[] {
  const out: { mine: string; theirs: string }[] = [];
  for (const a of mine) {
    for (const b of theirs) {
      if (!boundsMeet(a.bounds, b.bounds, dx, dy)) continue;
      const moved = new Float32Array(b.polygon.length);
      for (let i = 0; i < moved.length; i += 2) {
        moved[i] = (b.polygon[i] ?? 0) + dx;
        moved[i + 1] = (b.polygon[i + 1] ?? 0) + dy;
      }
      if (polygonsOverlap(a.polygon, moved)) out.push({ mine: a.name, theirs: b.name });
    }
  }
  return out;
}

/** Where a point look is now: by piece name or point look name. Rotation in degrees. */
export function pointAt(rig: Rig, name: string): { x: number; y: number; rotate: number } | null {
  for (let i = 0; i < rig.data.pieces.length; i++) {
    const p = rig.data.pieces[i];
    if (!p || !rig.active[p.joint]) continue;
    const look = rig.lookOf(i);
    if (look?.type !== "point" || (p.name !== name && rig.looks[i] !== name)) continue;
    const [x, y] = rig.toWorld(p.joint, look.x, look.y);
    const w = rig.world;
    const o = p.joint * 6;
    const r = (look.rotate * Math.PI) / 180;
    // The look's direction through the joint's matrix.
    const ux = (w[o] ?? 1) * Math.cos(r) + (w[o + 1] ?? 0) * Math.sin(r);
    const uy = (w[o + 2] ?? 0) * Math.cos(r) + (w[o + 3] ?? 1) * Math.sin(r);
    return { x, y, rotate: (Math.atan2(uy, ux) * 180) / Math.PI };
  }
  return null;
}
