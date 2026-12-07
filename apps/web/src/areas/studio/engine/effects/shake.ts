import type { EffectDef } from "./types";

/** Camera shake: the picture jitters (and zooms in a touch so no edge shows). */
export const shake: EffectDef = {
  id: "shake",
  name: "Shake",
  blurb: "Camera shake on a hit",
  group: "game",
  params: [
    { id: "amount", name: "Amount", min: 0, max: 1, default: 0.4, percent: true },
    { id: "speed", name: "Speed", min: 0.5, max: 12, default: 4, step: 0.5, unit: "×" },
  ],
  uv: [
    "let tt = time * p0.y; let off = vec2f(sin(tt * 6.283 + 1.3) + 0.5 * sin(tt * 17.1), cos(tt * 7.7) + 0.5 * sin(tt * 13.3 + 2.0)) * p0.x * 0.012; uv = (uv - vec2f(0.5)) * (1.0 - p0.x * 0.04) + vec2f(0.5) + off;",
    "float tt = time * p0.y; vec2 off = vec2(sin(tt * 6.283 + 1.3) + 0.5 * sin(tt * 17.1), cos(tt * 7.7) + 0.5 * sin(tt * 13.3 + 2.0)) * p0.x * 0.012; uv = (uv - 0.5) * (1.0 - p0.x * 0.04) + 0.5 + off;",
  ],
};
