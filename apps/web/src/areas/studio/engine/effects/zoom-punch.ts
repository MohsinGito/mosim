import type { EffectDef } from "./types";

/** A quick push in that settles: at the clip's start, or again every few seconds. */
export const zoomPunch: EffectDef = {
  id: "zoom-punch",
  name: "Zoom punch",
  blurb: "A punchy push in",
  group: "game",
  params: [
    { id: "amount", name: "Amount", min: 0, max: 1, default: 0.5, percent: true },
    { id: "length", name: "Settle time", min: 0.05, max: 2, default: 0.35, step: 0.05, unit: "s" },
    { id: "every", name: "Repeat every", min: 0, max: 8, default: 0, step: 0.1, unit: "s" },
  ],
  uv: [
    "let ph = select(time, time - floor(time / max(p0.z, 0.01)) * p0.z, p0.z > 0.0); let k = p0.x * 0.25 * exp(-ph / max(p0.y, 0.01) * 3.0); uv = (uv - vec2f(0.5)) / (1.0 + k) + vec2f(0.5);",
    "float ph = p0.z > 0.0 ? mod(time, p0.z) : time; float k = p0.x * 0.25 * exp(-ph / max(p0.y, 0.01) * 3.0); uv = (uv - 0.5) / (1.0 + k) + 0.5;",
  ],
};
