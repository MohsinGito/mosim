import type { ClipLook } from "@/generated/ClipLook";
import type { LayerFilter } from "@/generated/LayerFilter";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import type { PicOp } from "@/generated/PicOp";
import { adjustLayer } from "./doc";

/*
 * The quick picture editor's color: the same four sliders and looks as a video clip (brightness,
 * contrast, saturation, warmth, each -1..1), kept as live filters on one adjustment layer over
 * the picture. The picture's own pixels never change.
 */

export const QUICK_LAYER = "Quick look";

export const NO_LOOK: ClipLook = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };

/** How far warmth tints the middles and the lights (color balance, -100..100). */
const WARM_MIDS = 40;
const WARM_LIGHTS = 20;

const round = (n: number) => Math.round(n * 1000) / 1000;

/** The quick look's layer, if the picture has one. */
export function quickLayer(doc: PicDoc): PicLayer | undefined {
  return doc.layers.find((l) => l.name === QUICK_LAYER && l.source.kind === "adjust");
}

/** The look a picture has now (none = all zero). */
export function quickLook(doc: PicDoc): ClipLook {
  const l = quickLayer(doc);
  if (!l) return { ...NO_LOOK };
  const p = (filter: string, key: string) =>
    l.filters.find((f) => f.filter === filter && !f.off)?.params[key];
  const b = p("brightness", "brightness");
  const c = p("brightness", "contrast");
  const s = p("hue-saturation", "saturation");
  const w = p("color-balance", "midsR");
  return {
    brightness: b === undefined ? 0 : round((b - 100) / 100),
    contrast: c === undefined ? 0 : round((c - 100) / 100),
    saturation: s === undefined ? 0 : round(s / 100),
    warmth: w === undefined ? 0 : round(w / WARM_MIDS),
  };
}

/** The filters that make a look (only what isn't zero). */
export function lookFilters(look: ClipLook): LayerFilter[] {
  const out: LayerFilter[] = [];
  if (look.brightness || look.contrast)
    out.push({
      id: "q-light",
      filter: "brightness",
      params: { brightness: 100 + look.brightness * 100, contrast: 100 + look.contrast * 100 },
      off: false,
    });
  if (look.saturation)
    out.push({
      id: "q-color",
      filter: "hue-saturation",
      params: { saturation: look.saturation * 100 },
      off: false,
    });
  if (look.warmth)
    out.push({
      id: "q-warm",
      filter: "color-balance",
      params: {
        midsR: look.warmth * WARM_MIDS,
        midsB: -look.warmth * WARM_MIDS,
        lightsR: look.warmth * WARM_LIGHTS,
        lightsB: -look.warmth * WARM_LIGHTS,
      },
      off: false,
    });
  return out;
}

/**
 * Ops that give the picture `look`: its quick layer's filters, the layer added (over the pictures,
 * under any drawing) the first time.
 */
export function quickLookOps(doc: PicDoc, look: ClipLook): PicOp[] {
  const filters = lookFilters(look);
  const l = quickLayer(doc);
  if (l) return [{ op: "set", layer: l.id, path: "filters", value: filters }];
  if (!filters.length) return [];
  return [
    { op: "addLayer", layer: { ...adjustLayer(doc, QUICK_LAYER), filters }, index: under(doc) },
  ];
}

/** Where the quick layer goes: over the last picture, under any drawing on top. */
function under(doc: PicDoc): number {
  let index = 0;
  doc.layers.forEach((x, i) => {
    if (x.source.kind !== "paint" && x.source.kind !== "adjust") index = i + 1;
  });
  return index;
}

/** The picture with `look`, to show while a slider moves (not kept). */
export function withLook(doc: PicDoc, look: ClipLook): PicDoc {
  const filters = lookFilters(look);
  const l = quickLayer(doc);
  if (l) return { ...doc, layers: doc.layers.map((x) => (x.id === l.id ? { ...x, filters } : x)) };
  const layers = [...doc.layers];
  layers.splice(under(doc), 0, { ...adjustLayer(doc, QUICK_LAYER), filters });
  return { ...doc, layers };
}
