import type { EffectDef } from "./types";

export const grain: EffectDef = {
  id: "grain",
  name: "Film grain",
  blurb: "Fine moving grain",
  group: "retro",
  params: [
    { id: "amount", name: "Amount", min: 0, max: 1, default: 0.35, percent: true },
    { id: "size", name: "Grain size", min: 1, max: 6, default: 1.5, step: 0.5, unit: "px" },
  ],
  color: [
    "let g = hash21(floor(base * size / max(p0.y, 1.0)) + vec2f(fract(time * 24.0) * 97.0, 0.0)) - 0.5; c = vec4f(c.rgb + vec3f(g * p0.x * 0.35), c.a);",
    "float g = hash21(floor(base * size / max(p0.y, 1.0)) + vec2(fract(time * 24.0) * 97.0, 0.0)) - 0.5; c.rgb += vec3(g * p0.x * 0.35);",
  ],
};
