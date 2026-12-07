/**
 * A software rasterizer for rig draw lists (headless renders: contact sheets, golden-pose
 * tests, `mosim show move:…`). Premultiplied RGBA, bilinear sampling, polygon clipping.
 */

import type { DrawCommand } from "./draw";
import type { Blend, Rgba } from "./model";
import type { View } from "./webgl";

export interface Bitmap {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel. Straight alpha for images, premultiplied for targets. */
  data: Uint8Array | Uint8ClampedArray;
}

export interface RasterOptions {
  /** Pages by key, straight alpha. */
  pages: Map<string, Bitmap>;
  silhouette?: Rgba | null;
  /** Multiplies every pixel's alpha (onion skins). */
  alpha?: number;
}

export function blank(width: number, height: number, fill?: Rgba): Bitmap {
  const data = new Uint8Array(width * height * 4);
  if (fill) {
    const a = fill[3];
    for (let i = 0; i < width * height; i++) {
      data[i * 4] = Math.round(fill[0] * a * 255);
      data[i * 4 + 1] = Math.round(fill[1] * a * 255);
      data[i * 4 + 2] = Math.round(fill[2] * a * 255);
      data[i * 4 + 3] = Math.round(a * 255);
    }
  }
  return { width, height, data };
}

function sampleTex(tex: Bitmap, u: number, v: number, out: Float64Array): void {
  const x = u * tex.width - 0.5;
  const y = v * tex.height - 0.5;
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  out.fill(0);
  for (let k = 0; k < 4; k++) {
    const sx = Math.min(tex.width - 1, Math.max(0, x0 + (k & 1)));
    const sy = Math.min(tex.height - 1, Math.max(0, y0 + (k >> 1)));
    const w = (k & 1 ? fx : 1 - fx) * (k >> 1 ? fy : 1 - fy);
    const o = (sy * tex.width + sx) * 4;
    const a = (tex.data[o + 3] ?? 0) / 255;
    out[0] = (out[0] ?? 0) + ((tex.data[o] ?? 0) / 255) * a * w;
    out[1] = (out[1] ?? 0) + ((tex.data[o + 1] ?? 0) / 255) * a * w;
    out[2] = (out[2] ?? 0) + ((tex.data[o + 2] ?? 0) / 255) * a * w;
    out[3] = (out[3] ?? 0) + a * w;
  }
}

function inside(poly: Float32Array, x: number, y: number): boolean {
  let hit = false;
  const n = poly.length / 2;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = poly[i * 2] ?? 0;
    const yi = poly[i * 2 + 1] ?? 0;
    const xj = poly[j * 2] ?? 0;
    const yj = poly[j * 2 + 1] ?? 0;
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function blendInto(dst: Bitmap, o: number, s: Float64Array, blend: Blend): void {
  const d = dst.data;
  const dr = (d[o] ?? 0) / 255;
  const dg = (d[o + 1] ?? 0) / 255;
  const db = (d[o + 2] ?? 0) / 255;
  const da = (d[o + 3] ?? 0) / 255;
  const sr = s[0] ?? 0;
  const sg = s[1] ?? 0;
  const sb = s[2] ?? 0;
  const sa = s[3] ?? 0;
  let r: number;
  let g: number;
  let b: number;
  let a: number;
  switch (blend) {
    case "additive":
      r = sr + dr;
      g = sg + dg;
      b = sb + db;
      a = sa + da;
      break;
    case "multiply":
      r = sr * dr + dr * (1 - sa);
      g = sg * dg + dg * (1 - sa);
      b = sb * db + db * (1 - sa);
      a = sa + da * (1 - sa);
      break;
    case "screen":
      r = sr + dr * (1 - sr);
      g = sg + dg * (1 - sg);
      b = sb + db * (1 - sb);
      a = sa + da * (1 - sa);
      break;
    default:
      r = sr + dr * (1 - sa);
      g = sg + dg * (1 - sa);
      b = sb + db * (1 - sa);
      a = sa + da * (1 - sa);
  }
  d[o] = Math.min(255, Math.round(r * 255));
  d[o + 1] = Math.min(255, Math.round(g * 255));
  d[o + 2] = Math.min(255, Math.round(b * 255));
  d[o + 3] = Math.min(255, Math.round(a * 255));
}

/** Draws a list into `target` (premultiplied). The view works like the WebGL renderer's. */
export function rasterize(
  target: Bitmap,
  list: DrawCommand[],
  view: View,
  options: RasterOptions,
): void {
  const { width, height } = target;
  const toX = (x: number) => (x - view.x) * view.zoom + width / 2;
  const toY = (y: number) => height / 2 - (y - view.y) * view.zoom;
  let clip: Float32Array | null = null;
  const px = new Float64Array(4);
  const flat = options.silhouette ?? null;
  const fade = options.alpha ?? 1;
  for (const cmd of list) {
    if (cmd.kind === "clip") {
      const p = new Float32Array(cmd.polygon.length);
      for (let i = 0; i < p.length; i += 2) {
        p[i] = toX(cmd.polygon[i] ?? 0);
        p[i + 1] = toY(cmd.polygon[i + 1] ?? 0);
      }
      clip = p;
      continue;
    }
    if (cmd.kind === "unclip") {
      clip = null;
      continue;
    }
    const tex = options.pages.get(cmd.page);
    if (!tex) continue;
    const [cr, cg, cb, ca] = cmd.color;
    const tri = cmd.triangles;
    for (let t = 0; t + 2 < tri.length; t += 3) {
      const i0 = tri[t] ?? 0;
      const i1 = tri[t + 1] ?? 0;
      const i2 = tri[t + 2] ?? 0;
      const x0 = toX(cmd.positions[i0 * 2] ?? 0);
      const y0 = toY(cmd.positions[i0 * 2 + 1] ?? 0);
      const x1 = toX(cmd.positions[i1 * 2] ?? 0);
      const y1 = toY(cmd.positions[i1 * 2 + 1] ?? 0);
      const x2 = toX(cmd.positions[i2 * 2] ?? 0);
      const y2 = toY(cmd.positions[i2 * 2 + 1] ?? 0);
      const area = (x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0);
      if (Math.abs(area) < 1e-9) continue;
      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));
      const u0 = cmd.uvs[i0 * 2] ?? 0;
      const v0 = cmd.uvs[i0 * 2 + 1] ?? 0;
      const u1 = cmd.uvs[i1 * 2] ?? 0;
      const v1 = cmd.uvs[i1 * 2 + 1] ?? 0;
      const u2 = cmd.uvs[i2 * 2] ?? 0;
      const v2 = cmd.uvs[i2 * 2 + 1] ?? 0;
      for (let y = minY; y <= maxY; y++) {
        const sy = y + 0.5;
        for (let x = minX; x <= maxX; x++) {
          const sx = x + 0.5;
          const w0 = ((x1 - sx) * (y2 - sy) - (x2 - sx) * (y1 - sy)) / area;
          const w1 = ((x2 - sx) * (y0 - sy) - (x0 - sx) * (y2 - sy)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-6 || w1 < -1e-6 || w2 < -1e-6) continue;
          if (clip && !inside(clip, sx, sy)) continue;
          sampleTex(tex, w0 * u0 + w1 * u1 + w2 * u2, w0 * v0 + w1 * v1 + w2 * v2, px);
          const a = (px[3] ?? 0) * ca * fade;
          if (a <= 0.001) continue;
          if (flat) {
            px[0] = flat[0] * a;
            px[1] = flat[1] * a;
            px[2] = flat[2] * a;
          } else {
            const k = ca * fade;
            const ta = px[3] ?? 0;
            const dk = cmd.dark;
            // Texels are premultiplied: the dark tint fills what the texel lacks below its alpha.
            px[0] = ((px[0] ?? 0) * cr + (dk ? (ta - (px[0] ?? 0)) * dk[0] : 0)) * k;
            px[1] = ((px[1] ?? 0) * cg + (dk ? (ta - (px[1] ?? 0)) * dk[1] : 0)) * k;
            px[2] = ((px[2] ?? 0) * cb + (dk ? (ta - (px[2] ?? 0)) * dk[2] : 0)) * k;
          }
          px[3] = a;
          blendInto(target, (y * width + x) * 4, px, cmd.blend);
        }
      }
    }
  }
}

/** Draws a line (arcs, joints) into a target, premultiplied. */
export function line(
  target: Bitmap,
  ax: number,
  ay: number,
  bx: number,
  by: number,
  color: Rgba,
  thickness = 1.5,
): void {
  const steps = Math.ceil(Math.hypot(bx - ax, by - ay) * 2) + 1;
  const px = new Float64Array([
    color[0] * color[3],
    color[1] * color[3],
    color[2] * color[3],
    color[3],
  ]);
  const r = thickness / 2;
  for (let i = 0; i <= steps; i++) {
    const cx = ax + ((bx - ax) * i) / steps;
    const cy = ay + ((by - ay) * i) / steps;
    for (let y = Math.floor(cy - r); y <= Math.ceil(cy + r); y++) {
      for (let x = Math.floor(cx - r); x <= Math.ceil(cx + r); x++) {
        if (x < 0 || y < 0 || x >= target.width || y >= target.height) continue;
        if (Math.hypot(x + 0.5 - cx, y + 0.5 - cy) > r) continue;
        blendInto(target, (y * target.width + x) * 4, px, "normal");
      }
    }
  }
}

/** Un-premultiplies a target for saving. */
export function straight(target: Bitmap): Bitmap {
  const out = new Uint8Array(target.data.length);
  for (let i = 0; i < out.length; i += 4) {
    const a = target.data[i + 3] ?? 0;
    const k = a > 0 ? 255 / a : 0;
    out[i] = Math.min(255, Math.round((target.data[i] ?? 0) * k));
    out[i + 1] = Math.min(255, Math.round((target.data[i + 1] ?? 0) * k));
    out[i + 2] = Math.min(255, Math.round((target.data[i + 2] ?? 0) * k));
    out[i + 3] = a;
  }
  return { width: target.width, height: target.height, data: out };
}

/** Copies `src` into `dst` at (x, y) (contact sheets). */
export function paste(dst: Bitmap, src: Bitmap, x: number, y: number): void {
  for (let row = 0; row < src.height; row++) {
    const dy = y + row;
    if (dy < 0 || dy >= dst.height) continue;
    for (let col = 0; col < src.width; col++) {
      const dx = x + col;
      if (dx < 0 || dx >= dst.width) continue;
      const s = (row * src.width + col) * 4;
      const d = (dy * dst.width + dx) * 4;
      for (let k = 0; k < 4; k++) dst.data[d + k] = src.data[s + k] ?? 0;
    }
  }
}
