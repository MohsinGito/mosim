/**
 * The Rect panel's anchor math (Unity's RectTransform behaviour): the 4×4 presets, and keeping a
 * node where it is when its anchors or pivot change. Rects are in design pixels, y down.
 */
import type { Json, JsonObject, Rect } from "@mosim/runtime";
import { ANCHOR_PRESETS, anchorOf } from "@mosim/runtime";

export const ROWS = ["top", "center", "bottom", "stretch"] as const;
export const COLS = ["left", "center", "right", "stretch"] as const;

export type Quad = [number, number, number, number];
export type Vec2 = [number, number];

/** The preset name for a row/column of the 4×4 anchor picker. */
export function presetAt(row: (typeof ROWS)[number], col: (typeof COLS)[number]): string {
  if (row === "stretch" && col === "stretch") return "stretch";
  if (row === "stretch") return col === "center" ? "stretch-y-center" : `stretch-y-${col}`;
  if (col === "stretch") return `stretch-x-${row}`;
  if (row === "center" && col === "center") return "center";
  if (row === "center") return col;
  if (col === "center") return row;
  return `${row}-${col}`;
}

/** The preset a quad matches, if any. */
export function presetOf(q: Quad): string | undefined {
  for (const [name, p] of Object.entries(ANCHOR_PRESETS)) {
    if (p.every((v, i) => Math.abs(v - (q[i] as number)) < 1e-6)) return name;
  }
  return undefined;
}

/** How an anchor is stored: the preset's name when it is one, else `[minX, minY, maxX, maxY]`. */
export function anchorJson(q: Quad): Json {
  return presetOf(q) ?? q;
}

/** The pivot a rect uses: its own, or its anchors' middle. */
export function pivotOf(rect: JsonObject): Vec2 {
  const p = rect.pivot;
  if (Array.isArray(p) && p.length === 2 && p.every((v) => typeof v === "number")) return p as Vec2;
  const [a, b, c, d] = anchorOf(rect);
  return [(a + c) / 2, (b + d) / 2];
}

const half = (v: number) => Math.round(v * 2) / 2;

export interface ReanchorOptions {
  /** Shift: the pivot moves to the new anchor's point (otherwise it stays). */
  pivot?: boolean;
  /** Alt: the node moves onto the anchor (otherwise it stays where it is on screen). */
  position?: boolean;
}

/**
 * The rect fields for a new anchor (a preset name or a quad). By default the node stays where it
 * is on screen and keeps its pivot, like Unity; `pivot` and `position` are its Shift and Alt.
 * `rect` and `parent` are the node's and its parent's laid-out rects in design pixels.
 */
export function reanchor(
  current: JsonObject,
  anchor: string | Quad,
  rect: Rect | undefined,
  parent: Rect | undefined,
  opts: ReanchorOptions = {},
): JsonObject {
  const q: Quad =
    typeof anchor === "string" ? (ANCHOR_PRESETS[anchor] ?? [0.5, 0.5, 0.5, 0.5]) : anchor;
  const next: JsonObject = { ...current, anchor: anchorJson(q) };
  const [a0x, a0y, a1x, a1y] = q;
  const stretch = [a1x !== a0x, a1y !== a0y];
  const natural: Vec2 = [(a0x + a1x) / 2, (a0y + a1y) / 2];
  const pivot: Vec2 = opts.pivot ? natural : pivotOf(current);
  if (pivot[0] === natural[0] && pivot[1] === natural[1]) delete next.pivot;
  else next.pivot = pivot;

  const sized = !stretch[0] || !stretch[1];
  const stretched = stretch[0] || stretch[1];
  if (opts.position || !rect || !parent) {
    if (sized) {
      next.offset = [0, 0];
      const size = Array.isArray(current.size) ? (current.size as Vec2) : undefined;
      next.size = [half(rect?.w ?? size?.[0] ?? 100), half(rect?.h ?? size?.[1] ?? 100)];
    } else {
      delete next.offset;
    }
    if (stretched) next.inset = [0, 0, 0, 0];
    else delete next.inset;
    return next;
  }
  const off: Vec2 = [0, 0];
  const inset: Quad = [0, 0, 0, 0];
  const lo = [a0x, a0y];
  const hi = [a1x, a1y];
  const pos = [rect.x, rect.y];
  const size = [rect.w, rect.h];
  const pp = [parent.x, parent.y];
  const ps = [parent.w, parent.h];
  for (const i of [0, 1] as const) {
    const from = (pp[i] as number) + (ps[i] as number) * (lo[i] as number);
    const to = (pp[i] as number) + (ps[i] as number) * (hi[i] as number);
    if (stretch[i]) {
      // inset is [t, r, b, l].
      inset[i === 0 ? 3 : 0] = half((pos[i] as number) - from);
      inset[i === 0 ? 1 : 2] = half(to - (pos[i] as number) - (size[i] as number));
    } else {
      off[i] = half((pos[i] as number) - from + pivot[i] * (size[i] as number));
    }
  }
  if (sized) {
    next.offset = off;
    next.size = [half(rect.w), half(rect.h)];
  } else delete next.offset;
  if (stretched) next.inset = inset;
  else delete next.inset;
  return next;
}

/**
 * A new pivot. The node stays in place (its offset moves by the pivot's shift times its size)
 * unless `raw`, Unity's raw edit mode, where only the pivot changes and the node moves.
 */
export function repivot(current: JsonObject, pivot: Vec2, rect: Rect | undefined, raw: boolean) {
  const next: JsonObject = { ...current, pivot };
  const [a0x, a0y, a1x, a1y] = anchorOf(current);
  if (pivot[0] === (a0x + a1x) / 2 && pivot[1] === (a0y + a1y) / 2) delete next.pivot;
  if (raw || !rect) return next;
  const was = pivotOf(current);
  const off = Array.isArray(current.offset) ? [...(current.offset as Vec2)] : [0, 0];
  const stretch = [a1x !== a0x, a1y !== a0y];
  const size = [rect.w, rect.h];
  for (const i of [0, 1] as const) {
    if (stretch[i]) continue;
    off[i] = half((off[i] as number) + (pivot[i] - was[i]) * (size[i] as number));
  }
  if (!stretch[0] || !stretch[1]) next.offset = off;
  return next;
}
