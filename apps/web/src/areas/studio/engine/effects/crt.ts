import type { EffectDef } from "./types";

/** An old TV: a curved screen, scanlines and dark corners. */
export const crt: EffectDef = {
  id: "crt",
  name: "CRT",
  blurb: "Old TV screen",
  group: "retro",
  params: [
    { id: "amount", name: "Scanlines", min: 0, max: 1, default: 0.6, percent: true },
    { id: "curve", name: "Curve", min: 0, max: 1, default: 0.5, percent: true },
  ],
  uv: [
    "let q = base * 2.0 - vec2f(1.0); let nb = q * (1.0 + p0.y * 0.12 * dot(q, q)) * 0.5 + vec2f(0.5); uv = uvr.xy + nb * uvr.zw;",
    "vec2 q = base * 2.0 - 1.0; vec2 nb = q * (1.0 + p0.y * 0.12 * dot(q, q)) * 0.5 + 0.5; uv = uvr.xy + nb * uvr.zw;",
  ],
  color: [
    "let q = base * 2.0 - vec2f(1.0); let nb = q * (1.0 + p0.y * 0.12 * dot(q, q)) * 0.5 + vec2f(0.5); let inside = step(0.0, nb.x) * step(nb.x, 1.0) * step(0.0, nb.y) * step(nb.y, 1.0); let sl = 0.5 + 0.5 * sin(nb.y * min(size.y, 720.0) * 3.1416); let v = 1.0 - 0.35 * dot(q, q) * p0.y; c = vec4f(c.rgb * mix(1.0, 0.65 + 0.35 * sl, p0.x) * v * inside, c.a);",
    "vec2 q = base * 2.0 - 1.0; vec2 nb = q * (1.0 + p0.y * 0.12 * dot(q, q)) * 0.5 + 0.5; float inside = step(0.0, nb.x) * step(nb.x, 1.0) * step(0.0, nb.y) * step(nb.y, 1.0); float sl = 0.5 + 0.5 * sin(nb.y * min(size.y, 720.0) * 3.1416); float v = 1.0 - 0.35 * dot(q, q) * p0.y; c.rgb = c.rgb * mix(1.0, 0.65 + 0.35 * sl, p0.x) * v * inside;",
  ],
};
