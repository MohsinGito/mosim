import type { Board } from "@/generated/Board";
import type { BoardItem } from "@/generated/BoardItem";

/**
 * The plan board's geometry, in the Flow's canvas units. The board sits above the release node:
 * y = 0 is the release's top, the board's bottom edge is `-BRIDGE`, and it grows upward (more
 * negative y) as items are added. Placed items keep where the user put them; new ones go in a
 * row along the top.
 */

/** The gap between the board and the release node, where the bridge bar sits. */
export const BRIDGE = 120;
const PAD = 48;
const GAP = 56;
/** Room left above the highest item, so there's always space to add more. */
const HEADROOM = 140;
const MIN_H = 380;

/** What a mockup is drawn at on the board: its design size, scaled to this width. */
export const MOCKUP_W = 220;

export type Point = [number, number];

export interface PlacedItem {
  item: BoardItem;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BoardLayout {
  items: PlacedItem[];
  /** The board's frame. */
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Storyboards and compares (the engine's `board::views`): pictures at the item's screen size
 * (`size`, else a portrait phone) fitted in a box, panels or options side by side.
 */
export const VIEW = {
  screen: [390, 844] as [number, number],
  picW: 260,
  picH: 300,
  panelMinW: 200,
  optionMinW: 240,
  pad: 16,
  gap: 12,
  head: 44,
  panelText: 132,
  feel: 64,
  optionText: 150,
  /** A compare's scores: the map and the table beside it, and the narrowest that fits them. */
  scores: 320,
  scoresMinW: 600,
};

/** The box a storyboard's or compare's pictures fit in. */
export function pictureBox(item: BoardItem): [number, number] {
  const [sw, sh] = item.size ?? VIEW.screen;
  const k = Math.min(VIEW.picW / Math.max(1, sw), VIEW.picH / Math.max(1, sh));
  return [Math.round(sw * k), Math.round(sh * k)];
}

/** One panel's or option's width. */
export function cellWidth(item: BoardItem): number {
  return Math.max(pictureBox(item)[0], item.type === "compare" ? VIEW.optionMinW : VIEW.panelMinW);
}

/** Whether a compare shows pictures (one of its options has one). */
export const comparePictures = (item: BoardItem) => (item.options ?? []).some((o) => !!o.picture);

function viewSize(item: BoardItem): [number, number] {
  const n = Math.max(
    1,
    item.type === "compare" ? (item.options ?? []).length : (item.panels ?? []).length,
  );
  const scored = item.type === "compare" && (item.measures ?? []).length > 0;
  let w = 2 * VIEW.pad + n * cellWidth(item) + (n - 1) * VIEW.gap;
  if (scored) w = Math.max(w, 2 * VIEW.pad + VIEW.scoresMinW);
  const ph = pictureBox(item)[1];
  const h =
    item.type === "compare"
      ? VIEW.head +
        (comparePictures(item) ? ph : 0) +
        VIEW.optionText +
        (scored ? VIEW.gap + VIEW.scores : 0) +
        VIEW.pad
      : VIEW.head + ph + VIEW.panelText + VIEW.feel + VIEW.pad;
  return [w, h];
}

/** An item's size on the board. */
/** Each card kind's size on the board (the engine's `board::cards::all`). */
export const CARD_SIZE: Record<string, [number, number]> = {
  show: [520, 300],
  steps: [520, 260],
  made: [360, 260],
};

export function itemSize(item: BoardItem): [number, number] {
  const size = item.size;
  switch (item.type) {
    case "mockup": {
      const [w, h] = size ?? [390, 844];
      const width = Math.round(MOCKUP_W * Math.min(5, Math.max(0.2, item.scale ?? 1)));
      return [width, Math.round((width * h) / Math.max(1, w)) + 28];
    }
    case "note":
      return size ?? [180, 120];
    case "text":
      return size ?? [240, 48];
    case "image":
      return size ?? [220, 170];
    case "sketch":
      return size ?? [260, 180];
    case "voice":
      return size ?? [240, 48];
    case "clip":
      return size ?? [320, 200];
    case "card":
      return size ?? CARD_SIZE[item.card ?? ""] ?? [360, 240];
    case "storyboard":
    case "compare":
      return viewSize(item);
    case "question":
      return size ?? [250, 120];
    case "group":
      return size ?? [480, 320];
    case "arrow":
      return [0, 0];
  }
}

/**
 * Places the board above a flow `flowWidth` wide. Items without a place go in a row above the
 * highest placed one.
 */
export function boardLayout(board: Board, flowWidth: number): BoardLayout {
  const shown = board.items.filter((i) => i.type !== "arrow");
  const placed: PlacedItem[] = [];
  const loose: BoardItem[] = [];
  for (const item of shown) {
    const [w, h] = itemSize(item);
    if (item.at) placed.push({ item, x: item.at[0], y: item.at[1], w, h });
    else loose.push(item);
  }
  const top = placed.length ? Math.min(...placed.map((p) => p.y)) : -BRIDGE - PAD;
  // Loose items: rows from the left, the first row just above the highest placed item.
  const rowW = Math.max(flowWidth, 900);
  let rows: PlacedItem[][] = [[]];
  let x = 0;
  for (const item of loose) {
    const [w, h] = itemSize(item);
    if (x > 0 && x + w > rowW) {
      rows.push([]);
      x = 0;
    }
    rows[rows.length - 1]?.push({ item, x, y: 0, w, h });
    x += w + GAP;
  }
  rows = rows.filter((r) => r.length > 0);
  let bottom = top - GAP;
  for (const row of rows) {
    const rh = Math.max(...row.map((p) => p.h));
    for (const p of row) {
      p.y = bottom - rh;
      placed.push(p);
    }
    bottom -= rh + GAP;
  }

  const minX = Math.min(0, ...placed.map((p) => p.x)) - PAD;
  const maxX = Math.max(flowWidth, ...placed.map((p) => p.x + p.w)) + PAD;
  const minY = Math.min(-BRIDGE - MIN_H, ...placed.map((p) => p.y - HEADROOM));
  const maxY = Math.max(-BRIDGE, ...placed.map((p) => p.y + p.h));
  return { items: placed, x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/**
 * The items a group holds: those whose middle lies inside its box (the engine's rule, so what the
 * user sees is what the agent reads).
 */
export function membersOf(items: PlacedItem[], group: PlacedItem): PlacedItem[] {
  return items.filter((p) => {
    if (p.item.id === group.item.id) return false;
    const cx = p.x + p.w / 2;
    const cy = p.y + p.h / 2;
    return cx >= group.x && cx <= group.x + group.w && cy >= group.y && cy <= group.y + group.h;
  });
}

/** The smallest an item can be made. */
const MIN_SIZE: [number, number] = [60, 32];

/**
 * An item resized from `size` by pulling its corner `d` (canvas units): pictures, drawings and
 * screens keep their shape; notes, text and the rest take any size. Returns what to save.
 */
export function resized(item: BoardItem, size: [number, number], d: Point): BoardItem {
  const [w, h] = size;
  const keepShape = item.type === "image" || item.type === "sketch" || item.type === "mockup";
  if (keepShape) {
    // The pull along the longer way decides; the other side follows.
    const k = Math.abs(d[0]) * h >= Math.abs(d[1]) * w ? (w + d[0]) / w : (h + d[1]) / h;
    const nw = Math.max(MIN_SIZE[0], Math.round(w * k));
    if (item.type === "mockup") return { ...item, scale: Math.round((nw / MOCKUP_W) * 100) / 100 };
    return { ...item, size: [nw, Math.max(MIN_SIZE[1], Math.round((h * nw) / w))] };
  }
  return {
    ...item,
    size: [
      Math.max(MIN_SIZE[0], Math.round(w + d[0])),
      Math.max(MIN_SIZE[1], Math.round(h + d[1])),
    ],
  };
}

/** Room a group leaves around what it's made around, and above it for its name. */
const GROUP_PAD = 28;

/** A group's box around `items`: where it sits and its size. */
export function groupAround(items: PlacedItem[]): { at: Point; size: [number, number] } {
  const x0 = Math.min(...items.map((p) => p.x)) - GROUP_PAD;
  const y0 = Math.min(...items.map((p) => p.y)) - GROUP_PAD;
  const x1 = Math.max(...items.map((p) => p.x + p.w)) + GROUP_PAD;
  const y1 = Math.max(...items.map((p) => p.y + p.h)) + GROUP_PAD;
  return {
    at: [Math.round(x0), Math.round(y0)],
    size: [Math.round(x1 - x0), Math.round(y1 - y0)],
  };
}

/** Where a new item goes: centred on `at` (the board is free: anywhere on the canvas). */
export function dropAt(at: [number, number], size: [number, number]): [number, number] {
  const [w, h] = size;
  return [Math.round(at[0] - w / 2), Math.round(at[1] - h / 2)];
}

/** A fresh item id, from its kind and the clock. */
export function newItemId(kind: string): string {
  return `${kind}-${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 2)
    .toString(36)
    .padStart(2, "0")}`;
}

/** What a plan board needs from the user next, for the bridge bar. */
export type BridgeState =
  | { kind: "agent" }
  | { kind: "make" }
  | { kind: "stale"; count: number }
  | { kind: "quiet" };

export function bridgeState(opts: {
  board: Board;
  hasTasks: boolean;
  canPlan: boolean;
  agentOpen: boolean;
}): BridgeState {
  const { board, hasTasks, canPlan, agentOpen } = opts;
  if (agentOpen) return { kind: "agent" };
  if (!hasTasks && canPlan) return { kind: "make" };
  const count = board.changed.length + board.removed.length;
  if (hasTasks && board.planned && count > 0) return { kind: "stale", count };
  return { kind: "quiet" };
}

/** The CSP every HTML mockup runs under: its own inline code and data, nothing from outside. */
export const MOCKUP_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:";

/**
 * An HTML mockup as the `srcdoc` of a sandboxed frame. The CSP goes first, before anything in the
 * file, so it covers every script and load the file has. `tail` (Mosim's own script) goes at the
 * very end, after everything the file has.
 */
export function mockupDoc(html: string, tail = ""): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${MOCKUP_CSP}">`;
  const style = "<style>html,body{margin:0;overflow:hidden}</style>";
  const doctype = html.match(/^\s*<!doctype[^>]*>/i)?.[0] ?? "<!doctype html>";
  return `${doctype.trim()}${meta}${style}${html.replace(/^\s*<!doctype[^>]*>/i, "")}${tail}`;
}

/** The colours a drawing may use: theme tokens, so it reads in dark and light. */
export const INK = ["fg", "warn", "bad", "info", "ok", "iris"] as const;
export type Ink = (typeof INK)[number];

/** An ink as an SVG paint: the text colour is `currentColor`, the rest their token. */
const paint = (ink: Ink) => (ink === "fg" ? "currentColor" : `var(--${ink})`);

/** A drawing on the board: strokes, boxes and free arrows, each in its ink and width. */
export type Mark =
  | { kind: "stroke"; points: Point[]; ink: Ink; width: number }
  | { kind: "box" | "arrow"; from: Point; to: Point; ink: Ink; width: number };

/** Every point a mark covers (an arrow's head included). */
function markPoints(m: Mark): Point[] {
  return m.kind === "stroke" ? m.points : [m.from, m.to];
}

/** An arrow head's two barbs at `to`, coming from `from`. */
export function arrowHead(from: Point, to: Point, width: number): [Point, Point] {
  const angle = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const len = 10 + width * 2;
  const barb = (a: number): Point => [
    to[0] - len * Math.cos(angle + a),
    to[1] - len * Math.sin(angle + a),
  ];
  return [barb(0.45), barb(-0.45)];
}

/** One decimal: smooth lines without long numbers. */
const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * A freehand line as smooth SVG path data, moved by `-x`, `-y`: a curve through the middle of
 * each step, so the pen's corners round off the way a real pen does.
 */
export function smoothPath(points: readonly Point[], x = 0, y = 0): string {
  const q = (p: Point) => `${r1(p[0] - x)} ${r1(p[1] - y)}`;
  const first = points[0];
  if (!first) return "";
  if (points.length < 3) {
    const last = points[points.length - 1] ?? first;
    return `M${q(first)} L${q(last)}`;
  }
  let d = `M${q(first)}`;
  for (let i = 1; i < points.length - 1; i++) {
    const a = points[i] as Point;
    const b = points[i + 1] as Point;
    d += ` Q${q(a)} ${q([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2])}`;
  }
  return `${d} L${q(points[points.length - 1] as Point)}`;
}

/** One mark as SVG path data, moved by `-x`, `-y`. */
export function markPath(m: Mark, x = 0, y = 0): string {
  const p = (q: Point) => `${Math.round(q[0] - x)} ${Math.round(q[1] - y)}`;
  if (m.kind === "stroke") return smoothPath(m.points, x, y);
  if (m.kind === "box") {
    const [x0, y0] = [Math.min(m.from[0], m.to[0]), Math.min(m.from[1], m.to[1])];
    const [x1, y1] = [Math.max(m.from[0], m.to[0]), Math.max(m.from[1], m.to[1])];
    return `M${p([x0, y0])} L${p([x1, y0])} L${p([x1, y1])} L${p([x0, y1])} Z`;
  }
  const [a, b] = arrowHead(m.from, m.to, m.width);
  return `M${p(m.from)} L${p(m.to)} M${p(a)} L${p(m.to)} L${p(b)}`;
}

/** Marks drawn on the board (canvas units) as one SVG in theme colours, and where they were. */
/** A drawing's smallest side, so a straight line can still be picked. */
const MIN_MARK = 16;

export function marksSvg(marks: Mark[]): {
  svg: string;
  box: [number, number, number, number];
} {
  const pts = marks.flatMap(markPoints);
  // Just room for the strokes' own thickness (and an arrow's head): the box hugs what's drawn.
  const pad =
    1 + Math.max(0, ...marks.map((m) => (m.kind === "arrow" ? 10 + m.width * 2 : m.width / 2)));
  const xs = pts.map((q) => q[0]);
  const ys = pts.map((q) => q[1]);
  // A very thin drawing (a straight line) still gets a box to grab, centred on it.
  const span = (lo: number, hi: number): [number, number] => {
    const size = hi - lo + pad * 2;
    const grow = Math.max(0, MIN_MARK - size) / 2;
    return [lo - pad - grow, Math.max(MIN_MARK, size)];
  };
  const [x, w] = span(Math.min(...xs), Math.max(...xs));
  const [y, h] = span(Math.min(...ys), Math.max(...ys));
  const paths = marks
    .map(
      (m) =>
        `<path d="${markPath(m, x, y)}" fill="none" stroke="${paint(m.ink)}" stroke-width="${m.width}" stroke-linecap="round" stroke-linejoin="round"/>`,
    )
    .join("");
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${Math.round(w)} ${Math.round(h)}">${paths}</svg>`,
    box: [Math.round(x), Math.round(y), Math.round(w), Math.round(h)],
  };
}

/** The release's doc says what it is: a goal, features or notes are written. */
export function hasDoc(release: {
  goal: string;
  features: readonly unknown[];
  notes: string;
}): boolean {
  return release.goal.trim() !== "" || release.features.length > 0 || release.notes.trim() !== "";
}
