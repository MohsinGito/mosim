import type { EffectDef } from "./types";

/** Shows only a box or an oval of the clip (or everything but it). */
export const mask: EffectDef = {
  id: "mask",
  name: "Mask",
  blurb: "Show only a box or an oval",
  group: "key",
  params: [
    { id: "shape", name: "Oval", min: 0, max: 1, default: 1, step: 1 },
    { id: "x", name: "Across", min: 0, max: 1, default: 0.5, percent: true },
    { id: "y", name: "Down", min: 0, max: 1, default: 0.5, percent: true },
    { id: "width", name: "Width", min: 0, max: 1.5, default: 0.6, percent: true },
    { id: "height", name: "Height", min: 0, max: 1.5, default: 0.6, percent: true },
    { id: "feather", name: "Soft edge", min: 0, max: 0.5, default: 0.05, step: 0.01 },
    { id: "invert", name: "Invert", min: 0, max: 1, default: 0, step: 1 },
  ],
  color: [
    "let q = (base - vec2f(p0.y, p0.z)) / max(vec2f(p0.w, p1.x) * 0.5, vec2f(0.001)); let d = select(max(abs(q.x), abs(q.y)), length(q), p0.x > 0.5); let f = max(p1.y, 0.0001); var m = 1.0 - smoothstep(1.0 - f, 1.0 + f, d); if (p1.z > 0.5) { m = 1.0 - m; } c = vec4f(c.rgb, c.a * m);",
    "vec2 q = (base - vec2(p0.y, p0.z)) / max(vec2(p0.w, p1.x) * 0.5, vec2(0.001)); float d = p0.x > 0.5 ? length(q) : max(abs(q.x), abs(q.y)); float f = max(p1.y, 0.0001); float m = 1.0 - smoothstep(1.0 - f, 1.0 + f, d); if (p1.z > 0.5) { m = 1.0 - m; } c.a *= m;",
  ],
};
