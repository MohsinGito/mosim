import type { EffectDef } from "./types";

const points = (id: string, name: string) =>
  [0.25, 0.5, 0.75].map((x, i) => ({
    id: `${id}${i + 1}`,
    name: `${name} ${["dark", "middle", "light"][i]}`,
    min: 0,
    max: 1,
    default: x,
    step: 0.01,
  }));

/**
 * Curves: for all colors and for red, green and blue, where the dark, middle and light quarter
 * points go (a smooth curve through 0, those three and 1).
 */
export const curves: EffectDef = {
  id: "curves",
  name: "Curves",
  blurb: "Bend dark, middle and light",
  group: "color",
  params: [
    ...points("all", "All"),
    ...points("red", "Red"),
    ...points("green", "Green"),
    ...points("blue", "Blue"),
  ],
  color: [
    "var x = vec3f(curve3(c.r, p0.x, p0.y, p0.z), curve3(c.g, p0.x, p0.y, p0.z), curve3(c.b, p0.x, p0.y, p0.z)); x = vec3f(curve3(x.r, p0.w, p1.x, p1.y), curve3(x.g, p1.z, p1.w, p2.x), curve3(x.b, p2.y, p2.z, p2.w)); c = vec4f(x, c.a);",
    "vec3 x = vec3(curve3(c.r, p0.x, p0.y, p0.z), curve3(c.g, p0.x, p0.y, p0.z), curve3(c.b, p0.x, p0.y, p0.z)); x = vec3(curve3(x.r, p0.w, p1.x, p1.y), curve3(x.g, p1.z, p1.w, p2.x), curve3(x.b, p2.y, p2.z, p2.w)); c.rgb = x;",
  ],
};
