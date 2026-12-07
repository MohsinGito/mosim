import { originalUV, type Region, regionUV } from "./atlas";
import type { Blend, Look, MeshLook, RegionLook, Rgba } from "./model";
import type { Rig } from "./pose";

const RAD = Math.PI / 180;

export interface DrawItem {
  kind: "draw";
  piece: number;
  /** Texture page key. */
  page: string;
  blend: Blend;
  /** World x, y per vertex. */
  positions: Float32Array;
  /** Page u, v per vertex (v down). */
  uvs: Float32Array;
  triangles: Uint16Array;
  color: Rgba;
  /**
   * Dark tint (rgb, straight): where the picture is dark it takes this colour instead of black.
   * Drawn colour = (1 − texel) × dark + texel × color, per channel (Spine's two-colour tint).
   */
  dark?: [number, number, number];
}

export type DrawCommand = DrawItem | { kind: "clip"; polygon: Float32Array } | { kind: "unclip" };

export type ResolveRegion = (image: string) => Region | undefined;

const QUAD = new Uint16Array([0, 1, 2, 2, 3, 0]);

interface Cached {
  region: Region;
  uvs: Float32Array;
  /** Region quad corners in the joint's space (8 numbers). */
  quad?: Float32Array;
  triangles?: Uint16Array;
}

const cache = new WeakMap<Look, Cached>();

function regionCache(look: RegionLook, region: Region): Cached {
  const hit = cache.get(look);
  if (hit && hit.region === region) return hit;
  const sx = look.width / (region.origW || 1);
  const sy = look.height / (region.origH || 1);
  const x0 = -look.width / 2 + region.offX * sx;
  const y0 = -look.height / 2 + region.offY * sy;
  const x1 = x0 + region.w * sx;
  const y1 = y0 + region.h * sy;
  const r = look.rotate * RAD;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const quad = new Float32Array(8);
  // Bottom left, top left, top right, bottom right (y up).
  const corners = [x0, y0, x0, y1, x1, y1, x1, y0];
  for (let i = 0; i < 4; i++) {
    const px = (corners[i * 2] ?? 0) * look.scaleX;
    const py = (corners[i * 2 + 1] ?? 0) * look.scaleY;
    quad[i * 2] = look.x + px * cos - py * sin;
    quad[i * 2 + 1] = look.y + px * sin + py * cos;
  }
  const uvs = new Float32Array(8);
  const st = [0, 1, 0, 0, 1, 0, 1, 1];
  for (let i = 0; i < 4; i++) {
    const [u, v] = regionUV(region, st[i * 2] ?? 0, st[i * 2 + 1] ?? 0);
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
  const out = { region, uvs, quad };
  cache.set(look, out);
  return out;
}

function meshCache(look: MeshLook, region: Region): Cached {
  const hit = cache.get(look);
  if (hit && hit.region === region) return hit;
  const uvs = new Float32Array(look.count * 2);
  for (let i = 0; i < look.count; i++) {
    const [u, v] = originalUV(region, look.uvs[i * 2] ?? 0, look.uvs[i * 2 + 1] ?? 0);
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }
  const out = { region, uvs, triangles: new Uint16Array(look.triangles) };
  cache.set(look, out);
  return out;
}

/** World positions of a mesh-like look's vertices (meshes, clips, boxes). */
export function lookVertices<T extends Float32Array | Float64Array = Float32Array>(
  rig: Rig,
  joint: number,
  look: { vertices?: number[]; weights?: number[]; count: number },
  deform?: Float64Array,
  out: T = new Float32Array(look.count * 2) as T,
): T {
  const w = rig.world;
  if (look.weights) {
    const data = look.weights;
    let p = 0;
    let f = 0;
    for (let v = 0; v < look.count; v++) {
      const n = data[p++] ?? 0;
      let x = 0;
      let y = 0;
      for (let k = 0; k < n; k++) {
        const j = (data[p] ?? 0) * 6;
        const vx = (data[p + 1] ?? 0) + (deform ? (deform[f] ?? 0) : 0);
        const vy = (data[p + 2] ?? 0) + (deform ? (deform[f + 1] ?? 0) : 0);
        const weight = data[p + 3] ?? 0;
        x += ((w[j] ?? 1) * vx + (w[j + 1] ?? 0) * vy + (w[j + 4] ?? 0)) * weight;
        y += ((w[j + 2] ?? 0) * vx + (w[j + 3] ?? 1) * vy + (w[j + 5] ?? 0)) * weight;
        p += 4;
        f += 2;
      }
      out[v * 2] = x;
      out[v * 2 + 1] = y;
    }
    return out;
  }
  const verts = look.vertices ?? [];
  const o = joint * 6;
  const a = w[o] ?? 1;
  const b = w[o + 1] ?? 0;
  const c = w[o + 2] ?? 0;
  const d = w[o + 3] ?? 1;
  const tx = w[o + 4] ?? 0;
  const ty = w[o + 5] ?? 0;
  for (let v = 0; v < look.count; v++) {
    const vx = (verts[v * 2] ?? 0) + (deform ? (deform[v * 2] ?? 0) : 0);
    const vy = (verts[v * 2 + 1] ?? 0) + (deform ? (deform[v * 2 + 1] ?? 0) : 0);
    out[v * 2] = a * vx + b * vy + tx;
    out[v * 2 + 1] = c * vx + d * vy + ty;
  }
  return out;
}

export interface DrawOptions {
  /** Multiplies every colour. */
  tint?: Rgba;
  /** Skip these pieces (editor: hide while dragging, solo). */
  skip?: (piece: number) => boolean;
}

/** What to draw this frame, in draw order. Images the resolver doesn't know are skipped. */
export function drawList(
  rig: Rig,
  resolve: ResolveRegion,
  options: DrawOptions = {},
): DrawCommand[] {
  const out: DrawCommand[] = [];
  const tint = options.tint ?? [1, 1, 1, 1];
  let clipEnd = -1;
  for (const piece of rig.order) {
    const p = rig.data.pieces[piece];
    if (!p) continue;
    const joint = p.joint;
    let look = rig.active[joint] ? rig.lookOf(piece) : null;
    let pieceTint = tint;
    if (look && p.tintOf !== undefined) {
      // A tint mask shows only over its piece's own picture from the same (or an earlier)
      // outfit, and takes that piece's colour too (flashes, fades).
      const b = p.tintOf;
      const own = rig.data.pieces[b]?.look ?? null;
      if (rig.looks[b] !== own || rig.lookFrom(b) > rig.lookFrom(piece)) look = null;
      else {
        const c = rig.pieceColor(b);
        pieceTint = [tint[0] * c[0], tint[1] * c[1], tint[2] * c[2], tint[3] * c[3]];
      }
    }
    if (look && !options.skip?.(piece)) {
      if (look.type === "clip") {
        if (clipEnd >= 0) out.push({ kind: "unclip" });
        out.push({ kind: "clip", polygon: lookVertices(rig, joint, look) });
        clipEnd = look.end;
      } else if (look.type === "region" || look.type === "mesh") {
        const item = drawPiece(rig, piece, look, resolve, pieceTint);
        if (item) out.push(item);
      }
    }
    if (clipEnd >= 0 && piece === clipEnd) {
      out.push({ kind: "unclip" });
      clipEnd = -1;
    }
  }
  if (clipEnd >= 0) out.push({ kind: "unclip" });
  return out;
}

/** One look of a piece as the rig is posed now (null when its image is unknown or it is clear). */
export function drawPiece(
  rig: Rig,
  piece: number,
  look: RegionLook | MeshLook,
  resolve: ResolveRegion,
  tint: Rgba,
): DrawItem | null {
  const region = resolve(look.image);
  if (!region) return null;
  const p = rig.data.pieces[piece];
  if (!p) return null;
  const pc = rig.pieceColor(piece);
  const color: Rgba = [
    pc[0] * look.color[0] * tint[0],
    pc[1] * look.color[1] * tint[1],
    pc[2] * look.color[2] * tint[2],
    pc[3] * look.color[3] * tint[3],
  ];
  if (color[3] <= 0.002) return null;
  const dk = rig.pieceDark(piece);
  const dark: { dark?: [number, number, number] } = dk
    ? {
        dark: [
          dk[0] * look.color[0] * tint[0],
          dk[1] * look.color[1] * tint[1],
          dk[2] * look.color[2] * tint[2],
        ],
      }
    : {};
  const joint = p.joint;
  if (look.type === "region") {
    const c = regionCache(look, region);
    const quad = c.quad ?? new Float32Array(8);
    const positions = new Float32Array(8);
    const w = rig.world;
    const o = joint * 6;
    for (let i = 0; i < 4; i++) {
      const x = quad[i * 2] ?? 0;
      const y = quad[i * 2 + 1] ?? 0;
      positions[i * 2] = (w[o] ?? 1) * x + (w[o + 1] ?? 0) * y + (w[o + 4] ?? 0);
      positions[i * 2 + 1] = (w[o + 2] ?? 0) * x + (w[o + 3] ?? 1) * y + (w[o + 5] ?? 0);
    }
    return {
      kind: "draw",
      piece,
      page: region.page,
      blend: p.blend,
      positions,
      uvs: c.uvs,
      triangles: QUAD,
      color,
      ...dark,
    };
  }
  const c = meshCache(look, region);
  const deform = rig.deform.get(`${piece}|${rig.looks[piece]}`);
  return {
    kind: "draw",
    piece,
    page: region.page,
    blend: p.blend,
    positions: lookVertices(rig, joint, look, deform),
    uvs: c.uvs,
    triangles: c.triangles ?? new Uint16Array(look.triangles),
    color,
    ...dark,
  };
}

/** Axis-aligned bounds of a draw list, or null when empty. */
export function drawBounds(
  list: DrawCommand[],
): { x: number; y: number; width: number; height: number } | null {
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  for (const c of list) {
    if (c.kind !== "draw") continue;
    const p = c.positions;
    for (let i = 0; i < p.length; i += 2) {
      const x = p[i] ?? 0;
      const y = p[i + 1] ?? 0;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x0 <= x1 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}
