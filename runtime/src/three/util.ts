/** Small helpers for the Three adapter: token colours, eases, asset URLs, disposal. */
import type { Camera, Material, Object3D } from "three";
import { type Content, publicUrl } from "../core/content";
import type { Json, JsonObject } from "../core/json";
import { obj, str } from "../core/json";

/** What the adapter needs from a renderer (`WebGLRenderer`, `WebGPURenderer`…). */
export interface RendererLike {
  domElement: HTMLCanvasElement;
  render(scene: Object3D, camera: Camera): unknown;
  setAnimationLoop?(callback: ((time: number) => void) | null): unknown;
}

export interface Color {
  /** 0xRRGGBB. */
  hex: number;
  alpha: number;
  css: string;
}

/** A colour from a token name (`flame`), hex (`#RGB`, `#RRGGBB`, `#RRGGBBAA`) or a 0xRRGGBB number. */
export function color(tokens: JsonObject, value: Json | undefined): Color | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
    const hex = value & 0xffffff;
    return { hex, alpha: 1, css: `#${hex.toString(16).padStart(6, "0")}` };
  }
  let v = str(value);
  if (!v) return undefined;
  const named = str(obj(tokens.color)?.[v]);
  if (named) v = named;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v);
  if (!m?.[1]) return undefined;
  let h = m[1];
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const hex = Number.parseInt(h.slice(0, 6), 16);
  const alpha = h.length === 8 ? Number.parseInt(h.slice(6), 16) / 255 : 1;
  return { hex, alpha, css: `#${h.slice(0, 6)}` };
}

export type Ease = (k: number) => number;

const backS = 1.70158;
const bounce: Ease = (k) => {
  const n = 7.5625;
  const d = 2.75;
  if (k < 1 / d) return n * k * k;
  if (k < 2 / d) return n * (k - 1.5 / d) * (k - 1.5 / d) + 0.75;
  if (k < 2.5 / d) return n * (k - 2.25 / d) * (k - 2.25 / d) + 0.9375;
  return n * (k - 2.625 / d) * (k - 2.625 / d) + 0.984375;
};

/** The ease names feel files use (same set as the Phaser player). */
export const EASES: Record<string, Ease> = {
  linear: (k) => k,
  quadIn: (k) => k * k,
  quadOut: (k) => k * (2 - k),
  quadInOut: (k) => (k < 0.5 ? 2 * k * k : -1 + (4 - 2 * k) * k),
  cubicOut: (k) => 1 - (1 - k) ** 3,
  sineInOut: (k) => -(Math.cos(Math.PI * k) - 1) / 2,
  backOut: (k) => 1 + (backS + 1) * (k - 1) ** 3 + backS * (k - 1) ** 2,
  backIn: (k) => (backS + 1) * k ** 3 - backS * k * k,
  elasticOut: (k) =>
    k === 0 || k === 1 ? k : 2 ** (-10 * k) * Math.sin(((k * 10 - 0.75) * 2 * Math.PI) / 3) + 1,
  bounceOut: bounce,
  expoOut: (k) => (k === 1 ? 1 : 1 - 2 ** (-10 * k)),
};

export function ease(name: string | undefined, fallback = "quadOut"): Ease {
  return (name && EASES[name]) || EASES[fallback] || ((k) => k);
}

/** URL for a model path from content (`chest.glb` → `/models/chest.glb`), honouring aliases. */
export function modelUrl(content: Content, path: string): string {
  const alias = content.aliases[path];
  if (alias) return publicUrl(content, alias);
  if (/^(https?:|data:|blob:|\/)/.test(path)) return path;
  return content.assets.models + path;
}

/** Frees geometries and materials under `root` (textures are shared and cached, so they stay). */
export function dispose(root: Object3D): void {
  root.traverse((o) => {
    const m = o as Object3D & { geometry?: { dispose(): void }; material?: Material | Material[] };
    if (o.userData.mosimShared) return;
    m.geometry?.dispose();
    const mats = Array.isArray(m.material) ? m.material : m.material ? [m.material] : [];
    for (const mat of mats) mat.dispose();
  });
}

/** Every material under `root`, for fades. */
export function materials(root: Object3D): (Material & { opacity: number })[] {
  const out: (Material & { opacity: number })[] = [];
  root.traverse((o) => {
    const m = (o as { material?: Material | Material[] }).material;
    for (const mat of Array.isArray(m) ? m : m ? [m] : []) out.push(mat);
  });
  return out;
}
