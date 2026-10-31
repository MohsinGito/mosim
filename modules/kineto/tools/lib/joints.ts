import type { RGBA } from './image';
import { opaqueBox } from './image';

export interface PartInfo {
  part: string;
  bbox: [number, number, number, number];
  area: number;
  centroid: [number, number];
  /** long axis through the centroid: angle in screen degrees (0 = right, 90 = down) and its two ends */
  axis: { angle: number; ends: [[number, number], [number, number]] };
}

export interface Overlap { parts: [string, string]; pixels: number; centroid: [number, number] }

const r1 = (v: number) => Math.round(v * 10) / 10;

export function partInfo(name: string, img: RGBA): PartInfo | null {
  const box = opaqueBox(img, 128);
  if (!box) return null;
  let n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) {
    if (img.data[(y * img.width + x) * 4 + 3] < 128) continue;
    n++; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
  }
  const mx = sx / n, my = sy / n;
  const cxx = sxx / n - mx * mx, cyy = syy / n - my * my, cxy = sxy / n - mx * my;
  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  const dx = Math.cos(angle), dy = Math.sin(angle);
  let lo = Infinity, hi = -Infinity;
  for (let y = box.y; y < box.y + box.h; y++) for (let x = box.x; x < box.x + box.w; x++) {
    if (img.data[(y * img.width + x) * 4 + 3] < 128) continue;
    const t = (x - mx) * dx + (y - my) * dy;
    if (t < lo) lo = t;
    if (t > hi) hi = t;
  }
  return {
    part: name, bbox: [box.x, box.y, box.w, box.h], area: n, centroid: [r1(mx), r1(my)],
    axis: { angle: r1((angle * 180) / Math.PI), ends: [[r1(mx + dx * lo), r1(my + dy * lo)], [r1(mx + dx * hi), r1(my + dy * hi)]] },
  };
}

/** Where pairs of parts overlap: the natural pivot between a part and the one it tucks under. */
export function overlaps(parts: { name: string; img: RGBA }[], minPixels = 20): Overlap[] {
  const out: Overlap[] = [];
  for (let i = 0; i < parts.length; i++) for (let j = i + 1; j < parts.length; j++) {
    const a = parts[i].img, b = parts[j].img;
    const ba = opaqueBox(a, 128), bb = opaqueBox(b, 128);
    if (!ba || !bb) continue;
    const x0 = Math.max(ba.x, bb.x), y0 = Math.max(ba.y, bb.y), x1 = Math.min(ba.x + ba.w, bb.x + bb.w), y1 = Math.min(ba.y + ba.h, bb.y + bb.h);
    let n = 0, sx = 0, sy = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      const o = (y * a.width + x) * 4 + 3;
      if (a.data[o] >= 128 && b.data[o] >= 128) { n++; sx += x; sy += y; }
    }
    if (n >= minPixels) out.push({ parts: [parts[i].name, parts[j].name], pixels: n, centroid: [r1(sx / n), r1(sy / n)] });
  }
  return out.sort((p, q) => q.pixels - p.pixels);
}
