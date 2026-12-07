import type { EffectDef } from "./types";

/** Anime-style lines rushing in from the edges. */
export const speedLines: EffectDef = {
  id: "speed-lines",
  name: "Speed lines",
  blurb: "Lines rushing in from the edges",
  group: "game",
  params: [
    { id: "amount", name: "Amount", min: 0, max: 1, default: 0.6, percent: true },
    { id: "count", name: "Lines", min: 16, max: 160, default: 72, step: 1 },
    { id: "speed", name: "Flicker", min: 0, max: 4, default: 1.5, step: 0.1, unit: "×" },
  ],
  color: [
    "let d = (base - vec2f(0.5)) * vec2f(aspect, 1.0); let ang = atan2(d.y, d.x); let id = floor((ang / 6.2832 + 0.5) * floor(p0.y)); let rnd = hash21(vec2f(id, floor(time * p0.z * 12.0))); let line = step(0.62, rnd) * smoothstep(0.3 + rnd * 0.2, 0.9, length(d) / max(aspect, 1.0) * 2.0); c = vec4f(mix(c.rgb, vec3f(1.0), line * p0.x * 0.85), c.a);",
    "vec2 d = (base - 0.5) * vec2(aspect, 1.0); float ang = atan(d.y, d.x); float id = floor((ang / 6.2832 + 0.5) * floor(p0.y)); float rnd = hash21(vec2(id, floor(time * p0.z * 12.0))); float line = step(0.62, rnd) * smoothstep(0.3 + rnd * 0.2, 0.9, length(d) / max(aspect, 1.0) * 2.0); c.rgb = mix(c.rgb, vec3(1.0), line * p0.x * 0.85);",
  ],
};
