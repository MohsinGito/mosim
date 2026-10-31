import { triangulate as earClip } from './ear-clip';
import type { Pt } from './contour';

type Tri = [number, number, number];

const orient = (a: Pt, b: Pt, c: Pt) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);

function inCircle(a: Pt, b: Pt, c: Pt, d: Pt): boolean {
  const ax = a[0] - d[0], ay = a[1] - d[1], bx = b[0] - d[0], by = b[1] - d[1], cx = c[0] - d[0], cy = c[1] - d[1];
  const det = (ax * ax + ay * ay) * (bx * cy - cx * by) - (bx * bx + by * by) * (ax * cy - cx * ay) + (cx * cx + cy * cy) * (ax * by - bx * ay);
  return orient(a, b, c) > 0 ? det > 1e-9 : det < -1e-9;
}

/**
 * Hull (indices 0..hullCount-1) ear-clipped, then interior points inserted with Delaunay flips.
 * Hull edges are never flipped, so every triangle stays inside the outline.
 */
export function triangulateMesh(pts: Pt[], hullCount: number): number[] {
  const flat = pts.slice(0, hullCount).flat();
  const ear = earClip(flat);
  const tris: Tri[] = [];
  for (let i = 0; i < ear.length; i += 3) tris.push(ccw(pts, [ear[i], ear[i + 1], ear[i + 2]]));
  const isHullEdge = (a: number, b: number) => a < hullCount && b < hullCount && (Math.abs(a - b) === 1 || Math.abs(a - b) === hullCount - 1);
  const legalize = (stack: [number, number][]) => {
    let guard = 0;
    while (stack.length && guard++ < 100000) {
      const [a, b] = stack.pop()!;
      if (isHullEdge(a, b)) continue;
      const ts = tris.map((t, i) => [t, i] as const).filter(([t]) => t.includes(a) && t.includes(b));
      if (ts.length !== 2) continue;
      const [[t1, i1], [t2, i2]] = ts;
      const c = t1.find((v) => v !== a && v !== b)!, d = t2.find((v) => v !== a && v !== b)!;
      if (!inCircle(pts[a], pts[b], pts[c], pts[d])) continue;
      // Only flip when the quad is convex.
      if (orient(pts[c], pts[d], pts[a]) * orient(pts[c], pts[d], pts[b]) >= 0) continue;
      tris[i1] = ccw(pts, [c, d, a]);
      tris[i2] = ccw(pts, [c, d, b]);
      stack.push([a, c], [c, b], [b, d], [d, a]);
    }
  };
  const all: [number, number][] = [];
  for (const t of tris) all.push([t[0], t[1]], [t[1], t[2]], [t[2], t[0]]);
  legalize(all);
  for (let p = hullCount; p < pts.length; p++) {
    const i = tris.findIndex((t) => contains(pts, t, pts[p]));
    if (i < 0) continue;
    const [a, b, c] = tris[i];
    tris.splice(i, 1, ccw(pts, [a, b, p]), ccw(pts, [b, c, p]), ccw(pts, [c, a, p]));
    legalize([[a, b], [b, c], [c, a]]);
  }
  return tris.filter((t) => Math.abs(orient(pts[t[0]], pts[t[1]], pts[t[2]])) > 1e-6).flat();
}

function ccw(pts: Pt[], t: Tri): Tri {
  return orient(pts[t[0]], pts[t[1]], pts[t[2]]) < 0 ? [t[0], t[2], t[1]] : t;
}

function contains(pts: Pt[], t: Tri, p: Pt) {
  const [a, b, c] = t.map((i) => pts[i]);
  return orient(a, b, p) >= -1e-9 && orient(b, c, p) >= -1e-9 && orient(c, a, p) >= -1e-9;
}
