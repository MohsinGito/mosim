import type { EffectDef } from "./types";

/** Red and blue pulled apart, as on a hit or a glitchy screen. */
export const colorSplit: EffectDef = {
  id: "color-split",
  name: "Color split",
  blurb: "Red and blue pulled apart",
  group: "game",
  params: [
    { id: "amount", name: "Distance", min: 0, max: 40, default: 8, step: 1, unit: "px" },
    { id: "angle", name: "Angle", min: 0, max: 360, default: 0, step: 1, unit: "°" },
  ],
  sample: [
    "let a = radians(p0.y); let o = vec2f(cos(a), sin(a)) * p0.x / max(size, vec2f(1.0)); let r = prev(uv + o); let g = prev(uv); let b = prev(uv - o); c = vec4f(r.r, g.g, b.b, max(max(r.a, g.a), b.a));",
    "float a = radians(p0.y); vec2 o = vec2(cos(a), sin(a)) * p0.x / max(size, vec2(1.0)); vec4 r = prev(uv + o); vec4 g = prev(uv); vec4 b = prev(uv - o); c = vec4(r.r, g.g, b.b, max(max(r.a, g.a), b.a));",
  ],
};
