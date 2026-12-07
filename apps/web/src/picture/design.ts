import type { Artboard } from "@/generated/Artboard";
import type { FormatSize } from "@/generated/FormatSize";
import type { LayerTransform } from "@/generated/LayerTransform";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PicOp } from "@/generated/PicOp";
import type { Pin } from "@/generated/Pin";
import { boundsOf, corners } from "./doc";

/*
 * Design mode (plan `studio-content`, Phase 3) on the editor's side: one design shown at one of
 * its sizes, with one version of each varying layer, in one language. The document keeps the
 * main canvas, each layer's other versions (patches) and each size's own changes (patches); what
 * the editor draws is the design laid out for the view. Edits made on the view are sent back to
 * where they belong: the shared layer, the picked version, the language, or the size alone.
 */

type Json = Record<string, unknown>;

/** What's shown: a size (`null` = the main canvas), a version per varying layer, a language. */
export interface View {
  board: string | null;
  /** Layer id → the picked version's id (none = the layer as it is). */
  picks: Record<string, string>;
  /** `null` = the main language. */
  lang: string | null;
}

export const MAIN_VIEW: View = { board: null, picks: {}, lang: null };

/** The design has more than the plain picture editor shows. */
export const isDesign = (doc: PicDoc) =>
  Boolean(doc.format) || doc.boards.length > 0 || doc.langs.length > 0;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

/** JSON merge patch: objects merge, anything else replaces, `null` takes a value out. */
export function merge<T>(base: T, patch: unknown): T {
  if (!isObj(patch)) return patch as T;
  const out: Json = isObj(base) ? { ...base } : {};
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k];
    else out[k] = merge(out[k], v);
  }
  return out as T;
}

/** Where a layer keeps itself on another size, when it doesn't say: from where it sits. */
export function autoPin(l: PicLayer, W: number, H: number): Pin {
  const b = boundsOf(corners(l));
  const covers = b.x <= 1 && b.y <= 1 && b.x + b.w >= W - 1 && b.y + b.h >= H - 1;
  if (covers) return { x: "center", y: "center", scale: "fill" };
  const side = (c: number, size: number) =>
    c < size / 3 ? "start" : c > (size * 2) / 3 ? "end" : "center";
  return { x: side(l.transform.x, W), y: side(l.transform.y, H), scale: "fit" };
}

/** A layer placed on a `BW` × `BH` size, from where it sits on the `W` × `H` main canvas. */
export function layoutLayer(l: PicLayer, W: number, H: number, BW: number, BH: number): PicLayer {
  if (W === BW && H === BH) return l;
  const pin = l.pin ?? autoPin(l, W, H);
  const fit = Math.min(BW / W, BH / H);
  const k = pin.scale === "fill" ? Math.max(BW / W, BH / H) : pin.scale === "keep" ? 1 : fit;
  const t = l.transform;
  const place = (side: Pin["x"], v: number, size: number, bsize: number) =>
    side === "start"
      ? v * fit
      : side === "end"
        ? bsize - (size - v) * fit
        : bsize / 2 + (v - size / 2) * (pin.scale === "fill" ? k : fit);
  // A layer filling the size stays round its centre at the cover scale; others keep their
  // distance to their edge at the design's scale.
  return {
    ...l,
    transform: {
      ...t,
      x: place(pin.x, t.x, W, BW),
      y: place(pin.y, t.y, H, BH),
      scaleX: t.scaleX * k,
      scaleY: t.scaleY * k,
    },
  };
}

/** The layer with its picked version and language laid over it (no size yet). */
export function versionOf(l: PicLayer, view: View, doc: PicDoc): PicLayer {
  let out = l;
  const pick = view.picks[l.id];
  const v = pick ? l.variants.find((x) => x.id === pick) : undefined;
  if (v) out = { ...merge(out, v.patch), id: l.id, variants: l.variants };
  const lang = view.lang;
  if (lang && lang !== doc.langs[0] && out.source.kind === "text") {
    const words = out.source.texts[lang];
    if (words !== undefined) out = { ...out, source: { ...out.source, text: words } };
  }
  return out;
}

/** The size a view shows. */
export function boardOf(doc: PicDoc, id: string | null): Artboard | null {
  return id ? (doc.boards.find((b) => b.id === id) ?? null) : null;
}

/** The design as the view shows it: its size, its versions and language, laid out. */
export function layout(doc: PicDoc, view: View): PicDoc {
  const b = boardOf(doc, view.board);
  if (!b && !Object.keys(view.picks).length && !view.lang) return doc;
  const BW = b?.width ?? doc.width;
  const BH = b?.height ?? doc.height;
  return {
    ...doc,
    width: BW,
    height: BH,
    layers: doc.layers.map((l0) => {
      let l = versionOf(l0, view, doc);
      if (b) {
        l = layoutLayer(l, doc.width, doc.height, BW, BH);
        const p = b.patches[l.id];
        if (p) l = { ...merge(l, p), id: l0.id, variants: l0.variants };
      }
      return l;
    }),
  };
}

/** The layer's changed values only show on this size (it was moved or sized here by hand). */
export const onlyHere = (doc: PicDoc, view: View, layer: string) =>
  Boolean(boardOf(doc, view.board)?.patches[layer]);

/** Values that are where a layer sits: on another size they're that size's own. */
const PLACE = new Set(["transform", "width", "height", "hidden"]);

function getPath(target: unknown, parts: string[]): unknown {
  let at = target;
  for (const p of parts) {
    if (Array.isArray(at)) at = at[Number(p)];
    else if (isObj(at)) at = at[p];
    else return undefined;
  }
  return at;
}

function setPath(target: unknown, parts: string[], value: unknown): unknown {
  const [head, ...rest] = parts;
  if (head === undefined) return value;
  if (Array.isArray(target)) {
    const copy = [...target];
    copy[Number(head)] = setPath(copy[Number(head)], rest, value);
    return copy;
  }
  const obj = isObj(target) ? target : {};
  return { ...obj, [head]: setPath(obj[head], rest, value) };
}

/**
 * A patch with one value changed, given the whole layer the value sits in: objects are walked
 * into, but a list is kept whole (patches replace lists).
 */
export function patchSet(patch: Json, whole: unknown, path: string, value: unknown): Json {
  const parts = path.split(".");
  for (let i = 0; i < parts.length - 1; i++) {
    const inner = getPath(whole, parts.slice(0, i + 1));
    if (Array.isArray(inner)) {
      const list = setPath(inner, parts.slice(i + 1), value);
      return setPath(patch, parts.slice(0, i + 1), list) as Json;
    }
  }
  return setPath(patch, parts, value) as Json;
}

/**
 * Edits made on the view, sent where they belong. `set`s on a layer go to: the size's own
 * changes (where it sits, on another size); the picked version (anything else, while one is
 * picked); the language's words (the text, in another language); else the layer itself.
 * Anything else goes as it is.
 */
export function route(ops: readonly PicOp[], doc: PicDoc, view: View): PicOp[] {
  const board = boardOf(doc, view.board);
  const shown = layout(doc, view);
  const out: PicOp[] = [];
  const boardPatch = new Map<string, Json>();
  const variantPatch = new Map<string, Json>();
  const texts = new Map<string, Record<string, string | undefined>>();
  for (const op of ops) {
    if (op.op !== "set") {
      out.push(op);
      continue;
    }
    const l = doc.layers.find((x) => x.id === op.layer);
    const seen = shown.layers.find((x) => x.id === op.layer);
    if (!l || !seen) {
      out.push(op);
      continue;
    }
    const head = op.path.split(".")[0] ?? "";
    if (board && PLACE.has(head)) {
      const p = boardPatch.get(l.id) ?? { ...(board.patches[l.id] ?? {}) };
      // The whole place, so the size keeps it as shown.
      if (head === "transform") {
        const t = (p.transform as LayerTransform | undefined) ?? seen.transform;
        p.transform = setPath(t, op.path.split(".").slice(1), op.value);
      } else p[head] = op.value;
      boardPatch.set(l.id, p);
      continue;
    }
    const pick = view.picks[l.id];
    const vi = pick ? l.variants.findIndex((v) => v.id === pick) : -1;
    const lang = view.lang && view.lang !== doc.langs[0] ? view.lang : null;
    if (lang && op.path === "source.text" && l.source.kind === "text") {
      if (vi >= 0) {
        const v = l.variants[vi];
        const base = variantPatch.get(l.id) ?? (v?.patch as Json);
        variantPatch.set(l.id, patchSet(base, seen, `source.texts.${lang}`, op.value));
      } else {
        const now = texts.get(l.id) ?? { ...l.source.texts };
        now[lang] = op.value as string;
        texts.set(l.id, now);
      }
      continue;
    }
    if (vi >= 0 && head !== "name" && head !== "variants" && head !== "pin") {
      const v = l.variants[vi];
      const base = variantPatch.get(l.id) ?? (v?.patch as Json);
      variantPatch.set(l.id, patchSet(base, versionOf(l, view, doc), op.path, op.value));
      continue;
    }
    out.push(op);
  }
  for (const [layer, patch] of boardPatch) {
    out.push({ op: "setBoard", board: board?.id ?? "", path: `patches.${layer}`, value: patch });
  }
  for (const [layer, patch] of variantPatch) {
    const l = doc.layers.find((x) => x.id === layer);
    if (!l) continue;
    const pick = view.picks[layer];
    out.push({
      op: "set",
      layer,
      path: "variants",
      value: l.variants.map((v) => (v.id === pick ? { ...v, patch } : v)),
    });
  }
  for (const [layer, words] of texts) {
    out.push({ op: "set", layer, path: "source.texts", value: words });
  }
  return out;
}

/** The layers that come in versions, and how many each has (with the layer itself). */
export function axes(doc: PicDoc): { layer: PicLayer; count: number }[] {
  return doc.layers
    .filter((l) => l.variants.length > 0)
    .map((l) => ({ layer: l, count: l.variants.length + 1 }));
}

/** How many versions the design makes (every mix of versions, in every language). */
export function versionCount(doc: PicDoc): number {
  return axes(doc).reduce((n, a) => n * a.count, 1) * Math.max(1, doc.langs.length);
}

/** Every version the design makes, as views on the main canvas. */
export function allVersions(doc: PicDoc): View[] {
  let picks: Record<string, string>[] = [{}];
  for (const { layer } of axes(doc)) {
    const ids = [null, ...layer.variants.map((v) => v.id)];
    picks = picks.flatMap((p) => ids.map((id) => (id ? { ...p, [layer.id]: id } : p)));
  }
  const langs = doc.langs.length ? doc.langs.map((l, i) => (i === 0 ? null : l)) : [null];
  return langs.flatMap((lang) => picks.map((p) => ({ board: null, picks: p, lang })));
}

/** A short name for a version (for file names): its versions' numbers and language. */
export function versionName(doc: PicDoc, view: View): string {
  const parts = axes(doc).map(({ layer }) => {
    const i = layer.variants.findIndex((v) => v.id === view.picks[layer.id]);
    return String(i + 2);
  });
  const lang = view.lang ?? doc.langs[0];
  return [...(parts.length ? [`v${parts.join("-")}`] : []), ...(lang ? [lang] : [])].join("-");
}

/** Every size of the design: the main canvas first. */
export function sizesOf(doc: PicDoc, mainName: string) {
  return [
    { id: null as string | null, name: mainName, width: doc.width, height: doc.height },
    ...doc.boards.map((b) => ({
      id: b.id as string | null,
      name: b.name,
      width: b.width,
      height: b.height,
    })),
  ];
}

/** What's measured about a laid-out size: words that run past its edge. */
export function outside(doc: PicDoc): string[] {
  return doc.layers
    .filter((l) => !l.hidden && l.source.kind === "text")
    .filter((l) => {
      const b = boundsOf(corners(l));
      return (
        b.x < -0.5 || b.y < -0.5 || b.x + b.w > doc.width + 0.5 || b.y + b.h > doc.height + 0.5
      );
    })
    .map((l) => l.name);
}

/** A file against a size's rules: what doesn't fit (exact size, file type, file size). */
export function fileProblems(
  size: Pick<FormatSize, "width" | "height" | "types" | "maxBytes">,
  file: { width: number; height: number; type: string; bytes: number },
): string[] {
  const out: string[] = [];
  if (file.width !== size.width || file.height !== size.height)
    out.push(`is ${file.width}×${file.height}, needs ${size.width}×${size.height}`);
  if (!size.types.includes(file.type)) out.push(`takes ${size.types.join(", ")}, not ${file.type}`);
  if (size.maxBytes !== null && file.bytes > size.maxBytes)
    out.push(`is ${kb(file.bytes)}, the most it takes is ${kb(size.maxBytes)}`);
  return out;
}

export function kb(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / 1024 / 1024).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
