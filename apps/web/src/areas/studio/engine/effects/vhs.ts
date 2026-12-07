import type { EffectDef } from "./types";

/** Worn tape: wobbling lines, smeared color, noise and a rolling band. */
export const vhs: EffectDef = {
  id: "vhs",
  name: "VHS",
  blurb: "Worn videotape",
  group: "retro",
  params: [{ id: "amount", name: "Amount", min: 0, max: 1, default: 0.6, percent: true }],
  uv: [
    "let line = floor(base.y * 240.0); uv.x += (hash21(vec2f(line, floor(time * 30.0))) - 0.5) * 0.004 * p0.x * uvr.z;",
    "float line = floor(base.y * 240.0); uv.x += (hash21(vec2(line, floor(time * 30.0))) - 0.5) * 0.004 * p0.x * uvr.z;",
  ],
  sample: [
    "let o = vec2f(3.0 * p0.x / max(size.x, 1.0), 0.0); let a = prev(uv); c = vec4f(a.r * 0.6 + prev(uv + o * 2.0).r * 0.4, a.g, a.b * 0.7 + prev(uv - o).b * 0.3, a.a);",
    "vec2 o = vec2(3.0 * p0.x / max(size.x, 1.0), 0.0); vec4 a = prev(uv); c = vec4(a.r * 0.6 + prev(uv + o * 2.0).r * 0.4, a.g, a.b * 0.7 + prev(uv - o).b * 0.3, a.a);",
  ],
  color: [
    "let n = hash21(base * size + vec2f(time * 91.0, 0.0)) - 0.5; let band = smoothstep(0.0, 0.03, abs(fract(base.y - time * 0.12) - 0.5)); var x = c.rgb + vec3f(n * 0.09 * p0.x); x = x * mix(1.0 - 0.18 * p0.x, 1.0, band); c = vec4f(mix(x, vec3f(luma(x)), 0.25 * p0.x), c.a);",
    "float n = hash21(base * size + vec2(time * 91.0, 0.0)) - 0.5; float band = smoothstep(0.0, 0.03, abs(fract(base.y - time * 0.12) - 0.5)); vec3 x = c.rgb + vec3(n * 0.09 * p0.x); x *= mix(1.0 - 0.18 * p0.x, 1.0, band); c.rgb = mix(x, vec3(luma(x)), 0.25 * p0.x);",
  ],
};
