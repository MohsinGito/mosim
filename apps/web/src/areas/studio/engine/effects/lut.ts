import type { EffectDef } from "./types";

/** A color table (`.cube` file) from a grading app or a film look pack. */
export const lut: EffectDef = {
  id: "lut",
  name: "Color table (LUT)",
  blurb: "A .cube look from a grading app",
  group: "color",
  lut: true,
  params: [{ id: "strength", name: "Strength", min: 0, max: 1, default: 1, percent: true }],
  color: [
    "c = vec4f(mix(c.rgb, lut3(c.rgb), p0.x), c.a);",
    "c.rgb = mix(c.rgb, lut3(c.rgb), p0.x);",
  ],
};
