import { outline, perimeter, pointInPoly, polyDist, type Pt } from './contour';
import type { Box, RGBA } from './image';
import { triangulateMesh } from './triangulate';
import { weigh, type BoneSeg } from './weights';

export interface MeshShape {
  /** canvas px */
  points: Pt[];
  hull: number;
  triangles: number[];
  /** 0..1 inside the trimmed box */
  uvs: number[];
  edges: number[];
}

/**
 * Mesh over a part's silhouette. Point spacing follows the part's thickness; `detail` 10 is normal, 20 twice as dense.
 * Interior: a grid plus points along each bone, denser near joints so bends stay smooth.
 */
export function buildMesh(img: RGBA, box: Box, bones: BoneSeg[], detail = 10): MeshShape {
  const rough = outline(img, 1.5, 1e9);
  if (rough.length < 3) throw new Error('empty part');
  const thick = (2 * polyArea(rough)) / Math.max(1, perimeter(rough));
  const spacing = Math.min(40, Math.max(6, (thick * 0.9 * 10) / Math.max(1, detail)));
  const hull = outline(img, Math.max(1, spacing / 8), spacing);
  const step = Math.max(spacing, perimeter(hull) / 400);
  const pts: Pt[] = [...hull];
  const inner: Pt[] = [];
  const ok = (p: Pt) => pointInPoly(p, hull) && polyDist(p, hull) > step * 0.45 && inner.every((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) > step * 0.45);
  for (const b of bones) {
    const len = Math.hypot(b.b[0] - b.a[0], b.b[1] - b.a[1]);
    const n = Math.ceil(len / (step * 0.7));
    for (let k = 0; k <= n; k++) {
      const t = n ? k / n : 0;
      const p: Pt = [b.a[0] + (b.b[0] - b.a[0]) * t, b.a[1] + (b.b[1] - b.a[1]) * t];
      if (ok(p)) inner.push(p);
    }
  }
  for (let y = box.y + step / 2; y < box.y + box.h; y += step) {
    for (let x = box.x + step / 2; x < box.x + box.w; x += step) {
      const p: Pt = [x + jitter(x, y) * 0.3, y + jitter(y, x) * 0.3];
      if (ok(p)) inner.push(p);
    }
  }
  pts.push(...inner);
  const triangles = triangulateMesh(pts, hull.length);
  const uvs = pts.flatMap(([x, y]) => [clamp01((x - box.x) / box.w), clamp01((y - box.y) / box.h)]);
  const edges: number[] = [];
  for (let i = 0; i < hull.length; i++) edges.push(i * 2, ((i + 1) % hull.length) * 2);
  return { points: pts, hull: hull.length, triangles, uvs, edges };
}

export function meshWeights(shape: MeshShape, bones: BoneSeg[], soft: number) {
  return shape.points.map((p) => weigh(p, bones, soft));
}

function polyArea(poly: Pt[]) {
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i], [x1, y1] = poly[(i + 1) % poly.length];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a) / 2;
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const jitter = (a: number, b: number) => (Math.sin(a * 12.9898 + b * 78.233) * 43758.5453) % 1;
