import type { EffectDef } from "./types";
import { MAX_EFFECTS, MAX_PARAMS } from "./types";

/*
 * Builds the fragment code for a mix of effects (one shader per mix, cached by the compositors):
 * the `uv` stages in order, the reads (each `sample` stage reads through the ones before it),
 * then the `color` stages, then the clip's look and opacity (`shade`).
 */

/** vec4s of settings per effect. */
export const FX_VECS = MAX_PARAMS / 4;
/** vec4s in a layer's uniforms: 8 fixed (see `layout.ts`) and the effects' settings. */
export const LAYER_VECS = 8 + MAX_EFFECTS * FX_VECS;

/** The mix's cache key. */
export const fxKey = (list: readonly EffectDef[]) => list.map((e) => e.id).join(",");

const PRELUDE_WGSL = /* wgsl */ `
fn hash21(p: vec2f) -> f32 { var q = fract(p * vec2f(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
fn luma(c: vec3f) -> f32 { return dot(c, vec3f(0.2126, 0.7152, 0.0722)); }
fn rgb2hsv(c: vec3f) -> vec3f {
  let K = vec4f(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  let p = mix(vec4f(c.bg, K.wz), vec4f(c.gb, K.xy), step(c.b, c.g));
  let q = mix(vec4f(p.xyw, c.r), vec4f(c.r, p.yzx), step(p.x, c.r));
  let d = q.x - min(q.w, q.y);
  return vec3f(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
fn hsv2rgb(c: vec3f) -> vec3f {
  let K = vec4f(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3f(0.0), vec3f(1.0)), c.y);
}
fn cr(a: f32, b: f32, c: f32, d: f32, t: f32) -> f32 {
  return 0.5 * (2.0 * b + (c - a) * t + (2.0 * a - 5.0 * b + 4.0 * c - d) * t * t + (3.0 * b - a - 3.0 * c + d) * t * t * t);
}
fn curve3(x: f32, a: f32, b: f32, c: f32) -> f32 {
  var ys = array<f32, 7>(-a, 0.0, a, b, c, 1.0, 2.0 - c);
  let xs = clamp(x, 0.0, 1.0) * 4.0;
  let i = i32(min(floor(xs), 3.0));
  return clamp(cr(ys[i], ys[i + 1], ys[i + 2], ys[i + 3], xs - f32(i)), 0.0, 1.0);
}
fn lut3(c: vec3f) -> vec3f {
  let n = f32(textureDimensions(lutTex).x);
  let w = clamp(c, vec3f(0.0), vec3f(1.0)) * ((n - 1.0) / n) + vec3f(0.5 / n);
  return textureSampleLevel(lutTex, s, w, 0.0).rgb;
}
`;

const PRELUDE_GLSL = /* glsl */ `
float hash21(vec2 p) { vec2 q = fract(p * vec2(123.34, 456.21)); q += dot(q, q + 45.32); return fract(q.x * q.y); }
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1e-10)), d / (q.x + 1e-10), q.x);
}
vec3 hsv2rgb(vec3 c) {
  vec4 K = vec4(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  vec3 p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, 0.0, 1.0), c.y);
}
float cr(float a, float b, float c, float d, float t) {
  return 0.5 * (2.0 * b + (c - a) * t + (2.0 * a - 5.0 * b + 4.0 * c - d) * t * t + (3.0 * b - a - 3.0 * c + d) * t * t * t);
}
float curve3(float x, float a, float b, float c) {
  float ys[7] = float[7](-a, 0.0, a, b, c, 1.0, 2.0 - c);
  float xs = clamp(x, 0.0, 1.0) * 4.0;
  int i = int(min(floor(xs), 3.0));
  return clamp(cr(ys[i], ys[i + 1], ys[i + 2], ys[i + 3], xs - float(i)), 0.0, 1.0);
}
vec3 lut3(vec3 c) {
  float n = float(textureSize(u_lut, 0).x);
  vec3 w = clamp(c, 0.0, 1.0) * ((n - 1.0) / n) + 0.5 / n;
  return texture(u_lut, w).rgb;
}
`;

const prevRef = /\bprev\(/g;

/** WGSL: the layer's settings in scope for effect `k`. */
const wgslParams = (k: number) =>
  `let p0 = u.e[${k * FX_VECS}]; let p1 = u.e[${k * FX_VECS + 1}]; let p2 = u.e[${k * FX_VECS + 2}];`;
const glslParams = (k: number) =>
  `vec4 p0 = u_e[${k * FX_VECS}]; vec4 p1 = u_e[${k * FX_VECS + 1}]; vec4 p2 = u_e[${k * FX_VECS + 2}];`;

/**
 * WGSL helpers and `fn fx(uv0, base) -> vec4f` (the effected straight color) for a mix. Expects
 * `u` (the `Layer` uniforms), `s` (the sampler), `lutTex` and `tap0(uv)` (reads the picture).
 */
export function wgslEffects(list: readonly EffectDef[]): string {
  const fx = list.slice(0, MAX_EFFECTS);
  const scope =
    "let size = u.size.xy; let aspect = u.size.x / max(u.size.y, 1.0); let time = u.misc.x; let uvr = u.uvr; let base = gBase;";
  let taps = "";
  let n = 0;
  fx.forEach((e, k) => {
    if (!e.sample) return;
    taps += `fn tap${n + 1}(uv0: vec2f) -> vec4f {
  ${scope} ${wgslParams(k)}
  var uv = uv0; var c = vec4f(0.0);
  { ${e.sample[0].replace(prevRef, `tap${n}(`)} }
  return c;
}
`;
    n++;
  });
  let body = "";
  fx.forEach((e, k) => {
    if (e.uv) body += `  { ${wgslParams(k)} ${e.uv[0]} }\n`;
  });
  body += `  var c = tap${n}(uv);\n`;
  fx.forEach((e, k) => {
    if (e.color) body += `  { ${wgslParams(k)} ${e.color[0]} }\n`;
  });
  return `${PRELUDE_WGSL}
var<private> gBase: vec2f;
${taps}
fn fx(uv0: vec2f, base0: vec2f) -> vec4f {
  gBase = base0;
  ${scope}
  var uv = uv0;
${body}  return c;
}
`;
}

/** GLSL: the same as {@link wgslEffects}; expects `u_*` uniforms, `u_lut` and `tap0(uv)`. */
export function glslEffects(list: readonly EffectDef[]): string {
  const fx = list.slice(0, MAX_EFFECTS);
  const scope =
    "vec2 size = u_size.xy; float aspect = u_size.x / max(u_size.y, 1.0); float time = u_misc.x; vec4 uvr = u_uvr; vec2 base = g_base;";
  let taps = "";
  let n = 0;
  fx.forEach((e, k) => {
    if (!e.sample) return;
    taps += `vec4 tap${n + 1}(vec2 uv0) {
  ${scope} ${glslParams(k)}
  vec2 uv = uv0; vec4 c = vec4(0.0);
  { ${e.sample[1].replace(prevRef, `tap${n}(`)} }
  return c;
}
`;
    n++;
  });
  let body = "";
  fx.forEach((e, k) => {
    if (e.uv) body += `  { ${glslParams(k)} ${e.uv[1]} }\n`;
  });
  body += `  vec4 c = tap${n}(uv);\n`;
  fx.forEach((e, k) => {
    if (e.color) body += `  { ${glslParams(k)} ${e.color[1]} }\n`;
  });
  return `${PRELUDE_GLSL}
vec2 g_base;
${taps}
vec4 fx(vec2 uv0, vec2 base0) {
  g_base = base0;
  ${scope}
  vec2 uv = uv0;
${body}  return c;
}
`;
}

/**
 * Effects that read the picture (`sample` stages) cost their reads times each other's when they
 * share a shader, so with two or more each gets its own pass into a texture first; the final
 * shader then keeps only their `uv` and `color` stages.
 */
export const needsPasses = (list: readonly EffectDef[]) =>
  list.slice(0, MAX_EFFECTS).filter((e) => e.sample).length >= 2;

const stripped = new Map<string, EffectDef>();
/** The final shader's list when the reads ran as passes (same order, so settings line up). */
export function withoutSamples(list: readonly EffectDef[]): EffectDef[] {
  return list.map((e) => {
    if (!e.sample) return e;
    const hit = stripped.get(e.id);
    if (hit) return hit;
    const { sample: _, ...rest } = e;
    const made: EffectDef = { ...rest, id: `${e.id}~` };
    stripped.set(e.id, made);
    return made;
  });
}

/** WGSL `fn fx(uv0, base0)` for one effect's read alone (effect `k` of the layer). */
export function wgslPass(e: EffectDef, k: number): string {
  const scope =
    "let size = u.size.xy; let aspect = u.size.x / max(u.size.y, 1.0); let time = u.misc.x; let uvr = u.uvr; let base = gBase;";
  return `${PRELUDE_WGSL}
var<private> gBase: vec2f;
fn fx(uv0: vec2f, base0: vec2f) -> vec4f {
  gBase = base0;
  ${scope} ${wgslParams(k)}
  var uv = uv0; var c = vec4f(0.0);
  { ${(e.sample?.[0] ?? "c = tap0(uv);").replace(prevRef, "tap0(")} }
  return c;
}
`;
}

/** GLSL `vec4 fx(uv0, base0)` for one effect's read alone. */
export function glslPass(e: EffectDef, k: number): string {
  const scope =
    "vec2 size = u_size.xy; float aspect = u_size.x / max(u_size.y, 1.0); float time = u_misc.x; vec4 uvr = u_uvr; vec2 base = g_base;";
  return `${PRELUDE_GLSL}
vec2 g_base;
vec4 fx(vec2 uv0, vec2 base0) {
  g_base = base0;
  ${scope} ${glslParams(k)}
  vec2 uv = uv0; vec4 c = vec4(0.0);
  { ${(e.sample?.[1] ?? "c = tap0(uv);").replace(prevRef, "tap0(")} }
  return c;
}
`;
}
