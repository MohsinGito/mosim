import type { EffectDef } from "./types";

export const sharpen: EffectDef = {
  id: "sharpen",
  name: "Sharpen",
  blurb: "Crisper edges",
  group: "blur",
  params: [{ id: "amount", name: "Amount", min: 0, max: 2, default: 0.6, step: 0.05 }],
  sample: [
    "let px = vec2f(1.0) / max(size, vec2f(1.0)); let m = prev(uv); let n = prev(uv + vec2f(px.x, 0.0)) + prev(uv - vec2f(px.x, 0.0)) + prev(uv + vec2f(0.0, px.y)) + prev(uv - vec2f(0.0, px.y)); c = vec4f(m.rgb + (m.rgb * 4.0 - n.rgb) * p0.x, m.a);",
    "vec2 px = 1.0 / max(size, vec2(1.0)); vec4 m = prev(uv); vec4 n = prev(uv + vec2(px.x, 0.0)) + prev(uv - vec2(px.x, 0.0)) + prev(uv + vec2(0.0, px.y)) + prev(uv - vec2(0.0, px.y)); c = vec4(m.rgb + (m.rgb * 4.0 - n.rgb) * p0.x, m.a);",
  ],
};
