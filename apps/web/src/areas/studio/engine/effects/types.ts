/*
 * A picture effect (plan `studio-video`, Phase 6): one file with its settings and its shader code,
 * listed once in `index.ts`. Both compositors (WebGPU and WebGL2) build one shader per mix of
 * effects, so an effect is a few lines of WGSL and the same in GLSL, in up to three stages:
 *
 * - `uv`: moves where the picture is read from. Reads and writes `uv`.
 * - `sample`: reads the picture itself (blurs, color split). Calls `prev(uv)` for the picture as the
 *   effects before it leave it, and sets `c`.
 * - `color`: changes the color `c` (straight alpha, 0..1).
 *
 * In scope in every stage: `uv` (texture coordinates), `base` (0..1 across the layer), `c`,
 * `p0`, `p1`, `p2` (the settings, four to a vector, in order), `time` (seconds since the clip
 * started), `size` (source pixels), `aspect` (width / height), and the helpers `hash21(v)`,
 * `luma(rgb)`, `rgb2hsv(rgb)`, `hsv2rgb(hsv)` and `lut3(rgb)` (the clip's color table).
 */

export interface EffectParam {
  id: string;
  name: string;
  min: number;
  max: number;
  default: number;
  step?: number;
  /** Shown after the value (`%`, `px`, `°`). */
  unit?: string;
  /** Shown as a percent of the range (0..1 values). */
  percent?: boolean;
}

export type EffectGroup = "game" | "blur" | "retro" | "color" | "key";

/** WGSL then GLSL for one stage. */
export type Stage = readonly [wgsl: string, glsl: string];

export interface EffectDef {
  id: string;
  name: string;
  /** A few words for the shelf. */
  blurb: string;
  group: EffectGroup;
  /** Up to 12 settings. */
  params: EffectParam[];
  uv?: Stage;
  sample?: Stage;
  color?: Stage;
  /** Needs a color table file (`.cube`) to do anything. */
  lut?: boolean;
}

export const MAX_PARAMS = 12;
/** Effects drawn per layer (more are left off). */
export const MAX_EFFECTS = 6;
