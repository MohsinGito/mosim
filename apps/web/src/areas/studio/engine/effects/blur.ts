import type { EffectDef } from "./types";

/** A soft blur (17 reads in two rings). */
export const blur: EffectDef = {
  id: "blur",
  name: "Blur",
  blurb: "Soft and out of focus",
  group: "blur",
  params: [{ id: "radius", name: "Radius", min: 0, max: 40, default: 8, step: 1, unit: "px" }],
  sample: [
    "let r = p0.x / max(size, vec2f(1.0)); var acc = prev(uv) * 0.2; for (var i = 0; i < 8; i++) { let a = f32(i) * 0.7854; acc += prev(uv + vec2f(cos(a), sin(a)) * r) * 0.06; acc += prev(uv + vec2f(cos(a + 0.3927), sin(a + 0.3927)) * r * 0.5) * 0.04; } c = acc;",
    "vec2 r = p0.x / max(size, vec2(1.0)); vec4 acc = prev(uv) * 0.2; for (int i = 0; i < 8; i++) { float a = float(i) * 0.7854; acc += prev(uv + vec2(cos(a), sin(a)) * r) * 0.06; acc += prev(uv + vec2(cos(a + 0.3927), sin(a + 0.3927)) * r * 0.5) * 0.04; } c = acc;",
  ],
};
