/**
 * The property table (doc 25 C1): every editable property of every Phaser type Mosim supports.
 * One entry drives the inspector field, the JSON Schema (`schemas/phaser-props.schema.json`), the
 * live apply in the game, which code text a hand edit rewrites (`code`), and the property docs.
 *
 * Engine-free on purpose: `get`/`set` read and call the object's own fields and setters, so this
 * file never imports Phaser and the editor UI can load it too.
 */
import type { Json } from "../json";

export type PropType = "number" | "string" | "boolean" | "color" | "texture";

/**
 * How a change reaches the running game: `now` calls the setter, `rebuild` rebuilds the node
 * (keeping its root object), `restart` restarts the scene at a scenario.
 */
export type Applies = "now" | "rebuild" | "restart";

/** A setter call that sets this property: `setScale(2, 3)` sets `scaleY` from argument 1. */
export interface SetterRef {
  name: string;
  arg: number;
  /** The argument that sets it when `arg` is left out (`setScale(2)` sets both from 0). */
  shared?: number;
}

/** Where a property's value can be written in plain Phaser code (doc 25 Part B). */
export interface CodeMap {
  /** Position in `this.add.<factory>(…)` (the scene argument of `new X(scene, …)` not counted). */
  ctorArg?: number;
  /** A key inside that argument when it is an object literal (`text(x, y, s, { fontSize })`). */
  ctorKey?: string;
  /** The key in `this.make.<factory>({ … })`. */
  config?: string;
  /** Setter calls on the object, chained or later on its variable. */
  setters?: SetterRef[];
  /** A plain assignment: `dino.x = 640`. */
  assign?: string;
}

/** A game object, read structurally (no Phaser import). */
export type GameObj = Record<string, unknown>;

export interface PropDef {
  name: string;
  type: PropType;
  default: Json;
  step?: number;
  min?: number;
  max?: number;
  applies: Applies;
  /** Inspector row for compound properties: `position` shows `x` and `y` side by side. */
  pair?: string;
  get: (o: GameObj) => Json | undefined;
  set: (o: GameObj, v: Json) => void;
  code: CodeMap;
  doc: string;
}

export interface TypeDef {
  /** Phaser's `type` string (`Image`). */
  type: string;
  /** The factory method (`this.add.image`). */
  factory: string;
  props: PropDef[];
}

// --- helpers ---------------------------------------------------------------------------------

function call(o: GameObj, method: string, ...args: unknown[]): void {
  const f = o[method];
  if (typeof f === "function") f.apply(o, args);
}

function read(o: GameObj, path: string): Json | undefined {
  let v: unknown = o;
  for (const k of path.split(".")) {
    if (v === null || typeof v !== "object") return undefined;
    v = (v as Record<string, unknown>)[k];
  }
  return typeof v === "number" || typeof v === "string" || typeof v === "boolean" ? v : undefined;
}

const n = (v: Json): number => (typeof v === "number" ? v : Number(v) || 0);
const s = (v: Json): string => (typeof v === "string" ? v : String(v ?? ""));
const b = (v: Json): boolean => v === true;

type Extra = Partial<Omit<PropDef, "name" | "type" | "default" | "get" | "set" | "code" | "doc">>;

function prop(
  name: string,
  type: PropType,
  def: Json,
  code: CodeMap,
  doc: string,
  get: PropDef["get"],
  set: PropDef["set"],
  extra: Extra = {},
): PropDef {
  return { name, type, default: def, applies: "now", ...extra, get, set, code, doc };
}

// --- shared properties -------------------------------------------------------------------------

const position = (x: number | undefined, y: number | undefined): PropDef[] => [
  prop(
    "x",
    "number",
    0,
    {
      ...(x !== undefined ? { ctorArg: x } : {}),
      config: "x",
      setters: [
        { name: "setX", arg: 0 },
        { name: "setPosition", arg: 0 },
      ],
      assign: "x",
    },
    "Horizontal position in world pixels.",
    (o) => read(o, "x"),
    (o, v) => call(o, "setX", n(v)),
    { step: 1, pair: "position" },
  ),
  prop(
    "y",
    "number",
    0,
    {
      ...(y !== undefined ? { ctorArg: y } : {}),
      config: "y",
      setters: [
        { name: "setY", arg: 0 },
        { name: "setPosition", arg: 1, shared: 0 },
      ],
      assign: "y",
    },
    "Vertical position in world pixels.",
    (o) => read(o, "y"),
    (o, v) => call(o, "setY", n(v)),
    { step: 1, pair: "position" },
  ),
];

const angle = prop(
  "angle",
  "number",
  0,
  { config: "angle", setters: [{ name: "setAngle", arg: 0 }], assign: "angle" },
  "Rotation in degrees, clockwise.",
  (o) => read(o, "angle"),
  (o, v) => call(o, "setAngle", n(v)),
  { step: 1 },
);

const scale: PropDef[] = [
  prop(
    "scaleX",
    "number",
    1,
    { setters: [{ name: "setScale", arg: 0 }], assign: "scaleX" },
    "Horizontal scale; 1 is the natural size.",
    (o) => read(o, "scaleX"),
    (o, v) => {
      o.scaleX = n(v);
    },
    { step: 0.05, pair: "scale" },
  ),
  prop(
    "scaleY",
    "number",
    1,
    { setters: [{ name: "setScale", arg: 1, shared: 0 }], assign: "scaleY" },
    "Vertical scale; 1 is the natural size.",
    (o) => read(o, "scaleY"),
    (o, v) => {
      o.scaleY = n(v);
    },
    { step: 0.05, pair: "scale" },
  ),
];

const origin: PropDef[] = [
  prop(
    "originX",
    "number",
    0.5,
    { setters: [{ name: "setOrigin", arg: 0 }], assign: "originX" },
    "Horizontal pivot, 0 (left) to 1 (right).",
    (o) => read(o, "originX"),
    (o, v) => call(o, "setOrigin", n(v), read(o, "originY") ?? 0.5),
    { step: 0.05, min: 0, max: 1, pair: "origin" },
  ),
  prop(
    "originY",
    "number",
    0.5,
    { setters: [{ name: "setOrigin", arg: 1, shared: 0 }], assign: "originY" },
    "Vertical pivot, 0 (top) to 1 (bottom).",
    (o) => read(o, "originY"),
    (o, v) => call(o, "setOrigin", read(o, "originX") ?? 0.5, n(v)),
    { step: 0.05, min: 0, max: 1, pair: "origin" },
  ),
];

const alpha = prop(
  "alpha",
  "number",
  1,
  { config: "alpha", setters: [{ name: "setAlpha", arg: 0 }], assign: "alpha" },
  "Opacity, 0 (invisible) to 1 (opaque).",
  (o) => read(o, "alpha"),
  (o, v) => call(o, "setAlpha", n(v)),
  { step: 0.05, min: 0, max: 1 },
);

const depth = prop(
  "depth",
  "number",
  0,
  { config: "depth", setters: [{ name: "setDepth", arg: 0 }], assign: "depth" },
  "Draw order in the scene; higher draws on top.",
  (o) => read(o, "depth"),
  (o, v) => call(o, "setDepth", n(v)),
  { step: 1 },
);

const visible = prop(
  "visible",
  "boolean",
  true,
  { config: "visible", setters: [{ name: "setVisible", arg: 0 }], assign: "visible" },
  "Whether it is drawn.",
  (o) => read(o, "visible"),
  (o, v) => call(o, "setVisible", b(v)),
);

const flip: PropDef[] = [
  prop(
    "flipX",
    "boolean",
    false,
    {
      config: "flipX",
      setters: [
        { name: "setFlipX", arg: 0 },
        { name: "setFlip", arg: 0 },
      ],
      assign: "flipX",
    },
    "Mirror left to right.",
    (o) => read(o, "flipX"),
    (o, v) => call(o, "setFlipX", b(v)),
  ),
  prop(
    "flipY",
    "boolean",
    false,
    {
      config: "flipY",
      setters: [
        { name: "setFlipY", arg: 0 },
        { name: "setFlip", arg: 1 },
      ],
      assign: "flipY",
    },
    "Mirror top to bottom.",
    (o) => read(o, "flipY"),
    (o, v) => call(o, "setFlipY", b(v)),
  ),
];

const tint = prop(
  "tint",
  "color",
  0xffffff,
  { setters: [{ name: "setTint", arg: 0 }], assign: "tint" },
  "Colour multiplied into the texture (0xffffff is none).",
  (o) => read(o, "tint"),
  (o, v) => call(o, "setTint", n(v)),
);

const texture = (keyArg: number, frameArg: number): PropDef[] => [
  prop(
    "texture",
    "texture",
    "",
    { ctorArg: keyArg, config: "key", setters: [{ name: "setTexture", arg: 0 }] },
    "Texture key, as loaded by the scene.",
    (o) => read(o, "texture.key"),
    (o, v) => call(o, "setTexture", s(v)),
  ),
  prop(
    "frame",
    "string",
    "",
    {
      ctorArg: frameArg,
      config: "frame",
      setters: [
        { name: "setFrame", arg: 0 },
        { name: "setTexture", arg: 1 },
      ],
    },
    "Frame name inside the texture (atlases and sheets).",
    (o) => read(o, "frame.name"),
    (o, v) => call(o, "setFrame", s(v)),
  ),
];

const size = (w: number, h: number, setter: string): PropDef[] => [
  prop(
    "width",
    "number",
    0,
    { ctorArg: w, setters: [{ name: setter, arg: 0 }] },
    "Width in pixels.",
    (o) => read(o, "width"),
    (o, v) => call(o, setter, n(v), read(o, "height") ?? 0),
    { step: 1, min: 0, pair: "size" },
  ),
  prop(
    "height",
    "number",
    0,
    { ctorArg: h, setters: [{ name: setter, arg: 1 }] },
    "Height in pixels.",
    (o) => read(o, "height"),
    (o, v) => call(o, setter, read(o, "width") ?? 0, n(v)),
    { step: 1, min: 0, pair: "size" },
  ),
];

/** Fill colour and opacity, given at `colorArg` and `colorArg + 1` in the factory call. */
const fillAt = (colorArg: number): PropDef[] => [
  prop(
    "fillColor",
    "color",
    0xffffff,
    { ctorArg: colorArg, setters: [{ name: "setFillStyle", arg: 0 }], assign: "fillColor" },
    "Fill colour.",
    (o) => read(o, "fillColor"),
    (o, v) => call(o, "setFillStyle", n(v), read(o, "fillAlpha") ?? 1),
  ),
  prop(
    "fillAlpha",
    "number",
    1,
    { ctorArg: colorArg + 1, setters: [{ name: "setFillStyle", arg: 1 }], assign: "fillAlpha" },
    "Fill opacity, 0 to 1.",
    (o) => read(o, "fillAlpha"),
    (o, v) => call(o, "setFillStyle", read(o, "fillColor") ?? 0xffffff, n(v)),
    { step: 0.05, min: 0, max: 1 },
  ),
];

const fill = fillAt(4);

const common = (x: number | undefined, y: number | undefined): PropDef[] => [
  ...position(x, y),
  angle,
  ...scale,
  alpha,
  depth,
  visible,
];

// --- the table -----------------------------------------------------------------------------------

const textStyle = (key: string, setter: string, doc: string, def: string): PropDef =>
  prop(
    key,
    "string",
    def,
    { ctorArg: 3, ctorKey: key, setters: [{ name: setter, arg: 0 }] },
    doc,
    (o) => read(o, `style.${key}`),
    (o, v) => call(o, setter, s(v)),
  );

/** The supported types, in inspector order. */
export const TYPES: readonly TypeDef[] = [
  {
    type: "Image",
    factory: "image",
    props: [...common(0, 1), ...origin, ...flip, tint, ...texture(2, 3)],
  },
  {
    type: "Sprite",
    factory: "sprite",
    props: [...common(0, 1), ...origin, ...flip, tint, ...texture(2, 3)],
  },
  {
    type: "Text",
    factory: "text",
    props: [
      ...common(0, 1),
      ...origin,
      ...flip,
      prop(
        "text",
        "string",
        "",
        { ctorArg: 2, config: "text", setters: [{ name: "setText", arg: 0 }], assign: "text" },
        "The text shown.",
        (o) => read(o, "text"),
        (o, v) => call(o, "setText", s(v)),
      ),
      textStyle("fontSize", "setFontSize", "Font size, e.g. 32px.", "16px"),
      textStyle("fontFamily", "setFontFamily", "Font family.", "Courier"),
      textStyle("color", "setColor", "Text colour as CSS, e.g. #ffffff.", "#fff"),
    ],
  },
  {
    type: "BitmapText",
    factory: "bitmapText",
    props: [
      ...common(0, 1),
      ...origin,
      ...flip,
      tint,
      prop(
        "font",
        "string",
        "",
        { ctorArg: 2, setters: [{ name: "setFont", arg: 0 }] },
        "Bitmap font key.",
        (o) => read(o, "font"),
        (o, v) => call(o, "setFont", s(v)),
      ),
      prop(
        "text",
        "string",
        "",
        { ctorArg: 3, setters: [{ name: "setText", arg: 0 }], assign: "text" },
        "The text shown.",
        (o) => read(o, "text"),
        (o, v) => call(o, "setText", s(v)),
      ),
      prop(
        "fontSize",
        "number",
        0,
        { ctorArg: 4, setters: [{ name: "setFontSize", arg: 0 }], assign: "fontSize" },
        "Font size in pixels.",
        (o) => read(o, "fontSize"),
        (o, v) => call(o, "setFontSize", n(v)),
        { step: 1, min: 0 },
      ),
    ],
  },
  { type: "Container", factory: "container", props: common(0, 1) },
  {
    type: "NineSlice",
    factory: "nineslice",
    props: [...common(0, 1), ...origin, ...texture(2, 3), ...size(4, 5, "setSize")],
  },
  {
    type: "TileSprite",
    factory: "tileSprite",
    props: [
      ...common(0, 1),
      ...origin,
      ...flip,
      tint,
      ...size(2, 3, "setSize"),
      ...texture(4, 5),
      prop(
        "tilePositionX",
        "number",
        0,
        { setters: [{ name: "setTilePosition", arg: 0 }], assign: "tilePositionX" },
        "Horizontal scroll of the tiled texture.",
        (o) => read(o, "tilePositionX"),
        (o, v) => {
          o.tilePositionX = n(v);
        },
        { step: 1, pair: "tilePosition" },
      ),
      prop(
        "tilePositionY",
        "number",
        0,
        { setters: [{ name: "setTilePosition", arg: 1 }], assign: "tilePositionY" },
        "Vertical scroll of the tiled texture.",
        (o) => read(o, "tilePositionY"),
        (o, v) => {
          o.tilePositionY = n(v);
        },
        { step: 1, pair: "tilePosition" },
      ),
    ],
  },
  {
    type: "Rectangle",
    factory: "rectangle",
    props: [...common(0, 1), ...origin, ...size(2, 3, "setSize"), ...fill],
  },
  {
    type: "Ellipse",
    factory: "ellipse",
    props: [...common(0, 1), ...origin, ...size(2, 3, "setSize"), ...fill],
  },
  {
    // `this.add.circle(x, y, radius, color, alpha)` makes an Arc; games use it far more than
    // `this.add.arc`, whose colour comes later (after the angles).
    type: "Arc",
    factory: "circle",
    props: [
      ...common(0, 1),
      ...origin,
      prop(
        "radius",
        "number",
        128,
        { ctorArg: 2, setters: [{ name: "setRadius", arg: 0 }], assign: "radius" },
        "Radius in pixels.",
        (o) => read(o, "radius"),
        (o, v) => call(o, "setRadius", n(v)),
        { step: 1, min: 0 },
      ),
      ...fillAt(3),
    ],
  },
  // Drawn with calls (`fillRect`, `lineTo`…); only where it sits and how it shows are props.
  { type: "Graphics", factory: "graphics", props: common(undefined, undefined) },
];

const byType = new Map(TYPES.map((t) => [t.type, t]));
const byFactory = new Map(TYPES.map((t) => [t.factory, t]));

/** The table entry for a Phaser `type` string (`Image`), if Mosim supports it. */
export function typeDef(type: string): TypeDef | undefined {
  return byType.get(type);
}

/** The table entry for a factory method (`image`), if Mosim supports it. */
export function factoryDef(factory: string): TypeDef | undefined {
  return byFactory.get(factory);
}

/** One property of a type. */
export function propDef(type: string, name: string): PropDef | undefined {
  return byType.get(type)?.props.find((p) => p.name === name);
}

/** Every table property's current value on a live object. */
export function readProps(type: string, o: GameObj): Record<string, Json> {
  const out: Record<string, Json> = {};
  for (const p of byType.get(type)?.props ?? []) {
    const v = p.get(o);
    if (v !== undefined) out[p.name] = v;
  }
  return out;
}

/**
 * Sets properties on a live object through the table (`applies: now`). Returns the names that
 * the table doesn't know or that need more than a setter.
 */
export function applyProps(type: string, o: GameObj, values: Record<string, Json>): string[] {
  const skipped: string[] = [];
  for (const [name, v] of Object.entries(values)) {
    const p = propDef(type, name);
    if (p && p.applies === "now") p.set(o, v);
    else skipped.push(name);
  }
  return skipped;
}
