import type { BoardItem } from "@/generated/BoardItem";
import { itemSize, MOCKUP_W, type PlacedItem, type Point } from "../plan";

/**
 * The board's geometry, in canvas units: boxes, the eight resize handles, arrow routes and hit
 * tests. Pure, so it's tested on its own (`geometry.test.ts`).
 */

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A resize handle: a side or a corner of the selection box. */
export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";
export const HANDLES: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];

/** Each handle's cursor. */
export const HANDLE_CURSOR: Record<Handle, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
};

/** Where a handle sits on a box, as fractions of its width and height. */
export const HANDLE_AT: Record<Handle, Point> = {
  nw: [0, 0],
  n: [0.5, 0],
  ne: [1, 0],
  e: [1, 0.5],
  se: [1, 1],
  s: [0.5, 1],
  sw: [0, 1],
  w: [0, 0.5],
};

/** The smallest an item can be made. */
export const MIN_ITEM: [number, number] = [40, 24];
/** The smallest a group can be made. */
export const MIN_GROUP: [number, number] = [120, 80];

/** The box around some boxes; null for none. */
export function boundsOf(boxes: readonly Box[]): Box | null {
  if (boxes.length === 0) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const b of boxes) {
    x0 = Math.min(x0, b.x);
    y0 = Math.min(y0, b.y);
    x1 = Math.max(x1, b.x + b.w);
    y1 = Math.max(y1, b.y + b.h);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Whether two boxes touch. */
export const overlaps = (a: Box, b: Box) =>
  a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** Whether `inner` lies wholly inside `outer`. */
export const contains = (outer: Box, inner: Box) =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.w <= outer.x + outer.w &&
  inner.y + inner.h <= outer.y + outer.h;

/** The box between two corners. */
export const boxOf = (a: Point, b: Point): Box => ({
  x: Math.min(a[0], b[0]),
  y: Math.min(a[1], b[1]),
  w: Math.abs(b[0] - a[0]),
  h: Math.abs(b[1] - a[1]),
});

/**
 * A box pulled by one handle by `d`: the opposite side or corner stays put. With `keepRatio`, the
 * box keeps its shape (a side handle grows it from the middle of that side). It never turns
 * inside out: it stops at `min`.
 */
export function resizeBox(
  b: Box,
  handle: Handle,
  d: Point,
  keepRatio: boolean,
  min: [number, number] = MIN_ITEM,
): Box {
  const west = handle.includes("w");
  const east = handle.includes("e");
  const north = handle.includes("n");
  const south = handle.includes("s");
  let w = b.w + (east ? d[0] : west ? -d[0] : 0);
  let h = b.h + (south ? d[1] : north ? -d[1] : 0);
  w = Math.max(min[0], w);
  h = Math.max(min[1], h);
  if (keepRatio && b.w > 0 && b.h > 0) {
    const ratio = b.w / b.h;
    const sideX = (east || west) && !(north || south);
    const sideY = (north || south) && !(east || west);
    if (sideX) h = w / ratio;
    else if (sideY) w = h * ratio;
    else if (w / b.w >= h / b.h) h = w / ratio;
    else w = h * ratio;
    if (w < min[0]) [w, h] = [min[0], min[0] / ratio];
    if (h < min[1]) [w, h] = [min[1] * ratio, min[1]];
  }
  const sideOnlyY = !(east || west);
  const sideOnlyX = !(north || south);
  const x = west ? b.x + b.w - w : sideOnlyY && keepRatio ? b.x + (b.w - w) / 2 : b.x;
  const y = north ? b.y + b.h - h : sideOnlyX && keepRatio ? b.y + (b.h - h) / 2 : b.y;
  return { x, y, w, h };
}

/** Pictures, drawings and screens keep their shape when resized. */
export const keepsShape = (item: BoardItem) =>
  item.type === "image" || item.type === "sketch" || item.type === "mockup";

/** An item placed in `box`: where it sits and its size (a mockup: its scale). */
export function fitItem(item: BoardItem, box: Box): BoardItem {
  const at: [number, number] = [Math.round(box.x), Math.round(box.y)];
  if (item.type === "mockup")
    return { ...item, at, scale: Math.round((box.w / MOCKUP_W) * 100) / 100 };
  return { ...item, at, size: [Math.round(box.w), Math.round(box.h)] };
}

/** Each picked item's new box when the box around them all goes from `from` to `to`. */
export function scaleBoxes(items: readonly PlacedItem[], from: Box, to: Box): Map<string, Box> {
  const sx = from.w > 0 ? to.w / from.w : 1;
  const sy = from.h > 0 ? to.h / from.h : 1;
  return new Map(
    items.map((p) => [
      p.item.id,
      {
        x: to.x + (p.x - from.x) * sx,
        y: to.y + (p.y - from.y) * sy,
        w: Math.max(MIN_ITEM[0] / 2, p.w * sx),
        h: Math.max(MIN_ITEM[1] / 2, p.h * sy),
      },
    ]),
  );
}

// ── arrows ─────────────────────────────────────────────────────────────────

export type Side = "top" | "right" | "bottom" | "left";
const NORMAL: Record<Side, Point> = {
  top: [0, -1],
  right: [1, 0],
  bottom: [0, 1],
  left: [-1, 0],
};

const centre = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2];

/** The sides of two boxes that face each other. */
export function facing(a: Box, b: Box): [Side, Side] {
  const [ax, ay] = centre(a);
  const [bx, by] = centre(b);
  const dx = bx - ax;
  const dy = by - ay;
  if (Math.abs(dx) * (a.h + b.h) > Math.abs(dy) * (a.w + b.w))
    return dx >= 0 ? ["right", "left"] : ["left", "right"];
  return dy >= 0 ? ["bottom", "top"] : ["top", "bottom"];
}

/** A point on a box's side: `offset` from the side's middle, kept inside its ends. */
function portAt(b: Box, side: Side, offset: number): Point {
  const along = side === "top" || side === "bottom" ? b.w : b.h;
  const o = Math.max(-along / 2 + 6, Math.min(along / 2 - 6, offset));
  switch (side) {
    case "top":
      return [b.x + b.w / 2 + o, b.y];
    case "bottom":
      return [b.x + b.w / 2 + o, b.y + b.h];
    case "left":
      return [b.x, b.y + b.h / 2 + o];
    case "right":
      return [b.x + b.w, b.y + b.h / 2 + o];
  }
}

/** The four side middles of a box (where arrows are pulled out of). */
export function sideMiddles(b: Box): { side: Side; at: Point }[] {
  return (["top", "right", "bottom", "left"] as Side[]).map((side) => ({
    side,
    at: portAt(b, side, 0),
  }));
}

/** An arrow drawn: its line, its head, where its words go, and points along it for hit tests. */
export interface ArrowRoute {
  d: string;
  head: string;
  mid: Point;
  samples: Point[];
}

/** How long an arrow's head is. */
const HEAD = 10;

const fmt = (p: Point) => `${Math.round(p[0] * 10) / 10} ${Math.round(p[1] * 10) / 10}`;

function bezier(p0: Point, c1: Point, c2: Point, p1: Point, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return [
    a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0],
    a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1],
  ];
}

/** An arrow head at `tip`, pointing along `dir` (a unit vector). */
function headAt(tip: Point, dir: Point): string {
  const [ux, uy] = dir;
  const back: Point = [tip[0] - ux * HEAD, tip[1] - uy * HEAD];
  const half = HEAD * 0.5;
  const l: Point = [back[0] - uy * half, back[1] + ux * half];
  const r: Point = [back[0] + uy * half, back[1] - ux * half];
  return `M${fmt(tip)} L${fmt(l)} L${fmt(r)} Z`;
}

/**
 * A soft curve from `a` leaving along `na` to `b` coming in along `-nb`, ending in a head at `b`.
 * `nb` unset: the end is a free point (an arrow being pulled), reached straight from the curve.
 */
export function routeBetween(a: Point, na: Point, b: Point, nb?: Point): ArrowRoute {
  const dist = Math.hypot(b[0] - a[0], b[1] - a[1]);
  const reach = Math.max(24, Math.min(160, dist / 2.5));
  const c1: Point = [a[0] + na[0] * reach, a[1] + na[1] * reach];
  const c2: Point = nb ? [b[0] + nb[0] * reach, b[1] + nb[1] * reach] : c1;
  // The direction the line comes in at the tip.
  let dir: Point = nb ? [-nb[0], -nb[1]] : [b[0] - c1[0], b[1] - c1[1]];
  const len = Math.hypot(dir[0], dir[1]) || 1;
  dir = [dir[0] / len, dir[1] / len];
  // The line stops inside the head, so its round end never pokes past the tip.
  const end: Point = [b[0] - dir[0] * HEAD * 0.6, b[1] - dir[1] * HEAD * 0.6];
  const samples: Point[] = [];
  for (let i = 0; i <= 16; i++) samples.push(bezier(a, c1, c2, end, i / 16));
  return {
    d: `M${fmt(a)} C${fmt(c1)} ${fmt(c2)} ${fmt(end)}`,
    head: headAt(b, dir),
    mid: bezier(a, c1, c2, end, 0.5),
    samples,
  };
}

/**
 * Every arrow's route. Arrows leave from the sides that face each other; several arrows on one
 * side spread along it, in the order of where their other ends are, so they never overlap.
 */
export function routeArrows(
  arrows: readonly BoardItem[],
  boxOfId: (id: string) => Box | undefined,
): Map<string, ArrowRoute> {
  interface End {
    arrow: string;
    item: string;
    box: Box;
    side: Side;
    other: Point;
    end: "from" | "to";
  }
  const ends: End[] = [];
  for (const a of arrows) {
    const f = a.from ? boxOfId(a.from) : undefined;
    const t = a.to ? boxOfId(a.to) : undefined;
    if (!f || !t || !a.from || !a.to) continue;
    const [sf, st] = facing(f, t);
    ends.push({ arrow: a.id, item: a.from, box: f, side: sf, other: centre(t), end: "from" });
    ends.push({ arrow: a.id, item: a.to, box: t, side: st, other: centre(f), end: "to" });
  }
  // Ends on the same side of the same box, spread along it.
  const bySide = new Map<string, End[]>();
  for (const e of ends) {
    const k = `${e.item}:${e.side}`;
    bySide.set(k, [...(bySide.get(k) ?? []), e]);
  }
  const port = new Map<string, Point>();
  for (const list of bySide.values()) {
    const across = (e: End) => (e.side === "top" || e.side === "bottom" ? e.other[0] : e.other[1]);
    list.sort((p, q) => across(p) - across(q));
    const first = list[0];
    if (!first) continue;
    const along = first.side === "top" || first.side === "bottom" ? first.box.w : first.box.h;
    const gap = list.length > 1 ? Math.min(24, (along * 0.6) / (list.length - 1)) : 0;
    list.forEach((e, i) => {
      port.set(`${e.arrow}:${e.end}`, portAt(e.box, e.side, (i - (list.length - 1) / 2) * gap));
    });
  }
  const out = new Map<string, ArrowRoute>();
  for (const a of arrows) {
    const from = ends.find((e) => e.arrow === a.id && e.end === "from");
    const to = ends.find((e) => e.arrow === a.id && e.end === "to");
    const pa = port.get(`${a.id}:from`);
    const pb = port.get(`${a.id}:to`);
    if (!from || !to || !pa || !pb) continue;
    out.set(a.id, routeBetween(pa, NORMAL[from.side], pb, NORMAL[to.side]));
  }
  return out;
}

export const normalOf = (side: Side) => NORMAL[side];

/** How far a point is from a line through `samples`. */
export function distanceToLine(samples: readonly Point[], p: Point): number {
  let best = Infinity;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1] as Point;
    const b = samples[i] as Point;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
    best = Math.min(best, Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy)));
  }
  return best;
}

/**
 * The item under a canvas point, the top one first; a group only where no item it holds is
 * (`groups` off: never a group).
 */
export function itemAt(
  items: readonly PlacedItem[],
  p: Point,
  groups = true,
): PlacedItem | undefined {
  let group: PlacedItem | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (!it || p[0] < it.x || p[0] > it.x + it.w || p[1] < it.y || p[1] > it.y + it.h) continue;
    if (it.item.type !== "group") return it;
    group ??= it;
  }
  return groups ? group : undefined;
}

// ── wheel ──────────────────────────────────────────────────────────────────

/** A wheel's movement in pixels, whatever unit the device sends (lines or pages). */
export function wheelPixels(
  e: { deltaX: number; deltaY: number; deltaMode: number },
  pageHeight: number,
): Point {
  const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? pageHeight : 1;
  return [e.deltaX * k, e.deltaY * k];
}

/** How much one wheel step zooms: a pinch is fine-grained, a mouse wheel's notch capped. */
export function wheelZoom(deltaY: number): number {
  return Math.exp(-Math.max(-40, Math.min(40, deltaY)) * 0.01);
}

/** Each item's box as shown: moved, resized or measured. */
export function shownBoxes(
  items: readonly PlacedItem[],
  preview: Record<string, BoardItem> | null,
  measured: Record<string, [number, number]>,
): PlacedItem[] {
  return items.map((p) => {
    const moved = preview?.[p.item.id];
    let out = p;
    if (moved) {
      const [w, h] = itemSize(moved);
      out = { item: moved, x: moved.at?.[0] ?? p.x, y: moved.at?.[1] ?? p.y, w, h };
    }
    const m = measured[p.item.id];
    // Words (notes, text, questions, voice) take the room they're drawn in, bigger or smaller.
    const hugs = !keepsShape(out.item) && out.item.type !== "group";
    if (m && !moved?.size && (m[1] > out.h + 0.5 || (hugs && m[1] < out.h - 0.5)))
      out = { ...out, h: m[1] };
    // A note no one sized is as wide as its words.
    if (m && out.item.type === "note" && !out.item.size) out = { ...out, w: m[0] };
    return out;
  });
}

/** What a board's canvas keeps in view: everything on it, or its start area while it's empty. */
export const contentBounds = (layout: Box & { items: readonly Box[] }): Box =>
  boundsOf(layout.items) ?? { x: layout.x, y: layout.y, w: layout.w, h: layout.h };
