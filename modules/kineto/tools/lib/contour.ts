import type { RGBA } from './image';

type Pt = [number, number];

/** Mask of alpha > threshold, grown by `grow` px so the outline keeps the soft edge. */
export function mask(img: RGBA, threshold = 4, grow = 2): Uint8Array {
  const { width: w, height: h } = img;
  let m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) m[i] = img.data[i * 4 + 3] > threshold ? 1 : 0;
  for (let g = 0; g < grow; g++) {
    const n = new Uint8Array(m);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (m[y * w + x]) continue;
      if ((x > 0 && m[y * w + x - 1]) || (x < w - 1 && m[y * w + x + 1]) || (y > 0 && m[(y - 1) * w + x]) || (y < h - 1 && m[(y + 1) * w + x])) n[y * w + x] = 1;
    }
    m = n;
  }
  return m;
}

/** Keeps only the largest 4-connected blob; returns its pixel count (and how many blobs there were). */
export function largestBlob(m: Uint8Array, w: number, h: number, counts?: { blobs: number }): number {
  const label = new Int32Array(w * h);
  let best = 0, bestId = 0, id = 0, big = 0;
  const stack: number[] = [];
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || label[s]) continue;
    id++;
    let n = 0;
    stack.push(s);
    label[s] = id;
    while (stack.length) {
      const i = stack.pop()!;
      n++;
      const x = i % w, y = (i / w) | 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j >= 0 && m[j] && !label[j]) { label[j] = id; stack.push(j); }
      }
    }
    if (n >= 30) big++;
    if (n > best) { best = n; bestId = id; }
  }
  if (counts) counts.blobs = big;
  for (let i = 0; i < w * h; i++) if (label[i] !== bestId) m[i] = 0;
  return best;
}

/** Outer boundary (pixel centres, clockwise on screen) by Moore-neighbour tracing. */
export function trace(m: Uint8Array, w: number, h: number): Pt[] {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && m[y * w + x] === 1;
  let start = -1;
  for (let i = 0; i < w * h && start < 0; i++) if (m[i]) start = i;
  if (start < 0) return [];
  const sx = start % w, sy = (start / w) | 0;
  const dirs: Pt[] = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]];
  const out: Pt[] = [[sx, sy]];
  let x = sx, y = sy, back = 4;
  for (let guard = 0; guard < w * h * 4; guard++) {
    let moved = false;
    for (let k = 1; k <= 8; k++) {
      const d = (back + k) % 8;
      const nx = x + dirs[d][0], ny = y + dirs[d][1];
      if (at(nx, ny)) {
        x = nx; y = ny;
        back = (d + 4) % 8;
        moved = true;
        break;
      }
    }
    if (!moved || (x === sx && y === sy)) break;
    out.push([x, y]);
  }
  return out;
}

function rdp(pts: Pt[], eps: number): Pt[] {
  if (pts.length < 3) return pts;
  const [a, b] = [pts[0], pts[pts.length - 1]];
  let idx = -1, max = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], a, b);
    if (d > max) { max = d; idx = i; }
  }
  if (max <= eps) return [a, b];
  return [...rdp(pts.slice(0, idx + 1), eps).slice(0, -1), ...rdp(pts.slice(idx), eps)];
}

export function segDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Closed outline simplified to ~eps px, then long edges split so none is longer than maxEdge. */
export function simplify(loop: Pt[], eps: number, maxEdge: number): Pt[] {
  if (loop.length < 4) return loop;
  let far = 0, fd = 0;
  for (let i = 1; i < loop.length; i++) {
    const d = Math.hypot(loop[i][0] - loop[0][0], loop[i][1] - loop[0][1]);
    if (d > fd) { fd = d; far = i; }
  }
  const s = [...rdp(loop.slice(0, far + 1), eps).slice(0, -1), ...rdp([...loop.slice(far), loop[0]], eps).slice(0, -1)];
  const out: Pt[] = [];
  for (let i = 0; i < s.length; i++) {
    const a = s[i], b = s[(i + 1) % s.length];
    const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / maxEdge));
    for (let k = 0; k < n; k++) out.push([a[0] + ((b[0] - a[0]) * k) / n, a[1] + ((b[1] - a[1]) * k) / n]);
  }
  return out;
}

export function pointInPoly(p: Pt, poly: Pt[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function polyDist(p: Pt, poly: Pt[]): number {
  let d = Infinity;
  for (let i = 0; i < poly.length; i++) d = Math.min(d, segDist(p, poly[i], poly[(i + 1) % poly.length]));
  return d;
}

export function perimeter(poly: Pt[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) s += Math.hypot(poly[(i + 1) % poly.length][0] - poly[i][0], poly[(i + 1) % poly.length][1] - poly[i][1]);
  return s;
}

/** Outline of a part in canvas px (simplified), or [] when empty. */
export function outline(img: RGBA, eps = 1.5, maxEdge = 1e9, grow = 2): Pt[] {
  let m = mask(img, 4, grow);
  const counts = { blobs: 0 };
  // Parts in pieces (two eyes) get grown until they join, so one outline covers them all.
  for (let g = grow + 3; g <= grow + 60; g += 3) {
    largestBlob(new Uint8Array(m), img.width, img.height, counts);
    if (counts.blobs <= 1) break;
    m = mask(img, 4, g);
  }
  if (!largestBlob(m, img.width, img.height)) return [];
  return simplify(trace(m, img.width, img.height), eps, maxEdge);
}

export type { Pt };
