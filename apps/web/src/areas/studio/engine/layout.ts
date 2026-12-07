import type { ClipLook } from "@/generated/ClipLook";
import type { ClipTransform } from "@/generated/ClipTransform";
import { type EffectDef, MAX_EFFECTS } from "./effects";
import { FX_VECS, LAYER_VECS } from "./effects/shader";

/*
 * Where a layer lands in the frame, as the numbers both compositors (WebGPU and WebGL2) feed
 * their shaders. A layer is a unit square (-0.5..0.5) mapped to clip space by a 2×3 matrix;
 * its texture coordinates come from the crop and flips.
 */

/** An effect on a layer with its settings now (keyframes applied), in its order. */
export interface FxUse {
  def: EffectDef;
  values: readonly number[];
}

export interface LayerLook {
  transform: ClipTransform;
  look: ClipLook;
  /** Fade multiplier on top of the opacity. */
  fade: number;
  /** Picture effects, in order (at most `MAX_EFFECTS` are drawn). */
  effects: readonly FxUse[];
  /** Seconds since the clip started (effects that move use it). */
  time: number;
  /** Stretches across and down on top of `transform.scale` (pictures' layers). */
  stretch?: readonly [number, number] | undefined;
}

/** Floats per layer in the uniform block: 8 vec4s, then the effects' settings. */
export const UNIFORM_FLOATS = LAYER_VECS * 4;

/**
 * Fills `out` (at `at`) with the layer's uniforms. `w`/`h` = the source size; `fit` scales it to
 * fit the frame (pictures and videos), otherwise it keeps its pixel size (text). `tint` is the
 * color a texture is multiplied by (white for pictures, the color for color clips).
 */
export function layerUniforms(
  out: Float32Array,
  at: number,
  frameW: number,
  frameH: number,
  w: number,
  h: number,
  fit: boolean,
  l: LayerLook,
  tint: readonly [number, number, number, number] = [1, 1, 1, 1],
  premultiplied = false,
  masked = false,
): void {
  const tr = l.transform;
  const cr = tr.crop;
  const cw = Math.max(1, w * (1 - cr.left - cr.right));
  const ch = Math.max(1, h * (1 - cr.top - cr.bottom));
  const f = fit ? Math.min(frameW / cw, frameH / ch) : 1;
  const dw = cw * f * tr.scale * (l.stretch?.[0] ?? 1);
  const dh = ch * f * tr.scale * (l.stretch?.[1] ?? 1);
  const a = (tr.rotate * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  // Pixel position = center + R · (u·dw, v·dh), y down; then pixels → clip space.
  const cx = frameW / 2 + tr.x;
  const cy = frameH / 2 + tr.y;
  const sx = 2 / frameW;
  const sy = -2 / frameH;
  const m = [cos * dw * sx, -sin * dh * sx, cx * sx - 1, sin * dw * sy, cos * dh * sy, cy * sy + 1];
  // Texture coordinates: u0 + (u+0.5)·du; flips run backwards.
  let u0 = cr.left;
  let du = 1 - cr.left - cr.right;
  let v0 = cr.top;
  let dv = 1 - cr.top - cr.bottom;
  if (tr.flipX) {
    u0 += du;
    du = -du;
  }
  if (tr.flipY) {
    v0 += dv;
    dv = -dv;
  }
  const lk = l.look;
  const vals = [
    m[0],
    m[1],
    m[2],
    0,
    m[3],
    m[4],
    m[5],
    0,
    u0,
    v0,
    du,
    dv,
    lk.brightness,
    lk.contrast,
    lk.saturation,
    lk.warmth,
    Math.max(0, Math.min(1, tr.opacity * l.fade)),
    0,
    0,
    0,
    w,
    h,
    0,
    0,
    tint[0],
    tint[1],
    tint[2],
    tint[3],
    l.time,
    premultiplied ? 1 : 0,
    masked ? 1 : 0,
    0,
  ];
  for (let i = 0; i < 32; i++) out[at + i] = vals[i] as number;
  const fx = l.effects.slice(0, MAX_EFFECTS);
  for (let k = 0; k < MAX_EFFECTS; k++) {
    const v = fx[k]?.values;
    for (let j = 0; j < FX_VECS * 4; j++) out[at + 32 + k * FX_VECS * 4 + j] = v?.[j] ?? 0;
  }
}

/** The effects a layer draws (the shader is built for this list). */
export const layerFx = (l: LayerLook): EffectDef[] =>
  l.effects.slice(0, MAX_EFFECTS).map((f) => f.def);

/** `#rrggbb` → linear-ish 0..1 floats (colors are drawn as written). */
export function hexColor(hex: string): [number, number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return [0, 0, 0, 1];
  const n = Number.parseInt(m[1] as string, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
}

/** The shading every compositor shares, in WGSL (WebGPU) — `SAMPLE(uv)` is filled in. */
export const WGSL_SHADE = /* wgsl */ `
fn shade(c0: vec4f, base: vec2f, u: Layer) -> vec4f {
  var c = c0 * u.tint;
  var rgb = c.rgb;
  rgb = rgb + vec3f(u.look.x * 0.5);
  rgb = (rgb - vec3f(0.5)) * (1.0 + u.look.y) + vec3f(0.5);
  let luma = dot(rgb, vec3f(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3f(luma), rgb, 1.0 + u.look.z);
  rgb = rgb + vec3f(u.look.w * 0.08, 0.0, -u.look.w * 0.08);
  let a = c.a * u.fx.x;
  return vec4f(clamp(rgb, vec3f(0.0), vec3f(1.0)) * a, a);
}
`;

/** The same shading in GLSL ES 3.0 (WebGL2). */
export const GLSL_SHADE = /* glsl */ `
vec4 shade(vec4 c0, vec2 base) {
  vec4 c = c0 * u_tint;
  vec3 rgb = c.rgb;
  rgb += vec3(u_look.x * 0.5);
  rgb = (rgb - 0.5) * (1.0 + u_look.y) + 0.5;
  float luma = dot(rgb, vec3(0.2126, 0.7152, 0.0722));
  rgb = mix(vec3(luma), rgb, 1.0 + u_look.z);
  rgb += vec3(u_look.w * 0.08, 0.0, -u_look.w * 0.08);
  float a = c.a * u_fx.x;
  return vec4(clamp(rgb, 0.0, 1.0) * a, a);
}
`;
