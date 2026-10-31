import type { BinaryOutput } from './output';

export type J = Record<string, any>;

/** Name lookups over the 4.3 JSON, in the order core SkeletonBinary indexes them. */
export interface Ctx {
  root: J;
  nonessential: boolean;
  bones: Map<string, number>;
  slots: Map<string, number>;
  /** `<type>:<name>` -> index in `constraints` */
  constraints: Map<string, number>;
  /** binary skin order: default first (only when it has attachments), then the rest */
  skins: Map<string, number>;
  events: Map<string, { index: number; json: J }>;
  animations: Map<string, number>;
}

export function need<T>(map: Map<string, T>, key: string, what: string): T {
  const v = map.get(key);
  if (v === undefined) throw new Error(`Binary export: unknown ${what} ${key}`);
  return v;
}

/** core json getValue: `map[key]` unless undefined. */
export const get = <T = any>(map: J, key: string, fallback: unknown): T => (map[key] !== undefined ? map[key] : fallback) as T;

/** Hex color as Color.setFromString reads it, packed 0xRRGGBBAA. */
export function rgba8888(hex: string | null | undefined, fallback = 0xffffffff): number {
  if (!hex) return fallback | 0;
  const [r, g, b, a] = colorBytes(hex);
  return ((r << 24) | (g << 16) | (b << 8) | a) | 0;
}

export function rgb888(hex: string): number {
  const [r, g, b] = colorBytes(hex);
  return (r << 16) | (g << 8) | b;
}

export function colorBytes(hex: string): [number, number, number, number] {
  const h = hex.charAt(0) === '#' ? hex.slice(1) : hex;
  const at = (i: number) => parseInt(h.substr(i, 2), 16);
  return [at(0), at(2), at(4), h.length !== 8 ? 255 : at(6)];
}

export const PROPERTY = ['rotate', 'x', 'y', 'scaleX', 'scaleY', 'shearY'];
export const enumIndex = (names: string[], name: string) => names.indexOf(name[0].toUpperCase() + name.slice(1));

/** Unweighted: `count` x,y pairs. Weighted: per vertex `n, (bone, x, y, weight) * n`. */
export function writeVertices(out: BinaryOutput, vertices: number[], vertexCount: number) {
  out.int(vertexCount);
  if (vertices.length === vertexCount * 2) {
    for (const v of vertices) out.float(v);
    return;
  }
  let records = 0, influences = 0;
  for (let i = 0; i < vertices.length; records++) {
    influences += vertices[i];
    i += 1 + vertices[i] * 4;
  }
  out.int(records + influences);
  for (let i = 0; i < vertices.length;) {
    const count = vertices[i++];
    out.int(count);
    for (let k = 0; k < count; k++, i += 4) {
      out.int(vertices[i]);
      out.float(vertices[i + 1]);
      out.float(vertices[i + 2]);
      out.float(vertices[i + 3]);
    }
  }
}


export const isWeighted = (vertices: number[], vertexCount: number) => vertices.length !== vertexCount * 2;
