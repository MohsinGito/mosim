import type { EffectDef } from "./types";

/** Picks one color range (the sky, a team color) and changes only it. */
export const hsl: EffectDef = {
  id: "hsl",
  name: "Change one color",
  blurb: "Shift, boost or mute one color",
  group: "color",
  params: [
    { id: "hue", name: "Color", min: 0, max: 360, default: 210, step: 1, unit: "°" },
    { id: "range", name: "Range", min: 5, max: 180, default: 40, step: 1, unit: "°" },
    { id: "shift", name: "Shift to", min: -180, max: 180, default: 0, step: 1, unit: "°" },
    { id: "saturation", name: "Strength", min: -1, max: 1, default: 0, step: 0.01 },
    { id: "lightness", name: "Brightness", min: -1, max: 1, default: 0, step: 0.01 },
  ],
  color: [
    "var hsv = rgb2hsv(c.rgb); var dh = abs(hsv.x - p0.x / 360.0); dh = min(dh, 1.0 - dh); let w = (1.0 - smoothstep(p0.y / 720.0, p0.y / 360.0, dh)) * smoothstep(0.05, 0.2, hsv.y); hsv.x = fract(hsv.x + w * p0.z / 360.0); hsv.y = clamp(hsv.y * (1.0 + w * p0.w), 0.0, 1.0); hsv.z = clamp(hsv.z * (1.0 + w * p1.x), 0.0, 1.0); c = vec4f(hsv2rgb(hsv), c.a);",
    "vec3 hsv = rgb2hsv(c.rgb); float dh = abs(hsv.x - p0.x / 360.0); dh = min(dh, 1.0 - dh); float w = (1.0 - smoothstep(p0.y / 720.0, p0.y / 360.0, dh)) * smoothstep(0.05, 0.2, hsv.y); hsv.x = fract(hsv.x + w * p0.z / 360.0); hsv.y = clamp(hsv.y * (1.0 + w * p0.w), 0.0, 1.0); hsv.z = clamp(hsv.z * (1.0 + w * p1.x), 0.0, 1.0); c.rgb = hsv2rgb(hsv);",
  ],
};
