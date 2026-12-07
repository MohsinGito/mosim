import type { EffectDef } from "./types";

/** Rows of the picture jump sideways and the colors tear. */
export const glitch: EffectDef = {
  id: "glitch",
  name: "Glitch",
  blurb: "Digital tearing",
  group: "retro",
  params: [
    { id: "amount", name: "Amount", min: 0, max: 1, default: 0.5, percent: true },
    { id: "speed", name: "Speed", min: 0.2, max: 4, default: 1, step: 0.1, unit: "×" },
  ],
  uv: [
    "let tb = floor(time * p0.y * 8.0); let row = floor(base.y * 24.0); if (hash21(vec2f(row, tb)) > 1.0 - p0.x * 0.35) { uv.x += (hash21(vec2f(tb, row + 7.0)) - 0.5) * 0.15 * p0.x * uvr.z; }",
    "float tb = floor(time * p0.y * 8.0); float row = floor(base.y * 24.0); if (hash21(vec2(row, tb)) > 1.0 - p0.x * 0.35) { uv.x += (hash21(vec2(tb, row + 7.0)) - 0.5) * 0.15 * p0.x * uvr.z; }",
  ],
  sample: [
    "let o = vec2f((hash21(vec2f(floor(time * p0.y * 8.0), 3.0)) - 0.5) * 0.03 * p0.x, 0.0); let a = prev(uv); c = vec4f(prev(uv + o).r, a.g, prev(uv - o).b, a.a);",
    "vec2 o = vec2((hash21(vec2(floor(time * p0.y * 8.0), 3.0)) - 0.5) * 0.03 * p0.x, 0.0); vec4 a = prev(uv); c = vec4(prev(uv + o).r, a.g, prev(uv - o).b, a.a);",
  ],
};
