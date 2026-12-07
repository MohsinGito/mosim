import type { EffectDef } from "./types";

export const pixelate: EffectDef = {
  id: "pixelate",
  name: "Pixelate",
  blurb: "Big blocky pixels",
  group: "retro",
  params: [{ id: "size", name: "Pixel size", min: 2, max: 64, default: 12, step: 1, unit: "px" }],
  uv: [
    "if (p0.x > 1.0) { let px = vec2f(p0.x) / max(size, vec2f(1.0)); uv = (floor(uv / px) + vec2f(0.5)) * px; }",
    "if (p0.x > 1.0) { vec2 px = vec2(p0.x) / max(size, vec2(1.0)); uv = (floor(uv / px) + 0.5) * px; }",
  ],
};
