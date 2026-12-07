import type { EffectDef } from "./types";

export const vignette: EffectDef = {
  id: "vignette",
  name: "Vignette",
  blurb: "Darker corners",
  group: "color",
  params: [{ id: "amount", name: "Amount", min: 0, max: 1, default: 0.6, percent: true }],
  color: [
    "let d = distance(base, vec2f(0.5)) * 1.4142; c = vec4f(c.rgb * (1.0 - p0.x * smoothstep(0.35, 1.0, d)), c.a);",
    "float d = distance(base, vec2(0.5)) * 1.4142; c.rgb *= 1.0 - p0.x * smoothstep(0.35, 1.0, d);",
  ],
};
