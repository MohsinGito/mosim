import type { EffectDef } from "./types";

/** A white flash that fades: at the clip's start, or again every few seconds. */
export const hitFlash: EffectDef = {
  id: "hit-flash",
  name: "Hit flash",
  blurb: "A white flash on impact",
  group: "game",
  params: [
    { id: "amount", name: "Amount", min: 0, max: 1, default: 0.8, percent: true },
    { id: "length", name: "Fade time", min: 0.05, max: 2, default: 0.25, step: 0.05, unit: "s" },
    { id: "every", name: "Repeat every", min: 0, max: 8, default: 0, step: 0.1, unit: "s" },
  ],
  color: [
    "let ph = select(time, time - floor(time / max(p0.z, 0.01)) * p0.z, p0.z > 0.0); let k = p0.x * exp(-ph / max(p0.y, 0.01) * 4.0); c = vec4f(mix(c.rgb, vec3f(1.0), k), c.a);",
    "float ph = p0.z > 0.0 ? mod(time, p0.z) : time; float k = p0.x * exp(-ph / max(p0.y, 0.01) * 4.0); c.rgb = mix(c.rgb, vec3(1.0), k);",
  ],
};
