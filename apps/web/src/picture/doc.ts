import type { LayerTransform } from "@/generated/LayerTransform";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PicOp } from "@/generated/PicOp";

/*
 * The picture document on the editor's side: where layers sit (2×3 matrices between canvas and
 * layer pixels), new layers, and the one op the editor previews on its own copy while a drag or a
 * slider runs (`set`, a value by dotted path). The engine (Rust) applies every op for real.
 */

/** Painted pixels and masks are kept in tiles this many pixels wide (as the engine keeps them). */
export const TILE = 256;

export type Pt = [number, number];
/** a, b, c, d, e, f: x' = a·x + c·y + e, y' = b·x + d·y + f (canvas 2D order). */
export type Mat = [number, number, number, number, number, number];

/** Layer pixels → canvas pixels. */
export function layerMatrix(l: Pick<PicLayer, "width" | "height" | "transform">): Mat {
  const t = l.transform;
  const r = (t.rotate * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const sx = t.scaleX * (t.flipX ? -1 : 1);
  const sy = t.scaleY * (t.flipY ? -1 : 1);
  const a = cos * sx;
  const b = sin * sx;
  const c = -sin * sy;
  const d = cos * sy;
  const hw = l.width / 2;
  const hh = l.height / 2;
  return [a, b, c, d, t.x - a * hw - c * hh, t.y - b * hw - d * hh];
}

export function invert(m: Mat): Mat {
  const [a, b, c, d, e, f] = m;
  const det = a * d - b * c || 1e-12;
  return [d / det, -b / det, -c / det, a / det, (c * f - d * e) / det, (b * e - a * f) / det];
}

export function apply(m: Mat, p: Pt): Pt {
  return [m[0] * p[0] + m[2] * p[1] + m[4], m[1] * p[0] + m[3] * p[1] + m[5]];
}

/** The layer's four corners on the canvas (top left, top right, bottom right, bottom left). */
export function corners(l: Pick<PicLayer, "width" | "height" | "transform">): Pt[] {
  const m = layerMatrix(l);
  return [
    apply(m, [0, 0]),
    apply(m, [l.width, 0]),
    apply(m, [l.width, l.height]),
    apply(m, [0, l.height]),
  ];
}

/** The box around points. */
export function boundsOf(pts: Pt[]): { x: number; y: number; w: number; h: number } {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
}

/** A fresh id not used by any layer (`l<n>`). */
export function newLayerId(doc: PicDoc, prefix = "l"): string {
  const ids = new Set(doc.layers.map((l) => l.id));
  let n = doc.layers.length + 1;
  while (ids.has(`${prefix}${n}`)) n++;
  return `${prefix}${n}`;
}

const centred = (w: number, h: number): LayerTransform => ({
  x: w / 2,
  y: h / 2,
  scaleX: 1,
  scaleY: 1,
  rotate: 0,
  flipX: false,
  flipY: false,
});

const base = (id: string, name: string, w: number, h: number) => ({
  id,
  name,
  width: w,
  height: h,
  transform: centred(w, h),
  hidden: false,
  locked: false,
  opacity: 1,
  blend: "normal" as const,
  filters: [],
  variants: [],
});

/** An empty painted layer over the whole canvas. */
export function paintLayer(doc: PicDoc, name = "Paint"): PicLayer {
  return {
    ...base(newLayerId(doc), name, doc.width, doc.height),
    source: { kind: "paint", tiles: {} },
  };
}

/** An adjustment layer over the whole canvas. */
export function adjustLayer(doc: PicDoc, name: string): PicLayer {
  return { ...base(newLayerId(doc), name, doc.width, doc.height), source: { kind: "adjust" } };
}

/** A text layer: a box of words, centred on the canvas, in the app's font. */
export function textLayer(doc: PicDoc, words = "Your words", at?: Pt): PicLayer {
  const short = Math.min(doc.width, doc.height);
  const size = Math.max(12, Math.round(short / 12));
  const w = Math.max(40, Math.round(doc.width * 0.6));
  const h = Math.round(size * 1.6);
  const l: PicLayer = {
    ...base(newLayerId(doc, "t"), "Text", w, h),
    source: {
      kind: "text",
      text: words,
      texts: {},
      font: "Inter Variable",
      size,
      weight: 700,
      italic: false,
      color: "#ffffff",
      align: "center",
      lineHeight: 1.2,
      spacing: 0,
      fit: true,
      curve: 0,
    },
  };
  l.transform.x = at?.[0] ?? doc.width / 2;
  l.transform.y = at?.[1] ?? doc.height / 2;
  return l;
}

/** A shape layer filling a box (canvas pixels: top left and size). */
export function shapeLayer(
  doc: PicDoc,
  shape: Extract<PicLayer["source"], { kind: "shape" }>["shape"],
  box: { x: number; y: number; w: number; h: number },
  fill: string,
): PicLayer {
  const w = Math.max(1, Math.round(box.w));
  const h = Math.max(1, Math.round(box.h));
  const line = shape === "line" || shape === "arrow";
  const l: PicLayer = {
    ...base(newLayerId(doc, "s"), SHAPE_NAMES[shape], w, h),
    source: {
      kind: "shape",
      shape,
      ...(line ? { stroke: fill } : { fill }),
      strokeWidth: line ? Math.max(2, Math.round(Math.min(doc.width, doc.height) / 150)) : 0,
      radius: 0,
      sides: shape === "star" ? 5 : 6,
      inner: 0.5,
    },
  };
  l.transform.x = box.x + box.w / 2;
  l.transform.y = box.y + box.h / 2;
  return l;
}

export const SHAPE_NAMES = {
  rect: "Box",
  ellipse: "Circle",
  polygon: "Polygon",
  star: "Star",
  line: "Line",
  arrow: "Arrow",
} as const;

/** A layer showing the game's own render (`<id>@<state>.<device>`), centred, fitting the canvas. */
export function gameLayer(doc: PicDoc, shot: string, name: string, w: number, h: number) {
  const l: PicLayer = { ...base(newLayerId(doc, "g"), name, w, h), source: { kind: "game", shot } };
  const k = Math.min(1, (doc.width * 0.8) / w, (doc.height * 0.8) / h);
  l.transform = { ...l.transform, x: doc.width / 2, y: doc.height / 2, scaleX: k, scaleY: k };
  return l;
}

/** A picture layer, centred, at its own size (`src` a blob or project path). */
export function pictureLayer(doc: PicDoc, src: string, name: string, w: number, h: number) {
  const l: PicLayer = { ...base(newLayerId(doc), name, w, h), source: { kind: "picture", src } };
  l.transform.x = doc.width / 2;
  l.transform.y = doc.height / 2;
  return l;
}

function setPath(target: unknown, path: string, value: unknown): unknown {
  const [head, ...rest] = path.split(".");
  if (head === undefined) return target;
  if (Array.isArray(target)) {
    const i = Number(head);
    const copy = [...target];
    copy[i] = rest.length ? setPath(copy[i], rest.join("."), value) : value;
    return copy;
  }
  const obj = (target ?? {}) as Record<string, unknown>;
  return { ...obj, [head]: rest.length ? setPath(obj[head], rest.join("."), value) : value };
}

/**
 * The ops the editor shows at once on its own copy: `set` (the drags and sliders). Others come
 * back from the engine. Returns `null` when one isn't previewed here.
 */
export function preview(doc: PicDoc, ops: readonly PicOp[]): PicDoc | null {
  let out = doc;
  for (const op of ops) {
    if (op.op === "setBoard") {
      const [head, layer, ...rest] = op.path.split(".");
      out = {
        ...out,
        boards: out.boards.map((b) => {
          if (b.id !== op.board) return b;
          if (head === "patches" && layer && !rest.length) {
            const patches = { ...b.patches };
            if (op.value === null) delete patches[layer];
            else patches[layer] = op.value as Record<string, unknown>;
            return { ...b, patches };
          }
          return setPath(b, op.path, op.value) as typeof b;
        }),
      };
      continue;
    }
    if (op.op !== "set") return null;
    out = {
      ...out,
      layers: out.layers.map((l) =>
        l.id === op.layer ? (setPath(l, op.path, op.value) as PicLayer) : l,
      ),
    };
  }
  return out;
}

/** Ops that set a layer's transform to `t` (only what changed). */
export function transformOps(l: PicLayer, t: LayerTransform): PicOp[] {
  return (Object.keys(t) as (keyof LayerTransform)[])
    .filter((k) => t[k] !== l.transform[k])
    .map((k) => ({ op: "set", layer: l.id, path: `transform.${k}`, value: t[k] }));
}

/** The project picture or blob URL for a layer source, given how blobs are reached. */
export interface Urls {
  /** `HASH` is replaced by a blob's hash. */
  blob: string;
  /** Project paths a picture layer points at. */
  files: Record<string, string>;
  /** The game's renders game layers show, by shot (changes when one is made again). */
  shots: Record<string, string>;
  /** Game font files text layers use, by project path. */
  fonts: Record<string, string>;
}

export function srcUrl(urls: Urls, src: string): string | undefined {
  if (src.startsWith("blob:")) return urls.blob.replace("HASH", src.slice(5));
  return urls.files[src];
}
