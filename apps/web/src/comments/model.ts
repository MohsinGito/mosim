/**
 * Comments drawn anywhere in Mosim (doc 32). A view that takes comments (a `Commentable`) says
 * what a box drawn on it covers, in the project's own terms: the scene and the objects under it
 * with their files, the frame and joints of a move, the pixels of a picture. The comment then
 * goes to the agent in the dock: a short line at its prompt, and the rest out of sight, so the
 * agent knows what it is about without looking.
 */

import type { CommentPicture } from "@/generated/CommentPicture";

export type Pt = [number, number];

/** An area in some view's own units (pixels, rig units); 0×0 is a spot. */
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A box drawn from two corners, in whole units and kept inside `size` when given. */
export function boxBetween(a: Pt, b: Pt, size?: Pt): Box {
  const clamp = (v: number, max: number | undefined) =>
    max === undefined ? v : Math.max(0, Math.min(max, v));
  const x0 = Math.round(clamp(Math.min(a[0], b[0]), size?.[0]));
  const y0 = Math.round(clamp(Math.min(a[1], b[1]), size?.[1]));
  const x1 = Math.round(clamp(Math.max(a[0], b[0]), size?.[0]));
  const y1 = Math.round(clamp(Math.max(a[1], b[1]), size?.[1]));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function isSpot(b: Box): boolean {
  return b.w === 0 && b.h === 0;
}

/** Where a box sits in a view, in words ("top left", "middle"). */
export function placeWords(b: Box, size: Pt): string {
  const third = (v: number, max: number) => (v < max / 3 ? 0 : v < (2 * max) / 3 ? 1 : 2);
  const col = third(b.x + b.w / 2, size[0]);
  const row = third(b.y + b.h / 2, size[1]);
  if (row === 1 && col === 1) return "middle";
  const v = ["top", "middle", "bottom"][row];
  const h = ["left", "centre", "right"][col];
  if (row === 1) return `middle ${h}`;
  if (col === 1) return v ?? "";
  return `${v} ${h}`;
}

/** A box in a line: its corners and size (a spot is one point). */
export function boxWords(b: Box, unit = "px"): string {
  if (isSpot(b)) return `spot at x ${b.x}, y ${b.y}`;
  return `box x ${b.x}–${b.x + b.w}, y ${b.y}–${b.y + b.h} (${b.w}×${b.h} ${unit})`;
}

/** What a box drawn on a view covers, for the agent. */
export interface Resolved {
  /** A few words for the line at the prompt: `Buy button on shop`, `frame 12 of slash`. */
  what: string;
  /** Lines for the agent: exactly where, what is there, which files to read. */
  detail: string[];
  /** Items it points at (`kind:id`): each is described with its file. */
  refs: string[];
}

/** A view that takes comments: its name, and what a box on it covers. */
export interface Surface {
  /** The view in a few words: `Scene view`, `Ronin's scene`. */
  label: string;
  /**
   * What is open in it (`ui:shop@long`, `move:ronin/slash@12`): a comment's box shows only
   * while the same thing is open, wherever the view is reused.
   */
  key: string;
  /**
   * What a box covers: `box` in screen (client) pixels, `local` in the comment layer's own
   * (the view's, from its top-left).
   */
  resolve: (box: Box, local: Box) => Resolved;
  /**
   * Called as a box is started: holds the view still (a running game pauses) and gives what it
   * reports at that moment, saved in a file for the agent to search.
   */
  freeze?: () => unknown;
}

/** A comment drawn and written, on its way to the agent. */
export interface Comment {
  id: string;
  text: string;
  /** The view it was drawn on. */
  surface: string;
  resolved: Resolved;
  /** Where its box shows: the surface's key, and the box in the view's pixels. */
  at: { key: string; box: Box };
  /** A reference (`[Ref n]`): what the user points at, with no words of its own. */
  ref?: boolean;
  /** Pictures of what the user saw (doc 33), until they're handed to the session. */
  pictures?: CommentPicture[];
  /** What the view reported as the box was started, until it's handed to the session. */
  frame?: unknown;
}

/** A box in screen pixels as a box in an element's own pixels (its CSS size, before scaling). */
export function localBox(
  rect: { left: number; top: number; width: number; height: number },
  size: Pt,
  box: Box,
): Box {
  const sx = rect.width ? size[0] / rect.width : 1;
  const sy = rect.height ? size[1] / rect.height : 1;
  return {
    x: Math.round((box.x - rect.left) * sx),
    y: Math.round((box.y - rect.top) * sy),
    w: Math.round(box.w * sx),
    h: Math.round(box.h * sy),
  };
}

/** A box as an element's: its own pixels, kept inside it; null when it misses the element. */
export function boxIn(el: Element, size: Pt, box: Box): Box | null {
  const b = localBox(el.getBoundingClientRect(), size, box);
  if (b.x > size[0] || b.y > size[1] || b.x + b.w < 0 || b.y + b.h < 0) return null;
  const x0 = Math.max(0, Math.min(size[0], b.x));
  const y0 = Math.max(0, Math.min(size[1], b.y));
  const x1 = Math.max(0, Math.min(size[0], b.x + b.w));
  const y1 = Math.max(0, Math.min(size[1], b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Where a box is on a view of `size`, in one line: its pixels, its place and the view's size. */
export function whereOn(box: Box, size: Pt, unit = "px"): string {
  const at = `${boxWords(box, unit)}, ${placeWords(box, size)}`;
  return `${at}, of the ${size[0]}×${size[1]} ${unit} view (from the top-left, y down)`;
}

/** A node the game reports (doc 04): its name, type, and the file or code that made it. */
export interface Node {
  id: string;
  name: string;
  type: string;
  parent?: string | undefined;
  source: { file: string; pointer: string } | { code: string };
  visible: boolean;
}

/** Most things a comment names: enough to know which file to read, not a list to wade through. */
const MAX_LIKELY = 3;
/** A thing covering at least this share of the view, much bigger than the box, is backdrop. */
const BACKDROP_SHARE = 0.4;
/** Kinds of things that are effects, not what a user points at, unless nothing else is there. */
const EFFECTS = new Set(["ParticleEmitter", "Particles", "particles"]);

/** What a comment is most likely on: a thing, and how many copies from the same place are with it. */
export interface Likely {
  node: Node;
  count: number;
}

function overlap(a: Box, b: Box): number {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

/** A code place without its column: `src/Fx.ts:205:11` → `src/Fx.ts:205`. */
function codeLine(code: string): string {
  return code.replace(/^(.*:\d+):\d+$/, "$1");
}

/** Where a node comes from, without the column: copies made on one line are one thing. */
function sourceKey(n: Node): string {
  if ("code" in n.source) return `code:${codeLine(n.source.code)}`;
  return `file:${n.source.file}#${n.source.pointer}`;
}

/**
 * What a box is most likely on (doc 33), most likely first: things mostly inside it and filling
 * it, front ones before the ones behind. Backdrops (much bigger than the box and covering most of
 * the view) and effects are left out unless nothing else is there; copies made by the same code
 * line are one entry with their count. A spot takes the smallest thing under it.
 */
export function likelyUnder(
  nodes: readonly Node[],
  rects: Readonly<Record<string, Box>>,
  box: Box,
  view: Pt,
): Likely[] {
  const spot = isSpot(box);
  const viewArea = Math.max(1, view[0] * view[1]);
  const boxArea = Math.max(1, box.w * box.h);
  const hit: { node: Node; r: Box; score: number; order: number }[] = [];
  nodes.forEach((node, order) => {
    const r = rects[node.id];
    if (!r || !node.visible || r.w <= 0 || r.h <= 0) return;
    const area = r.w * r.h;
    if (spot) {
      if (box.x < r.x || box.x > r.x + r.w || box.y < r.y || box.y > r.y + r.h) return;
      hit.push({ node, r, score: 1 / area, order });
      return;
    }
    const inter = overlap(r, box);
    if (!inter) return;
    // Mostly inside the box, and filling it: what a box drawn around something covers.
    hit.push({ node, r, score: inter / area + inter / boxArea, order });
  });
  const backdrop = (h: { node: Node; r: Box }) => {
    const area = h.r.w * h.r.h;
    return area / viewArea >= BACKDROP_SHARE && area > 3 * (spot ? 1 : boxArea);
  };
  const effect = (h: { node: Node }) => EFFECTS.has(h.node.type);
  const tiers = [
    hit.filter((h) => !backdrop(h) && !effect(h)),
    hit.filter((h) => !backdrop(h)),
    hit,
  ];
  const kept = tiers.find((t) => t.length) ?? [];
  // Front first among equals: the game lists things back to front.
  kept.sort((a, b) => b.score - a.score || b.order - a.order);
  const groups = new Map<string, Likely>();
  for (const h of kept) {
    const key = `${sourceKey(h.node)}|${h.node.type}`;
    const g = groups.get(key);
    if (g) g.count += 1;
    else groups.set(key, { node: h.node, count: 1 });
  }
  return [...groups.values()];
}

/** Where a node comes from, for the agent: its content file and pointer, or its code line. */
export function sourceWords(n: Node): string {
  if ("code" in n.source) return `\`${codeLine(n.source.code)}\``;
  return `\`${n.source.file}\`${n.source.pointer ? ` at \`${n.source.pointer}\`` : ""}`;
}

/** What a box is most likely on, a line each: `- Buy (button): \`ui/shop.layout.json\` at …`. */
export function likelyLines(found: readonly Likely[]): string[] {
  const lines = found.slice(0, MAX_LIKELY).map(({ node, count }) => {
    const many = count > 1 ? ` ×${count}` : "";
    return `  - ${node.name}${many} (${node.type}): ${sourceWords(node)}`;
  });
  if (found.length > MAX_LIKELY)
    lines.push(`  - and ${found.length - MAX_LIKELY} more kinds of thing`);
  return lines;
}
