import type { RGBA } from './image';

export interface Fit { dx: number; dy: number; scale: number; deg: number; cost: number; base: number }

interface Sample { x: number; y: number; r: number; g: number; b: number }

/**
 * Finds the similarity transform (about the canvas centre) that lands the part on the reference.
 * Pixels hidden by other parts in the reference cost the same at every offset, so occlusion doesn't bias it.
 */
export function align(part: RGBA, ref: RGBA, range = 24): Fit {
  const samples = sampleOpaque(part, 3000);
  const cx = part.width / 2, cy = part.height / 2;
  const cost = (dx: number, dy: number, s: number, deg: number) => {
    const r = (deg * Math.PI) / 180, cos = Math.cos(r) * s, sin = Math.sin(r) * s;
    let c = 0;
    for (const p of samples) {
      const ux = p.x - cx, uy = p.y - cy;
      const qx = ux * cos - uy * sin + cx + dx, qy = ux * sin + uy * cos + cy + dy;
      const xi = Math.round(qx - 0.5), yi = Math.round(qy - 0.5);
      if (xi < 0 || yi < 0 || xi >= ref.width || yi >= ref.height) { c += 1; continue; }
      const o = (yi * ref.width + xi) * 4;
      if (ref.data[o + 3] < 128) { c += 1; continue; }
      const d = (Math.abs(ref.data[o] - p.r) + Math.abs(ref.data[o + 1] - p.g) + Math.abs(ref.data[o + 2] - p.b)) / 765;
      c += Math.min(d / 0.12, 1) * 0.7;
    }
    return c / samples.length;
  };
  const base = cost(0, 0, 1, 0);
  let best = { dx: 0, dy: 0, scale: 1, deg: 0, cost: base };
  const tryAt = (dx: number, dy: number, s: number, deg: number) => {
    const c = cost(dx, dy, s, deg);
    if (c < best.cost - 1e-9) best = { dx, dy, scale: s, deg, cost: c };
  };
  for (let dy = -range; dy <= range; dy += 2) for (let dx = -range; dx <= range; dx += 2) tryAt(dx, dy, 1, 0);
  for (const step of [2, 1, 0.5, 0.25]) {
    const c = { ...best };
    for (let s = -2; s <= 2; s++) for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      tryAt(c.dx + dx * step / 2, c.dy + dy * step / 2, c.scale * (1 + s * 0.008 * step), c.deg);
    }
    const d = { ...best };
    for (let r = -3; r <= 3; r++) tryAt(d.dx, d.dy, d.scale, d.deg + r * 0.5 * step);
  }
  return { ...best, base };
}

function sampleOpaque(img: RGBA, max: number): Sample[] {
  const all: number[] = [];
  for (let i = 0; i < img.width * img.height; i++) if (img.data[i * 4 + 3] >= 200) all.push(i);
  const step = Math.max(1, all.length / max);
  const out: Sample[] = [];
  for (let k = 0; k < all.length; k += step) {
    const i = all[Math.floor(k)], o = i * 4;
    out.push({ x: (i % img.width) + 0.5, y: Math.floor(i / img.width) + 0.5, r: img.data[o], g: img.data[o + 1], b: img.data[o + 2] });
  }
  return out;
}
