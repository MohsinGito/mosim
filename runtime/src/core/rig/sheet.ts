/**
 * Headless pictures of a character (doc 19, Agent): whitespace-stripped regions, and
 * contact sheets the agent looks at after every change (poses with onion skin and arcs, a frame
 * range, or the whole move). Software-rendered, so they run under node with no GPU.
 */

import { applyClip } from "./apply";
import type { Region } from "./atlas";
import type { BuiltBody } from "./body";
import { type DrawCommand, drawBounds, drawList, type ResolveRegion } from "./draw";
import { opaqueBox, type Pt } from "./geom";
import type { BakedMove } from "./move";
import { Rig } from "./pose";
import { type Bitmap, blank, line, paste, rasterize } from "./raster";
import { ruleLooks } from "./rules";
import type { Poser, PoseState } from "./solve";
import { drawXray, type XrayLine, xrayList } from "./xray";

// ── regions ───────────────────────────────────────────────────────────────

/** Whitespace-stripped region for an image drawn whole (its own page). */
export function imageBoxRegion(name: string, img: Bitmap): Region {
  const [x, y, w, h] = opaqueBox(img) ?? [0, 0, img.width, img.height];
  return {
    name,
    page: name,
    x,
    y,
    w: Math.max(1, w),
    h: Math.max(1, h),
    rotate: 0,
    offX: x,
    offY: img.height - y - h,
    origW: img.width,
    origH: img.height,
    pageW: img.width,
    pageH: img.height,
  };
}

// ── contact sheets ────────────────────────────────────────────────────────

export interface Picture {
  list: DrawCommand[];
  /** Handle positions (arcs and dots), rig space. */
  handles: Map<string, Pt>;
  /** X-ray lines (joints, hulls, paths, hit shapes, points, masks), drawn with `xray`. */
  xray?: XrayLine[];
}

export interface SheetCell {
  /** Main picture. */
  main: Picture;
  /** Faded picture behind it (onion skin). */
  ghost?: Picture;
  /** Trails drawn over the cell (handle → points, rig space). */
  arcs?: Map<string, Pt[]>;
}

export interface SheetOptions {
  pages: Map<string, Bitmap>;
  /** Largest cell side, pixels. */
  cell?: number;
  columns?: number;
  silhouette?: boolean;
  /** Draw the x-ray over each main picture. */
  xray?: boolean;
}

const BG: [number, number, number, number] = [0.13, 0.14, 0.16, 1];
const ARC_COLORS: Record<string, [number, number, number, number]> = {
  "hand.r": [1, 0.55, 0.2, 0.9],
  "hand.l": [0.3, 0.7, 1, 0.9],
  "foot.r": [1, 0.85, 0.3, 0.8],
  "foot.l": [0.5, 0.9, 0.5, 0.8],
  "weapon.r": [1, 0.35, 0.6, 0.9],
};

/** Pictures in a grid, every cell framed the same (the bounds of all of them), ground drawn. */
export function contactSheet(cells: SheetCell[], options: SheetOptions): Bitmap {
  const side = options.cell ?? 256;
  const columns = Math.max(1, Math.min(options.columns ?? 6, cells.length));
  const rows = Math.max(1, Math.ceil(cells.length / columns));
  let x0 = Number.POSITIVE_INFINITY;
  let y0 = Number.POSITIVE_INFINITY;
  let x1 = Number.NEGATIVE_INFINITY;
  let y1 = Number.NEGATIVE_INFINITY;
  const grow = (b: { x: number; y: number; width: number; height: number } | null) => {
    if (!b) return;
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.width);
    y1 = Math.max(y1, b.y + b.height);
  };
  for (const c of cells) {
    grow(drawBounds(c.main.list));
    if (c.ghost) grow(drawBounds(c.ghost.list));
    for (const p of c.main.handles.values()) grow({ x: p[0], y: p[1], width: 0, height: 0 });
  }
  if (!Number.isFinite(x0)) {
    x0 = -50;
    y0 = 0;
    x1 = 50;
    y1 = 100;
  }
  y0 = Math.min(y0, 0);
  const w = x1 - x0;
  const h = y1 - y0;
  const zoom = (side * 0.9) / Math.max(w, h, 1);
  const cw = Math.max(32, Math.ceil(w * zoom + side * 0.1));
  const ch = Math.max(32, Math.ceil(h * zoom + side * 0.1));
  const view = { x: x0 + w / 2, y: y0 + h / 2, zoom };
  const sheet = blank(
    columns * cw + (columns + 1) * 4,
    rows * ch + (rows + 1) * 4,
    [0.08, 0.08, 0.09, 1],
  );
  const toCell = (p: Pt): Pt => [(p[0] - view.x) * zoom + cw / 2, ch / 2 - (p[1] - view.y) * zoom];
  cells.forEach((c, i) => {
    const target = blank(cw, ch, BG);
    // Ground.
    const [, gy] = toCell([0, 0]);
    line(target, 0, gy, cw, gy, [1, 1, 1, 0.18], 1);
    const flat = options.silhouette ? ([0.02, 0.02, 0.02, 1] as const) : null;
    if (c.ghost) {
      rasterize(target, c.ghost.list, view, {
        pages: options.pages,
        alpha: 0.28,
        silhouette: [0.55, 0.75, 1, 1],
      });
    }
    rasterize(target, c.main.list, view, {
      pages: options.pages,
      silhouette: flat ? [...flat] : null,
    });
    if (options.xray && c.main.xray) drawXray(target, c.main.xray, view);
    for (const [name, pts] of c.arcs ?? []) {
      const color = ARC_COLORS[name] ?? [0.8, 0.8, 0.8, 0.6];
      for (let k = 1; k < pts.length; k++) {
        const a = toCell(pts[k - 1] ?? [0, 0]);
        const b = toCell(pts[k] ?? [0, 0]);
        line(target, a[0], a[1], b[0], b[1], color, 1.5);
      }
    }
    for (const [name, p] of c.main.handles) {
      const color = ARC_COLORS[name];
      if (!color) continue;
      const [px, py] = toCell(p);
      line(target, px - 2, py, px + 2, py, [color[0], color[1], color[2], 1], 4);
    }
    const col = i % columns;
    const row = Math.floor(i / columns);
    paste(sheet, target, 4 + col * (cw + 4), 4 + row * (ch + 4));
  });
  return sheet;
}

/** A picture of a solved pose (dangles at rest). */
export function posePicture(poser: Poser, state: PoseState, resolve: ResolveRegion): Picture {
  poser.rig.pose();
  poser.apply(state);
  for (const [piece, look] of state.looks) poser.rig.looks[piece] = look;
  poser.rig.update(0, "off");
  // Looks by rule where the pose keeps the piece's own look (doc 20, C3).
  for (const [piece, look] of ruleLooks(poser.built, poser.rig, (h) => state.pins.has(h))) {
    const own = poser.rig.data.pieces[piece]?.look ?? null;
    if ((state.looks.get(piece) ?? own) === own) poser.rig.looks[piece] = look;
  }
  return pictureOf(poser.rig, poser, resolve);
}

function pictureOf(rig: Rig, poser: Poser, resolve: ResolveRegion): Picture {
  const handles = new Map<string, Pt>();
  for (const h of poser.handles)
    handles.set(h.name, h.tip ? rig.tip(h.joint) : rig.origin(h.joint));
  return { list: drawList(rig, resolve), handles, xray: xrayList(rig) };
}

/**
 * Pictures of a baked move at the given frames, with dangles simulated from frame 0 so hair and
 * cloth lag as they will in game.
 */
export function framePictures(
  built: BuiltBody,
  poser: Poser,
  baked: BakedMove,
  frames: number[],
  resolve: ResolveRegion,
): Map<number, Picture> {
  const rig = new Rig(built.rig);
  const want = new Set(frames);
  const out = new Map<number, Picture>();
  const last = Math.max(0, ...frames);
  const dt = 1 / baked.fps;
  rig.dangleWeight = baked.dangleWeight;
  for (let f = 0; f <= last; f++) {
    rig.pose();
    applyClip(rig, baked.clip, Math.min(f, baked.frames) / baked.fps, { pieces: true });
    rig.update(f === 0 ? 0 : dt, f === 0 ? "off" : "step");
    if (want.has(f)) {
      const handles = new Map<string, Pt>();
      for (const h of poser.handles)
        handles.set(h.name, h.tip ? rig.tip(h.joint) : rig.origin(h.joint));
      out.set(f, { list: drawList(rig, resolve), handles, xray: xrayList(rig) });
    }
  }
  return out;
}
