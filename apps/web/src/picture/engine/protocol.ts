import type { PicDoc } from "@/generated/PicDoc";
import type { Urls } from "../doc";

/*
 * Messages between the picture editor and its worker. The worker owns every pixel: it loads the
 * layers, draws the canvas on the GPU, paints, selects and renders exports; the editor sends
 * the document and the user's input, and gets back changed tiles to keep.
 */

export type Mode = "replace" | "add" | "subtract" | "intersect";

/** What a stroke does to its target. */
export type StrokeKind = "paint" | "erase" | "restore" | "clone";

export interface BrushSettings {
  /** Diameter in canvas pixels. */
  size: number;
  /** 0..1: soft edge to hard edge. */
  hardness: number;
  /** 0..1. */
  opacity: number;
  /** 0..1: how much each dab lays down. */
  flow: number;
  /** Dab spacing as a share of the size. */
  spacing: number;
  /** Pen pressure changes the size. */
  pressure: boolean;
  /** `#rrggbb`. */
  color: string;
}

export interface StrokePoint {
  /** Canvas pixels. */
  x: number;
  y: number;
  /** 0..1. */
  p: number;
  /** When the input happened (`performance.timeOrigin + event.timeStamp`). */
  t: number;
}

export type SelectShape =
  | { kind: "rect"; x: number; y: number; w: number; h: number }
  | { kind: "ellipse"; x: number; y: number; w: number; h: number }
  | { kind: "path"; points: [number, number][] };

export type SelectOp =
  | { op: "shape"; shape: SelectShape; mode: Mode; feather: number }
  | {
      op: "wand";
      x: number;
      y: number;
      tolerance: number;
      contiguous: boolean;
      mode: Mode;
    }
  | { op: "all" }
  | { op: "none" }
  | { op: "invert" }
  | { op: "grow"; by: number }
  | { op: "feather"; by: number };

/** Changed tiles of a layer's pixels (or mask): PNG bytes and hash, or `null` = default. */
export type TileSet = Record<string, { hash: string; png: ArrayBuffer } | null>;

/** Changed tiles of one layer's pixels or mask. */
export interface TileChange {
  layer: string;
  mask: boolean;
  tiles: TileSet;
}

/** One layer a stroke changes, and how (a stroke can change several layers at once). */
export interface StrokeTarget {
  layer: string;
  /** Paints the layer's mask instead of its pixels. */
  mask: boolean;
  kind: StrokeKind;
}

export interface Stats {
  backend: string;
  /** From start until the first picture with every layer loaded was drawn. */
  openMs: number | null;
  /** Input to drawn, over the last strokes. */
  brushMs: { avg: number; p95: number; n: number } | null;
  /** Bytes of pixels the worker holds (layers, masks, selection). */
  bytes: number;
}

export type Request =
  | { t: "export"; scale: number; type: string; quality?: number }
  /** Another size or version of the design, drawn off screen (the view isn't touched). */
  | {
      t: "exportDoc";
      doc: PicDoc;
      scale: number;
      type: string;
      quality?: number;
      /** Drawn under everything (a size that can't be see-through). */
      background?: string;
    }
  | { t: "pick"; x: number; y: number }
  | { t: "hit"; x: number; y: number }
  | { t: "trim" }
  | { t: "fromSelection"; layer: string; cut: boolean }
  | { t: "clearSelected"; layer: string; mask: boolean }
  /** Clears what's outside the selection on every shown layer (pictures through their masks). */
  | { t: "keepSelected" }
  | { t: "selectionToMask"; layer: string }
  /** The selection as a canvas-sized PNG (opaque = selected); none = nothing selected. */
  | { t: "selectionPng" }
  | {
      t: "fill";
      layer: string;
      mask: boolean;
      x: number;
      y: number;
      tolerance: number;
      color: string;
      opacity: number;
    }
  | {
      t: "gradient";
      layer: string;
      mask: boolean;
      from: [number, number];
      to: [number, number];
      colors: [string, string];
      opacity: number;
    };

export type Reply =
  | { t: "export"; blob: Blob }
  | { t: "selectionPng"; blob: Blob | null }
  | { t: "pick"; color: string | null }
  | { t: "hit"; layer: string | null }
  | { t: "trim"; box: { x: number; y: number; w: number; h: number } | null }
  | { t: "tiles"; tiles: TileSet; base?: TileSet }
  | { t: "sets"; sets: TileChange[] }
  | { t: "none" };

export type ToWorker =
  | { t: "init"; canvas: OffscreenCanvas; prefer: "auto" | "webgl2" }
  | { t: "doc"; doc: PicDoc; urls: Urls }
  | { t: "view"; scale: number }
  | {
      t: "stroke";
      phase: "start" | "move" | "end";
      /** Read on start: the layers the stroke changes. */
      targets: StrokeTarget[];
      brush: BrushSettings;
      points: StrokePoint[];
      /** Clone: canvas pixels to read from, relative to where the stroke paints. */
      offset?: [number, number];
    }
  | { t: "select"; op: SelectOp }
  | { t: "request"; id: number; req: Request };

export type FromWorker =
  | { t: "ready"; backend: string }
  | { t: "error"; message: string }
  | { t: "stats"; stats: Stats }
  | { t: "strokeTiles"; sets: TileChange[] }
  | {
      t: "selection";
      box: { x: number; y: number; w: number; h: number } | null;
      ants: ImageBitmap | null;
    }
  | { t: "reply"; id: number; reply: Reply; error?: string };
