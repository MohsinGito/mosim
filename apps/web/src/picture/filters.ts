import { blur } from "@/areas/studio/engine/effects/blur";
import { curves } from "@/areas/studio/engine/effects/curves";
import { glow } from "@/areas/studio/engine/effects/glow";
import { grain } from "@/areas/studio/engine/effects/grain";
import { hsl } from "@/areas/studio/engine/effects/hsl";
import { pixelate } from "@/areas/studio/engine/effects/pixelate";
import { sharpen } from "@/areas/studio/engine/effects/sharpen";
import type { EffectDef, EffectParam } from "@/areas/studio/engine/effects/types";
import type { FxUse } from "@/areas/studio/engine/layout";
import type { LayerFilter } from "@/generated/LayerFilter";

/*
 * The picture editor's adjustments and filters: live, on a layer (or, on an adjustment layer, on
 * everything under it). They are the video editor's effects (same shader stages, see
 * `effects/types.ts`) plus the picture ones below; the shared ones are reused, not copied.
 */

const rgb = (id: string, name: string, d: number): EffectParam => ({
  id,
  name,
  min: 0,
  max: 255,
  default: d,
  step: 1,
});

const brightness: EffectDef = {
  id: "brightness",
  name: "Brightness & contrast",
  blurb: "Lighter, darker, punchier",
  group: "color",
  params: [
    { id: "brightness", name: "Brightness", min: 0, max: 200, default: 100, step: 1, unit: "%" },
    { id: "contrast", name: "Contrast", min: 0, max: 200, default: 100, step: 1, unit: "%" },
  ],
  color: [
    "var x = c.rgb * (p0.x / 100.0); x = (x - vec3f(0.5)) * (p0.y / 100.0) + vec3f(0.5); c = vec4f(clamp(x, vec3f(0.0), vec3f(1.0)), c.a);",
    "vec3 x = c.rgb * (p0.x / 100.0); x = (x - 0.5) * (p0.y / 100.0) + 0.5; c.rgb = clamp(x, 0.0, 1.0);",
  ],
};

const hueSaturation: EffectDef = {
  id: "hue-saturation",
  name: "Hue & saturation",
  blurb: "Shift every color, more or less color",
  group: "color",
  params: [
    { id: "hue", name: "Hue", min: -180, max: 180, default: 0, step: 1, unit: "°" },
    { id: "saturation", name: "Saturation", min: -100, max: 100, default: 0, step: 1 },
    { id: "lightness", name: "Lightness", min: -100, max: 100, default: 0, step: 1 },
  ],
  color: [
    "var hsv = rgb2hsv(c.rgb); hsv.x = fract(hsv.x + p0.x / 360.0 + 1.0); var x = hsv2rgb(hsv); x = mix(vec3f(luma(x)), x, 1.0 + p0.y / 100.0); x = select(mix(x, vec3f(1.0), p0.z / 100.0), x * (1.0 + p0.z / 100.0), p0.z < 0.0); c = vec4f(clamp(x, vec3f(0.0), vec3f(1.0)), c.a);",
    "vec3 hsv = rgb2hsv(c.rgb); hsv.x = fract(hsv.x + p0.x / 360.0 + 1.0); vec3 x = hsv2rgb(hsv); x = mix(vec3(luma(x)), x, 1.0 + p0.y / 100.0); x = p0.z < 0.0 ? x * (1.0 + p0.z / 100.0) : mix(x, vec3(1.0), p0.z / 100.0); c.rgb = clamp(x, 0.0, 1.0);",
  ],
};

const levels: EffectDef = {
  id: "levels",
  name: "Levels",
  blurb: "Set the darkest, middle and lightest",
  group: "color",
  params: [
    { id: "black", name: "Black in", min: 0, max: 254, default: 0, step: 1 },
    { id: "white", name: "White in", min: 1, max: 255, default: 255, step: 1 },
    { id: "gamma", name: "Middle", min: 0.1, max: 5, default: 1, step: 0.01 },
    { id: "outBlack", name: "Black out", min: 0, max: 255, default: 0, step: 1 },
    { id: "outWhite", name: "White out", min: 0, max: 255, default: 255, step: 1 },
  ],
  color: [
    "var x = clamp((c.rgb - vec3f(p0.x / 255.0)) / max((p0.y - p0.x) / 255.0, 0.001), vec3f(0.0), vec3f(1.0)); x = pow(x, vec3f(1.0 / max(p0.z, 0.01))); x = mix(vec3f(p0.w / 255.0), vec3f(p1.x / 255.0), x); c = vec4f(x, c.a);",
    "vec3 x = clamp((c.rgb - p0.x / 255.0) / max((p0.y - p0.x) / 255.0, 0.001), 0.0, 1.0); x = pow(x, vec3(1.0 / max(p0.z, 0.01))); c.rgb = mix(vec3(p0.w / 255.0), vec3(p1.x / 255.0), x);",
  ],
};

const exposure: EffectDef = {
  id: "exposure",
  name: "Exposure",
  blurb: "Light in stops, like a camera",
  group: "color",
  params: [
    { id: "exposure", name: "Exposure", min: -3, max: 3, default: 0, step: 0.05 },
    { id: "offset", name: "Offset", min: -0.5, max: 0.5, default: 0, step: 0.01 },
    { id: "gamma", name: "Gamma", min: 0.2, max: 3, default: 1, step: 0.01 },
  ],
  color: [
    "var x = c.rgb * exp2(p0.x) + vec3f(p0.y); x = pow(max(x, vec3f(0.0)), vec3f(1.0 / max(p0.z, 0.01))); c = vec4f(clamp(x, vec3f(0.0), vec3f(1.0)), c.a);",
    "vec3 x = c.rgb * exp2(p0.x) + p0.y; x = pow(max(x, 0.0), vec3(1.0 / max(p0.z, 0.01))); c.rgb = clamp(x, 0.0, 1.0);",
  ],
};

const vibrance: EffectDef = {
  id: "vibrance",
  name: "Vibrance",
  blurb: "Boost dull colors more than bright ones",
  group: "color",
  params: [
    { id: "vibrance", name: "Vibrance", min: -100, max: 100, default: 0, step: 1 },
    { id: "saturation", name: "Saturation", min: -100, max: 100, default: 0, step: 1 },
  ],
  color: [
    "let sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); var x = mix(vec3f(luma(c.rgb)), c.rgb, 1.0 + (p0.x / 100.0) * (1.0 - sat)); x = mix(vec3f(luma(x)), x, 1.0 + p0.y / 100.0); c = vec4f(clamp(x, vec3f(0.0), vec3f(1.0)), c.a);",
    "float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); vec3 x = mix(vec3(luma(c.rgb)), c.rgb, 1.0 + (p0.x / 100.0) * (1.0 - sat)); x = mix(vec3(luma(x)), x, 1.0 + p0.y / 100.0); c.rgb = clamp(x, 0.0, 1.0);",
  ],
};

const tint = (id: string, name: string): EffectParam => ({
  id,
  name,
  min: -100,
  max: 100,
  default: 0,
  step: 1,
});

const colorBalance: EffectDef = {
  id: "color-balance",
  name: "Color balance",
  blurb: "Tint shadows, middles and lights",
  group: "color",
  params: [
    tint("shadowsR", "Shadows red"),
    tint("shadowsG", "Shadows green"),
    tint("shadowsB", "Shadows blue"),
    tint("midsR", "Middles red"),
    tint("midsG", "Middles green"),
    tint("midsB", "Middles blue"),
    tint("lightsR", "Lights red"),
    tint("lightsG", "Lights green"),
    tint("lightsB", "Lights blue"),
  ],
  color: [
    "let l = luma(c.rgb); let ws = 1.0 - smoothstep(0.0, 0.5, l); let wh = smoothstep(0.5, 1.0, l); let wm = 1.0 - ws - wh; let d = (ws * p0.xyz + wm * vec3f(p0.w, p1.x, p1.y) + wh * vec3f(p1.z, p1.w, p2.x)) / 200.0; c = vec4f(clamp(c.rgb + d, vec3f(0.0), vec3f(1.0)), c.a);",
    "float l = luma(c.rgb); float ws = 1.0 - smoothstep(0.0, 0.5, l); float wh = smoothstep(0.5, 1.0, l); float wm = 1.0 - ws - wh; vec3 d = (ws * p0.xyz + wm * vec3(p0.w, p1.x, p1.y) + wh * vec3(p1.z, p1.w, p2.x)) / 200.0; c.rgb = clamp(c.rgb + d, 0.0, 1.0);",
  ],
};

const invert: EffectDef = {
  id: "invert",
  name: "Invert",
  blurb: "Turn colors to their opposites",
  group: "color",
  params: [{ id: "amount", name: "Amount", min: 0, max: 1, default: 1, percent: true }],
  color: [
    "c = vec4f(mix(c.rgb, vec3f(1.0) - c.rgb, p0.x), c.a);",
    "c.rgb = mix(c.rgb, 1.0 - c.rgb, p0.x);",
  ],
};

const threshold: EffectDef = {
  id: "threshold",
  name: "Threshold",
  blurb: "Black and white only",
  group: "color",
  params: [{ id: "level", name: "Level", min: 0, max: 255, default: 128, step: 1 }],
  color: [
    "c = vec4f(vec3f(step(p0.x / 255.0, luma(c.rgb))), c.a);",
    "c.rgb = vec3(step(p0.x / 255.0, luma(c.rgb)));",
  ],
};

const colorOverlay: EffectDef = {
  id: "color-overlay",
  name: "Color overlay",
  blurb: "Fill with one color, shape kept",
  group: "color",
  params: [
    rgb("r", "Red", 255),
    rgb("g", "Green", 255),
    rgb("b", "Blue", 255),
    { id: "amount", name: "Amount", min: 0, max: 1, default: 1, percent: true },
  ],
  color: [
    "c = vec4f(mix(c.rgb, vec3f(p0.x, p0.y, p0.z) / 255.0, p0.w), c.a);",
    "c.rgb = mix(c.rgb, vec3(p0.x, p0.y, p0.z) / 255.0, p0.w);",
  ],
};

/** A line around the shape (inside the layer's own size). */
const outline: EffectDef = {
  id: "outline",
  name: "Outline",
  blurb: "A line around the shape",
  group: "game",
  params: [
    { id: "size", name: "Size", min: 1, max: 32, default: 4, step: 1, unit: "px" },
    rgb("r", "Red", 0),
    rgb("g", "Green", 0),
    rgb("b", "Blue", 0),
    { id: "opacity", name: "Opacity", min: 0, max: 1, default: 1, percent: true },
  ],
  sample: [
    "let o = prev(uv); let r = p0.x / max(size, vec2f(1.0)); var m = 0.0; for (var i = 0; i < 16; i++) { let a = f32(i) * 0.3927; m = max(m, prev(uv + vec2f(cos(a), sin(a)) * r).a); m = max(m, prev(uv + vec2f(cos(a), sin(a)) * r * 0.5).a); } m = m * p1.x; let oa = o.a + m * (1.0 - o.a); let col = vec3f(p0.y, p0.z, p0.w) / 255.0; c = vec4f(select((o.rgb * o.a + col * m * (1.0 - o.a)) / oa, o.rgb, oa <= 0.0), oa);",
    "vec4 o = prev(uv); vec2 r = p0.x / max(size, vec2(1.0)); float m = 0.0; for (int i = 0; i < 16; i++) { float a = float(i) * 0.3927; m = max(m, prev(uv + vec2(cos(a), sin(a)) * r).a); m = max(m, prev(uv + vec2(cos(a), sin(a)) * r * 0.5).a); } m *= p1.x; float oa = o.a + m * (1.0 - o.a); vec3 col = vec3(p0.y, p0.z, p0.w) / 255.0; c = vec4(oa > 0.0 ? (o.rgb * o.a + col * m * (1.0 - o.a)) / oa : o.rgb, oa);",
  ],
};

/** A soft shadow under the shape (inside the layer's own size). */
const shadow: EffectDef = {
  id: "shadow",
  name: "Drop shadow",
  blurb: "A soft shadow under the shape",
  group: "game",
  params: [
    { id: "x", name: "Across", min: -64, max: 64, default: 6, step: 1, unit: "px" },
    { id: "y", name: "Down", min: -64, max: 64, default: 6, step: 1, unit: "px" },
    { id: "softness", name: "Softness", min: 0, max: 32, default: 6, step: 1, unit: "px" },
    { id: "opacity", name: "Opacity", min: 0, max: 1, default: 0.5, percent: true },
    rgb("r", "Red", 0),
    rgb("g", "Green", 0),
    rgb("b", "Blue", 0),
  ],
  sample: [
    "let o = prev(uv); let px = vec2f(1.0) / max(size, vec2f(1.0)); let at = uv - vec2f(p0.x, p0.y) * px; var m = 0.0; for (var i = 0; i < 12; i++) { let a = f32(i) * 0.5236; m += prev(at + vec2f(cos(a), sin(a)) * p0.z * px).a; } m = (m / 12.0 * 0.6 + prev(at).a * 0.4) * p0.w; let oa = o.a + m * (1.0 - o.a); let col = vec3f(p1.x, p1.y, p1.z) / 255.0; c = vec4f(select((o.rgb * o.a + col * m * (1.0 - o.a)) / oa, o.rgb, oa <= 0.0), oa);",
    "vec4 o = prev(uv); vec2 px = vec2(1.0) / max(size, vec2(1.0)); vec2 at = uv - vec2(p0.x, p0.y) * px; float m = 0.0; for (int i = 0; i < 12; i++) { float a = float(i) * 0.5236; m += prev(at + vec2(cos(a), sin(a)) * p0.z * px).a; } m = (m / 12.0 * 0.6 + prev(at).a * 0.4) * p0.w; float oa = o.a + m * (1.0 - o.a); vec3 col = vec3(p1.x, p1.y, p1.z) / 255.0; c = vec4(oa > 0.0 ? (o.rgb * o.a + col * m * (1.0 - o.a)) / oa : o.rgb, oa);",
  ],
};

const noise: EffectDef = { ...grain, name: "Noise", blurb: "Fine random grain" };

export type FilterKind = "adjust" | "filter";

/** Every adjustment and filter, in menu order. A new one is one definition and one line here. */
export function pictureFilters(): readonly { def: EffectDef; kind: FilterKind }[] {
  return [
    { def: brightness, kind: "adjust" },
    { def: levels, kind: "adjust" },
    { def: curves, kind: "adjust" },
    { def: exposure, kind: "adjust" },
    { def: hueSaturation, kind: "adjust" },
    { def: vibrance, kind: "adjust" },
    { def: colorBalance, kind: "adjust" },
    { def: hsl, kind: "adjust" },
    { def: invert, kind: "adjust" },
    { def: threshold, kind: "adjust" },
    { def: blur, kind: "filter" },
    { def: sharpen, kind: "filter" },
    { def: noise, kind: "filter" },
    { def: pixelate, kind: "filter" },
    { def: outline, kind: "filter" },
    { def: shadow, kind: "filter" },
    { def: glow, kind: "filter" },
    { def: colorOverlay, kind: "filter" },
  ];
}

const byId = new Map(pictureFilters().map((f) => [f.def.id, f.def]));

/** A filter by id (`undefined` for one this build doesn't have). */
export function filterDef(id: string): EffectDef | undefined {
  return byId.get(id);
}

/** A filter's settings with the defaults filled in. */
export function filterValues(def: EffectDef, params: Partial<Record<string, number>>): number[] {
  return def.params.map((p) => {
    const v = params[p.id];
    return typeof v === "number" && Number.isFinite(v) ? v : p.default;
  });
}

/** What the compositor draws for a layer's filters: those that are on and known, in order. */
export function filtersFx(filters: readonly LayerFilter[]): FxUse[] {
  const out: FxUse[] = [];
  for (const f of filters) {
    if (f.off) continue;
    const def = filterDef(f.filter);
    if (def) out.push({ def, values: filterValues(def, f.params) });
  }
  return out;
}
