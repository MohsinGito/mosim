import type { EffectDef } from "./types";

/** Makes one color see-through (a green or blue screen). */
export const chromaKey: EffectDef = {
  id: "chroma-key",
  name: "Chroma key",
  blurb: "Green screen: one color goes see-through",
  group: "key",
  params: [
    { id: "hue", name: "Color", min: 0, max: 360, default: 120, step: 1, unit: "°" },
    { id: "tolerance", name: "Range", min: 0, max: 1, default: 0.25, percent: true },
    { id: "softness", name: "Soft edge", min: 0, max: 0.5, default: 0.08, step: 0.01 },
    { id: "spill", name: "Remove spill", min: 0, max: 1, default: 0.5, percent: true },
  ],
  color: [
    "let hsv = rgb2hsv(c.rgb); var dh = abs(hsv.x - p0.x / 360.0); dh = min(dh, 1.0 - dh); let dist = mix(1.0, dh * 2.0, smoothstep(0.1, 0.3, hsv.y) * smoothstep(0.1, 0.25, hsv.z)); let k = smoothstep(p0.y, p0.y + max(p0.z, 0.001), dist); let sp = (1.0 - smoothstep(0.0, p0.y + p0.z + 0.2, dist)) * p0.w; c = vec4f(mix(c.rgb, vec3f(luma(c.rgb)), sp), c.a * k);",
    "vec3 hsv = rgb2hsv(c.rgb); float dh = abs(hsv.x - p0.x / 360.0); dh = min(dh, 1.0 - dh); float dist = mix(1.0, dh * 2.0, smoothstep(0.1, 0.3, hsv.y) * smoothstep(0.1, 0.25, hsv.z)); float k = smoothstep(p0.y, p0.y + max(p0.z, 0.001), dist); float sp = (1.0 - smoothstep(0.0, p0.y + p0.z + 0.2, dist)) * p0.w; c = vec4(mix(c.rgb, vec3(luma(c.rgb)), sp), c.a * k);",
  ],
};
