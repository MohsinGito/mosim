import { pointInPoly, polyDist, segDist, type Pt } from './contour';

export interface BoneSeg { index: number; a: Pt; b: Pt }

/**
 * Inverse-distance weights to bone segments (canvas px). `soft` is the blend radius around joints:
 * bigger = smoother bends. Max 4 influences, tiny ones pruned, normalised.
 */
export function weigh(p: Pt, bones: BoneSeg[], soft: number): [number, number][] {
  const raw = bones.map((b) => {
    const d = segDist(p, b.a, b.b);
    return [b.index, 1 / (d * d + soft * soft) ** 2] as [number, number];
  });
  raw.sort((x, y) => y[1] - x[1]);
  let top = raw.slice(0, 4);
  let sum = top.reduce((s, w) => s + w[1], 0);
  top = top.map(([i, w]) => [i, w / sum] as [number, number]).filter(([, w]) => w >= 0.02);
  sum = top.reduce((s, w) => s + w[1], 0);
  return top.map(([i, w]) => [i, Math.round((w / sum) * 1e4) / 1e4]);
}

/**
 * Glues the hidden end of a limb to the body it tucks under, so a swing bends below the body edge
 * instead of sliding the cap out. `covers`: outlines of the parts drawn over it. Fades out `band` px past their edge.
 */
export function pin(p: Pt, w: [number, number][], anchor: number, covers: Pt[][], band: number): [number, number][] {
  let depth = -Infinity;
  for (const c of covers) depth = Math.max(depth, pointInPoly(p, c) ? polyDist(p, c) : -polyDist(p, c));
  const s = Math.max(0, Math.min(1, (depth + band) / (band * 1.5)));
  const k = s * s * (3 - 2 * s);
  if (k < 0.02) return w;
  const out = new Map(w.map(([i, v]) => [i, v * (1 - k)]));
  out.set(anchor, (out.get(anchor) ?? 0) + k);
  const top = [...out].filter(([, v]) => v >= 0.02).sort((a, b) => b[1] - a[1]).slice(0, 4);
  const sum = top.reduce((t, [, v]) => t + v, 0);
  return top.map(([i, v]) => [i, Math.round((v / sum) * 1e4) / 1e4]);
}
