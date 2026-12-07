import type { EffectDef } from "./types";

const wheel = (id: string, name: string) => [
  { id: `${id}Hue`, name: `${name} color`, min: 0, max: 360, default: 0, step: 1, unit: "°" },
  { id: `${id}Amount`, name: `${name} tint`, min: 0, max: 1, default: 0, percent: true },
  { id: `${id}Level`, name: `${name} level`, min: -1, max: 1, default: 0, step: 0.01 },
];

/** Color wheels: shadows (lift), middle (gamma) and highlights (gain), each a tint and a level. */
export const wheels: EffectDef = {
  id: "wheels",
  name: "Color wheels",
  blurb: "Tint shadows, middle and highlights",
  group: "color",
  params: [
    ...wheel("lift", "Shadows"),
    ...wheel("gamma", "Middle"),
    ...wheel("gain", "Highlights"),
  ],
  color: [
    "let liftC = (hsv2rgb(vec3f(p0.x / 360.0, 1.0, 1.0)) - vec3f(0.5)) * p0.y * 0.2 + vec3f(p0.z * 0.2); let gamC = (hsv2rgb(vec3f(p0.w / 360.0, 1.0, 1.0)) - vec3f(0.5)) * p1.x * 0.4 + vec3f(p1.y * 0.4); let gainC = (hsv2rgb(vec3f(p1.z / 360.0, 1.0, 1.0)) - vec3f(0.5)) * p1.w * 0.4 + vec3f(p2.x * 0.4); var x = c.rgb * (vec3f(1.0) + gainC); x = x + liftC * (vec3f(1.0) - x); x = pow(max(x, vec3f(0.0)), vec3f(1.0) / max(vec3f(1.0) + gamC, vec3f(0.05))); c = vec4f(x, c.a);",
    "vec3 liftC = (hsv2rgb(vec3(p0.x / 360.0, 1.0, 1.0)) - 0.5) * p0.y * 0.2 + vec3(p0.z * 0.2); vec3 gamC = (hsv2rgb(vec3(p0.w / 360.0, 1.0, 1.0)) - 0.5) * p1.x * 0.4 + vec3(p1.y * 0.4); vec3 gainC = (hsv2rgb(vec3(p1.z / 360.0, 1.0, 1.0)) - 0.5) * p1.w * 0.4 + vec3(p2.x * 0.4); vec3 x = c.rgb * (1.0 + gainC); x = x + liftC * (1.0 - x); x = pow(max(x, vec3(0.0)), 1.0 / max(1.0 + gamC, vec3(0.05))); c.rgb = x;",
  ],
};
