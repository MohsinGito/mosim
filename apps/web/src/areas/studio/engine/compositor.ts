import type { LayerLook } from "./layout";
import type { ScopeKind } from "./scopes";

/*
 * The compositor draws one frame of the edit from its layers, bottom first. WebGPU when the
 * machine has it (video frames go in as external textures, no copies), WebGL2 otherwise. Both
 * run in the engine worker on an `OffscreenCanvas`.
 */

export type Picture = VideoFrame | ImageBitmap | OffscreenCanvas;

export interface DrawLayer {
  /** `null` = a solid color (`tint`). */
  picture: Picture | null;
  /** Source size in pixels. */
  w: number;
  h: number;
  /** Scale to fit the frame (pictures, videos); text keeps its pixel size. */
  fit: boolean;
  look: LayerLook;
  tint: readonly [number, number, number, number];
  /** Smooth slow motion: the next frame, drawn over this one at `weight` (0..1). */
  blendWith?: { picture: Picture; weight: number } | undefined;
  /** The color table a `lut` effect reads. */
  lut?: Lut | undefined;
  /**
   * A layer that draws the frame itself rather than a picture:
   * - `open` starts a group (a compound clip): the layers after it draw on their own, see-through
   *   frame until its `close`;
   * - `close` draws that frame as one picture with this layer's frame, look and effects;
   * - `below` (an adjustment layer) draws what's under it again, through its look and effects.
   */
  kind?: "open" | "close" | "below";
  /** How it mixes with what's under it (default `normal`). */
  blend?: BlendMode | undefined;
  /**
   * What shows of the layer: the mask's alpha, read across the layer's picture (the frame, for
   * a group or an adjustment layer).
   */
  mask?: ImageBitmap | OffscreenCanvas | undefined;
}

export type BlendMode = "normal" | "multiply" | "screen" | "add";

/** Options for a compositor. */
export interface CompositorOptions {
  /** Keep see-through pixels see-through (pictures) instead of drawing over black (video). */
  transparent?: boolean;
  /** Read pictures with hard pixels (pixel art) instead of smoothly. */
  nearest?: boolean;
}

/** Whether a frame needs groups or adjustment layers (the compositors' slower path). */
export const layered = (layers: readonly DrawLayer[]) => layers.some((l) => l.kind);

/**
 * The layer for a compound's open or close mark or an adjustment clip (whole-frame, see
 * `DrawLayer.kind`), or `undefined` for any other clip.
 */
export function frameLayer(
  a: { clip: { source: { kind: string } }; mark?: "open" | "close" },
  width: number,
  height: number,
  look: LayerLook,
  lut: Lut | undefined,
): DrawLayer | undefined {
  const kind = a.mark ?? (a.clip.source.kind === "adjust" ? "below" : undefined);
  if (!kind) return undefined;
  return { picture: null, w: width, h: height, fit: true, look, tint: [1, 1, 1, 1], lut, kind };
}

/** A 3D color table: `size`³ RGBA bytes, red fastest (as `.cube` files list them). */
export interface Lut {
  key: string;
  size: number;
  data: Uint8Array;
}

export interface Compositor {
  readonly backend: "webgpu" | "webgl2";
  /** The edit's size; `scale` < 1 draws fewer pixels (a lighter preview), same picture. */
  resize(w: number, h: number, scale?: number): void;
  draw(layers: readonly DrawLayer[]): void;
  /**
   * Shows color scopes of each drawn frame in `canvas` (`null` stops). Answers whether this
   * compositor can (WebGPU only).
   */
  scopes?(canvas: OffscreenCanvas | null, kind: ScopeKind): boolean;
  /** Frees what a picture holds on the GPU (a text or picture that's gone). */
  forget(picture: Picture): void;
  /** Reads a picture that was drawn on (a canvas being painted) again on its next draw. */
  refresh(picture: Picture): void;
  destroy(): void;
}

/** WebGPU if it works here, else WebGL2; `null` when neither does. */
export async function createCompositor(
  canvas: OffscreenCanvas,
  prefer: "auto" | "webgl2" = "auto",
  onError?: (message: string) => void,
  options: CompositorOptions = {},
): Promise<Compositor | null> {
  if (prefer === "auto") {
    try {
      const { createGpuCompositor } = await import("./gpu");
      const gpu = await createGpuCompositor(canvas, onError, options);
      if (gpu) return gpu;
    } catch {
      // Fall through to WebGL2.
    }
  }
  const { createGlCompositor } = await import("./gl");
  return createGlCompositor(canvas, onError, options);
}

/** Groups balanced: a close with no open is dropped, and an open left is closed. */
function balanced(layers: readonly DrawLayer[]): readonly DrawLayer[] {
  if (!layered(layers)) return layers;
  let depth = 0;
  const out: DrawLayer[] = [];
  const opens: DrawLayer[] = [];
  for (const l of layers) {
    if (l.kind === "close" && depth === 0) continue;
    if (l.kind === "open") {
      depth++;
      opens.push(l);
    }
    if (l.kind === "close") {
      depth--;
      opens.pop();
    }
    out.push(l);
  }
  for (const o of opens.reverse()) out.push({ ...o, kind: "close" });
  return out;
}

/**
 * Layers ready to draw: groups balanced, and a layer with a blend frame becomes two (the frame,
 * then the next one over it, partly see-through).
 */
export function expandBlends(all: readonly DrawLayer[]): DrawLayer[] {
  const layers = balanced(all);
  if (!layers.some((l) => l.blendWith)) return layers as DrawLayer[];
  return layers.flatMap((l) => {
    const b = l.blendWith;
    if (!b || b.weight <= 0.01) return [l];
    return [
      l,
      {
        ...l,
        picture: b.picture,
        blendWith: undefined,
        look: { ...l.look, fade: l.look.fade * b.weight },
      },
    ];
  });
}
