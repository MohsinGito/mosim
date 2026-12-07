/**
 * A moment's feel (doc 08), as Play's Scenarios tab tunes it: layer types and their params, and
 * the JSON-patch ops edits send through the edit loop.
 */
import type { JsonObject, PatchOp } from "@mosim/runtime";

export const LAYER_TYPES = [
  "shake",
  "flash",
  "squash",
  "punch",
  "tween",
  "hitstop",
  "particles",
  "sprite",
  "number",
  "sound",
  "ring",
  "trail",
  "slowmo",
  "camera",
] as const;
export type LayerType = (typeof LAYER_TYPES)[number];

/** Curves the players understand (doc 03), short on purpose. */
export const EASES = [
  "linear",
  "quadOut",
  "quadIn",
  "quadInOut",
  "cubicOut",
  "sineInOut",
  "backOut",
  "backIn",
  "elasticOut",
  "bounceOut",
  "expoOut",
] as const;

export const PARTICLE_PRESETS = ["embers", "sparks", "snow", "confetti"] as const;

export type Field =
  | {
      key: string;
      label: string;
      kind: "number";
      min: number;
      max: number;
      step: number;
      /** What the players use when the key is absent. */
      def: number;
    }
  | { key: string; label: string; kind: "color" }
  | { key: string; label: string; kind: "text" }
  | { key: string; label: string; kind: "sound" }
  | { key: string; label: string; kind: "select"; options: readonly string[] }
  | { key: string; label: string; kind: "pair"; min: number; max: number; step: number };

const n = (
  key: string,
  label: string,
  min: number,
  max: number,
  step: number,
  def: number,
): Field => ({ key, label, kind: "number", min, max, step, def });

/** Params per layer type, beyond `t`, `duration`, `label`, `target`, `ease`. */
export const FIELDS: Record<LayerType, Field[]> = {
  shake: [n("amount", "Amount px", 0, 40, 1, 6)],
  flash: [{ key: "color", label: "Colour", kind: "color" }, n("alpha", "Alpha", 0, 1, 0.05, 0.5)],
  squash: [n("amount", "Amount", 0, 0.6, 0.01, 0.12)],
  punch: [{ key: "offset", label: "Offset x, y", kind: "pair", min: -80, max: 80, step: 1 }],
  tween: [
    n("to.x", "Move x", -200, 200, 1, 0),
    n("to.y", "Move y", -200, 200, 1, 0),
    n("to.scale", "Scale to", 0, 3, 0.05, 1),
    n("to.alpha", "Alpha to", 0, 1, 0.05, 1),
    n("to.angle", "Turn °", -360, 360, 1, 0),
  ],
  hitstop: [],
  particles: [
    { key: "preset", label: "Preset", kind: "select", options: PARTICLE_PRESETS },
    n("count", "Count", 0, 80, 1, 12),
    { key: "image", label: "Effect art", kind: "text" },
    n("size", "Art size", 0.1, 4, 0.05, 1),
  ],
  sprite: [
    { key: "image", label: "Effect art", kind: "text" },
    n("scale", "Scale", 0.1, 4, 0.05, 1),
    { key: "offset", label: "Offset x, y", kind: "pair", min: -200, max: 200, step: 1 },
    { key: "blend", label: "Blend", kind: "select", options: ["normal", "add"] },
  ],
  number: [
    { key: "value", label: "Value", kind: "text" },
    { key: "style", label: "Text style", kind: "text" },
    n("scale", "Scale", 0.2, 3, 0.05, 1),
    n("rise", "Rise px", 0, 240, 1, 80),
  ],
  sound: [{ key: "sound", label: "Sound event", kind: "sound" }],
  ring: [
    { key: "color", label: "Colour", kind: "color" },
    { key: "radius", label: "Radius from, to", kind: "pair", min: 0, max: 400, step: 1 },
    n("width", "Width", 1, 30, 1, 6),
  ],
  trail: [
    { key: "color", label: "Colour", kind: "color" },
    n("size", "Size", 0.1, 2, 0.05, 0.6),
    n("life", "Life ms", 50, 1500, 10, 320),
  ],
  slowmo: [n("scale", "Time scale", 0.05, 1, 0.05, 0.3)],
  camera: [n("zoom", "Zoom", 0.5, 2, 0.01, 1.1)],
};

/** Layers that move something, so `target` and `ease` mean something. */
export const TARGETED: ReadonlySet<string> = new Set([
  "squash",
  "punch",
  "tween",
  "trail",
  "camera",
]);

/** Default length when a layer has none (matches the players). */
export function layerDuration(layer: JsonObject): number {
  const d = Number(layer.duration ?? layer.dur);
  return Number.isFinite(d) && d > 0 ? d : 120;
}

export function layerStart(layer: JsonObject): number {
  const t = Number(layer.t);
  return Number.isFinite(t) && t > 0 ? t : 0;
}

/** Reads a dotted key (`to.x`) from a layer. */
export function getField(layer: JsonObject, key: string): unknown {
  let v: unknown = layer;
  for (const part of key.split(".")) {
    if (!v || typeof v !== "object" || Array.isArray(v)) return undefined;
    v = (v as JsonObject)[part];
  }
  return v;
}

const esc = (s: string) => s.replace(/~/g, "~0").replace(/\//g, "~1");

/** Ops that set (or with `undefined`, remove) a dotted key on layer `index`. */
export function setFieldOps(
  layer: JsonObject,
  index: number,
  key: string,
  value: unknown,
): PatchOp[] {
  const base = `/layers/${index}`;
  const parts = key.split(".");
  const path = `${base}/${parts.map(esc).join("/")}`;
  const current = getField(layer, key);
  if (value === undefined || value === "") {
    return current === undefined ? [] : [{ op: "remove", path }];
  }
  if (parts.length > 1) {
    const [head, ...rest] = parts as [string, ...string[]];
    const parent = layer[head];
    if (!parent || typeof parent !== "object" || Array.isArray(parent)) {
      // Build the missing parent in one op (`to: { x: 20 }`).
      let nested: unknown = value;
      for (const p of [...rest].reverse()) nested = { [p]: nested };
      return [{ op: "add", path: `${base}/${esc(head)}`, value: nested as never }];
    }
  }
  return [{ op: current === undefined ? "add" : "replace", path, value: value as never }];
}

/** Each layer type's colour on the strip and timing bars. */
export const LAYER_TONE: Record<string, string> = {
  shake: "bg-accent",
  flash: "bg-warn",
  squash: "bg-iris",
  punch: "bg-iris",
  tween: "bg-iris-2",
  hitstop: "bg-bad",
  slowmo: "bg-bad",
  particles: "bg-ok",
  sprite: "bg-ok",
  sound: "bg-info",
  number: "bg-warn",
  ring: "bg-accent-2",
  trail: "bg-ok",
  camera: "bg-muted",
};
