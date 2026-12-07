import type { EffectDef } from "./types";

/** Bright parts bleed light around them. */
export const glow: EffectDef = {
  id: "glow",
  name: "Glow",
  blurb: "Bright parts shine",
  group: "blur",
  params: [
    { id: "amount", name: "Amount", min: 0, max: 1, default: 0.6, percent: true },
    { id: "radius", name: "Radius", min: 1, max: 48, default: 14, step: 1, unit: "px" },
    { id: "threshold", name: "From brightness", min: 0, max: 1, default: 0.6, percent: true },
  ],
  sample: [
    "let r = p0.y / max(size, vec2f(1.0)); let m = prev(uv); var acc = vec3f(0.0); for (var i = 0; i < 12; i++) { let a = f32(i) * 0.5236; let o = vec2f(cos(a), sin(a)) * r; acc += max(prev(uv + o).rgb - vec3f(p0.z), vec3f(0.0)) + max(prev(uv + o * 0.5).rgb - vec3f(p0.z), vec3f(0.0)); } c = vec4f(m.rgb + acc / 24.0 * p0.x * 3.0, m.a);",
    "vec2 r = p0.y / max(size, vec2(1.0)); vec4 m = prev(uv); vec3 acc = vec3(0.0); for (int i = 0; i < 12; i++) { float a = float(i) * 0.5236; vec2 o = vec2(cos(a), sin(a)) * r; acc += max(prev(uv + o).rgb - vec3(p0.z), vec3(0.0)) + max(prev(uv + o * 0.5).rgb - vec3(p0.z), vec3(0.0)); } c = vec4(m.rgb + acc / 24.0 * p0.x * 3.0, m.a);",
  ],
};
