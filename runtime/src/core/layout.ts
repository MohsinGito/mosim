/**
 * The layout engine (doc 04): anchors, pivots, insets, the safe area, min/max sizes, aspect,
 * stacks, `repeat` and text fit, in design pixels. Pure: every renderer (Phaser, DOM), the
 * editor and Mosim's previews call `computeLayout`, so they always agree.
 *
 * Text defaults mirror Mosim's linter (`crates/engine/src/checks/lint.rs`): glyphs are 0.55 em
 * wide, lines 1.2 em tall, and text only wraps with `overflow: "wrap"`. Renderers pass a real
 * `measure` for exact widths.
 */
import type { Design } from "./content";
import type { Json, JsonObject } from "./json";
import { num, obj, pair, quad, str, truthy } from "./json";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LaidNode {
  /** Node trail (`Shop/Panel/Title`), the same form lint issues use. Unique within a layout. */
  trail: string;
  name: string;
  /** `group`, `text`, `slice`, `sprite`, `stack`, `shape`, `slot`, or `actor` for an instance. */
  type: string;
  rect: Rect;
  node: JsonObject;
  /** Props in scope (component props or a repeat item) for resolving `@bindings`. */
  props: JsonObject;
  depth: number;
  visible: boolean;
  /** Trail of the parent node, or undefined for the root. */
  parent?: string;
  /** Set on nodes that came from a kit component (its id). */
  component?: string;
  /**
   * JSON pointer to this node in its file: the kit component's file when `component` is set,
   * else the layout. Unset for nodes built by `repeat` (they have no file of their own).
   */
  pointer?: string;
  /** Text nodes: resolved text, font size after min and fit, wrapped lines. */
  text?: string;
  fontSize?: number;
  lineHeight?: number;
  lines?: string[];
  /**
   * Text still overflowed its box at its smallest allowed size, or a stack's items don't fit
   * (`overflowBy` design pixels past its box).
   */
  overflow?: boolean;
  overflowBy?: number;
  /** Text was cut with an ellipsis. */
  truncated?: boolean;
  /**
   * Bindings that resolved to nothing, as data keys (`title`, `items`): the node shows the raw
   * `@title`, an empty list or no image. The runtime warns in dev; lint reports it for states.
   */
  unbound?: string[];
}

/** Width of `text` in design pixels at `size`, in `font` (a token font family, if any). */
export type Measure = (text: string, size: number, font: string | undefined) => number;

export const GLYPH_WIDTH = 0.55;
export const LINE_HEIGHT = 1.2;

export const estimateWidth: Measure = (text, size) => [...text].length * size * GLYPH_WIDTH;

export interface LayoutInput {
  root: JsonObject;
  /** Expanded state data (see `expandStates`). */
  state: JsonObject;
  tokens: JsonObject;
  components: Record<string, JsonObject>;
  /** Screen in design pixels (device pixels / scale). */
  screen: { w: number; h: number };
  /** Safe-area insets in design pixels: top, right, bottom, left. */
  safe?: [number, number, number, number];
  /** UI scale on this device (`uiScale`), to keep text above its token `min` in real pixels. */
  scale?: number;
  measure?: Measure;
}

export const ANCHOR_PRESETS: Record<string, [number, number, number, number]> = {
  "top-left": [0, 0, 0, 0],
  top: [0.5, 0, 0.5, 0],
  "top-right": [1, 0, 1, 0],
  left: [0, 0.5, 0, 0.5],
  center: [0.5, 0.5, 0.5, 0.5],
  right: [1, 0.5, 1, 0.5],
  "bottom-left": [0, 1, 0, 1],
  bottom: [0.5, 1, 0.5, 1],
  "bottom-right": [1, 1, 1, 1],
  "stretch-x-top": [0, 0, 1, 0],
  "stretch-x-center": [0, 0.5, 1, 0.5],
  "stretch-x-bottom": [0, 1, 1, 1],
  "stretch-y-left": [0, 0, 0, 1],
  "stretch-y-center": [0.5, 0, 0.5, 1],
  "stretch-y-right": [1, 0, 1, 1],
  stretch: [0, 0, 1, 1],
};

const MAX_DEPTH = 12;
/** Most items one `repeat` builds; more is a data bug, not a layout. */
export const MAX_REPEAT_ITEMS = 200;

/**
 * The key an actor reference has among the actors a screen can place: `kit/button` is the kit's
 * `button`; anything else (`button` in a game's own files, Design's `wire/button`) is keyed as
 * written.
 */
export function componentId(ref: string | undefined): string | undefined {
  if (ref?.startsWith("kit/")) return ref.slice(4);
  return ref || undefined;
}

/** `scale = (screenW / width) ^ (1 - match) * (screenH / height) ^ match` (doc 04). */
export function uiScale(design: Design, screenW: number, screenH: number): number {
  const m = Math.min(1, Math.max(0, design.match));
  return (screenW / design.width) ** (1 - m) * (screenH / design.height) ** m;
}

export function anchorOf(rect: JsonObject | undefined): [number, number, number, number] {
  const a = rect?.anchor;
  if (typeof a === "string") return ANCHOR_PRESETS[a] ?? [0.5, 0.5, 0.5, 0.5];
  return quad(a) ?? [0, 0, 1, 1];
}

/** Places one rect inside its parent (doc 04, Rect). */
export function placeRect(rectJson: JsonObject | undefined, parent: Rect): Rect {
  if (!rectJson) return { ...parent };
  const [ax0, ay0, ax1, ay1] = anchorOf(rectJson);
  const [it, ir, ib, il] = quad(rectJson.inset) ?? [0, 0, 0, 0];
  const offset = pair(rectJson.offset) ?? [0, 0];
  const size = pair(rectJson.size);
  const stretchX = ax1 !== ax0;
  const stretchY = ay1 !== ay0;
  const pivot = pair(rectJson.pivot) ?? [(ax0 + ax1) / 2, (ay0 + ay1) / 2];
  const aspect = num(rectJson.aspect);

  let w = stretchX ? parent.w * (ax1 - ax0) - il - ir : (size?.[0] ?? parent.w);
  let h = stretchY ? parent.h * (ay1 - ay0) - it - ib : (size?.[1] ?? parent.h);
  if (aspect && aspect > 0) {
    // Keep the ratio: a stretched axis drives the other; with both free, width wins.
    if (stretchX && !stretchY) h = w / aspect;
    else if (stretchY && !stretchX) w = h * aspect;
    else if (stretchX && stretchY) {
      if (w / h > aspect) w = h * aspect;
      else h = w / aspect;
    } else if (size) h = w / aspect;
  }
  const min = pair(rectJson.minSize);
  const max = pair(rectJson.maxSize);
  const cw = Math.max(min?.[0] ?? 0, Math.min(max?.[0] ?? Number.POSITIVE_INFINITY, w));
  const ch = Math.max(min?.[1] ?? 0, Math.min(max?.[1] ?? Number.POSITIVE_INFINITY, h));

  let x: number;
  let y: number;
  if (stretchX) {
    const slot = parent.w * (ax1 - ax0) - il - ir;
    x = parent.x + parent.w * ax0 + il + (slot - cw) / 2;
  } else {
    x = parent.x + parent.w * ax0 + offset[0] - pivot[0] * cw;
  }
  if (stretchY) {
    const slot = parent.h * (ay1 - ay0) - it - ib;
    y = parent.y + parent.h * ay0 + it + (slot - ch) / 2;
  } else {
    y = parent.y + parent.h * ay0 + offset[1] - pivot[1] * ch;
  }
  return { x, y, w: Math.max(0, cw), h: Math.max(0, ch) };
}

/** Keys a node binds itself (text, image, visibility, repeats) or that hold other nodes. */
const OWN_BINDING = new Set(["children", "props", "image", "text", "visible", "repeat", "states"]);

/**
 * A node with its look values that read data or props (`"fill": "@edge"`, `"flipX": "@flip"`,
 * `"alpha": "@dim"`) filled in, so screens and actors draw them the same in the game and in Mosim.
 */
export function bindNode(node: JsonObject, state: JsonObject, props: JsonObject): JsonObject {
  let out: JsonObject | undefined;
  for (const [k, v] of Object.entries(node)) {
    if (OWN_BINDING.has(k) || typeof v !== "string" || !v.startsWith("@")) continue;
    const r = resolveBinding(v, state, props);
    if (r === v) continue;
    out ??= { ...node };
    if (r === undefined || r === null) delete out[k];
    else out[k] = r;
  }
  return out ?? node;
}

/**
 * Resolves `@path` from props first, then state. `@a.b.0` and `@a.b[0]` both index lists.
 * Anything not starting with `@` comes back as is.
 */
export function resolveBinding(
  value: Json | undefined,
  state: JsonObject,
  props: JsonObject,
): Json | undefined {
  if (typeof value !== "string" || !value.startsWith("@") || value.startsWith("@repeat(")) {
    return value;
  }
  const path = value.slice(1).replace(/\[/g, ".").replace(/\]/g, "").split(".").filter(Boolean);
  const [head = ""] = path;
  const walk = (start: Json | undefined, keys: string[]) =>
    keys.reduce<Json | undefined>((v, k) => {
      if (Array.isArray(v)) return v[Number(k)];
      return obj(v)?.[k];
    }, start);
  if (head in props) {
    const prop = props[head];
    if (typeof prop === "string" && prop.startsWith("@")) {
      const inner = resolveBinding(prop, state, {});
      return walk(inner, path.slice(1));
    }
    return walk(prop, path.slice(1));
  }
  return walk(state, path);
}

/**
 * Every `bind` name a layout can fire: its own nodes, the kit components it uses, and the
 * templates its `repeat`s build (so binds on list rows count before the list has items).
 */
export function layoutBinds(
  layout: JsonObject,
  components: Record<string, JsonObject>,
): Set<string> {
  const binds = new Set<string>();
  const seen = new Set<string>();
  const visit = (node: JsonObject | undefined, depth: number) => {
    if (!node || depth > MAX_DEPTH) return;
    const bind = str(node.bind);
    if (bind) binds.add(bind);
    for (const ref of [str(node.actor), str(obj(node.repeat)?.actor)]) {
      const id = componentId(ref);
      if (id && !seen.has(id)) {
        seen.add(id);
        visit(obj(components[id]?.root), depth + 1);
      }
    }
    if (Array.isArray(node.children)) for (const c of node.children) visit(obj(c), depth + 1);
  };
  visit(obj(layout.root), 0);
  return binds;
}

/**
 * The data key behind a binding that resolves to nothing (`@label` → a prop `@price` → `price`),
 * or undefined when `value` isn't a binding or it resolves.
 */
export function unboundKey(
  value: Json | undefined,
  state: JsonObject,
  props: JsonObject,
): string | undefined {
  if (typeof value !== "string" || !value.startsWith("@") || value.startsWith("@repeat(")) {
    return undefined;
  }
  const resolved = resolveBinding(value, state, props);
  if (resolved !== undefined && resolved !== null) return undefined;
  const key = value.slice(1);
  const head = key.split(/[.[]/)[0] ?? "";
  const prop = props[head];
  if (typeof prop === "string" && prop.startsWith("@")) return unboundKey(prop, state, {}) ?? key;
  return key;
}

/** Resolves a `visible` value: `@flag`, `!@flag`, or a literal. */
export function resolveVisible(
  value: Json | undefined,
  state: JsonObject,
  props: JsonObject,
): boolean {
  if (value === undefined) return true;
  if (typeof value === "string" && value.startsWith("!@")) {
    return !truthy(resolveBinding(value.slice(1), state, props));
  }
  return truthy(resolveBinding(value, state, props));
}

/** A spacing value: small integers index `tokens.space`, anything else is pixels. */
export function spaceOf(tokens: JsonObject, v: Json | undefined): number {
  const n = num(v) ?? 0;
  const scale = tokens.space;
  if (Array.isArray(scale) && Number.isInteger(n) && n >= 0 && n < scale.length) {
    return num(scale[n]) ?? n;
  }
  return n;
}

export interface TextFit {
  size: number;
  lines: string[];
  lineHeight: number;
  overflow: boolean;
  truncated: boolean;
}

function wrapParagraph(
  text: string,
  width: number,
  size: number,
  font: string | undefined,
  measure: Measure,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const next = current ? `${current} ${word}` : word;
    if (current && measure(next, size, font) > width) {
      lines.push(current);
      current = word;
    } else {
      current = next;
    }
  }
  lines.push(current);
  return lines;
}

function breakLines(
  text: string,
  width: number,
  size: number,
  font: string | undefined,
  wraps: boolean,
  measure: Measure,
): string[] {
  const paragraphs = text.split("\n");
  if (!wraps) return paragraphs;
  return paragraphs.flatMap((p) => wrapParagraph(p, width, size, font, measure));
}

/**
 * Fits text into a box. `fit: "shrink"` steps the size down to `floor`, then the text wraps
 * (`overflow: "wrap"`), is cut with an ellipsis (`"ellipsis"`), or overflows.
 */
export function fitText(opts: {
  text: string;
  box: { w: number; h: number };
  size: number;
  floor: number;
  lineHeight?: number;
  font?: string | undefined;
  fit?: string | undefined;
  overflow?: string | undefined;
  measure?: Measure;
}): TextFit {
  const measure = opts.measure ?? estimateWidth;
  const lh = opts.lineHeight ?? LINE_HEIGHT;
  const wraps = opts.overflow === "wrap";
  const fits = (lines: string[], size: number) =>
    lines.length * size * lh <= opts.box.h + 0.5 &&
    lines.every((l) => measure(l, size, opts.font) <= opts.box.w + 0.5);

  let size = opts.size;
  let lines = breakLines(opts.text, opts.box.w, size, opts.font, wraps, measure);
  if (opts.fit === "shrink" && !fits(lines, size)) {
    const floor = Math.min(opts.floor, opts.size);
    const step = Math.max(0.5, (opts.size - floor) / 32);
    while (size > floor) {
      size = Math.max(floor, size - step);
      lines = breakLines(opts.text, opts.box.w, size, opts.font, wraps, measure);
      if (fits(lines, size)) break;
    }
  }
  if (fits(lines, size)) return { size, lines, lineHeight: lh, overflow: false, truncated: false };
  if (opts.overflow !== "ellipsis") {
    return { size, lines, lineHeight: lh, overflow: true, truncated: false };
  }
  // Ellipsis: keep the lines that fit, cut the last one.
  const room = Math.max(1, Math.floor((opts.box.h + 0.5) / (size * lh)));
  const kept = lines.slice(0, room);
  let last = kept[kept.length - 1] ?? "";
  const cut = lines.length > room || measure(last, size, opts.font) > opts.box.w + 0.5;
  if (cut) {
    const chars = [...last];
    while (chars.length > 0 && measure(`${chars.join("")}…`, size, opts.font) > opts.box.w)
      chars.pop();
    last = `${chars.join("").trimEnd()}…`;
    kept[kept.length - 1] = last;
  }
  return { size, lines: kept, lineHeight: lh, overflow: false, truncated: cut };
}

interface StackItem {
  node: JsonObject;
  props: JsonObject;
}

/** Lays out a whole tree. Nodes come back in paint order (parents before children). */
export function computeLayout(input: LayoutInput): LaidNode[] {
  const out: LaidNode[] = [];
  const safe = input.safe ?? [0, 0, 0, 0];
  const scale = Math.max(input.scale ?? 1, 0.01);
  const measure = input.measure ?? estimateWidth;
  const screen: Rect = { x: 0, y: 0, w: input.screen.w, h: input.screen.h };
  const used = new Set<string>();
  const pointers = new WeakMap<JsonObject, string>([[input.root, "/root"]]);

  const uniqueTrail = (trail: string) => {
    let t = trail;
    for (let i = 2; used.has(t); i++) t = `${trail}~${i}`;
    used.add(t);
    return t;
  };

  const componentOf = (node: JsonObject) => {
    const id = componentId(str(node.actor));
    const comp = id ? input.components[id] : undefined;
    return id && comp && obj(comp.root)
      ? { id, comp, root: obj(comp.root) as JsonObject }
      : undefined;
  };

  const walk = (
    node: JsonObject,
    parent: Rect,
    parentTrail: string | undefined,
    depth: number,
    props: JsonObject,
    visible: boolean,
    component: string | undefined,
    placed?: Rect,
  ) => {
    if (depth > MAX_DEPTH) return;
    const name = str(node.name) ?? "node";
    const trail = uniqueTrail(parentTrail ? `${parentTrail}/${name}` : name);
    const rectJson = obj(node.rect);
    const area =
      rectJson?.safe === true
        ? {
            x: parent.x + safe[3],
            y: parent.y + safe[0],
            w: parent.w - safe[1] - safe[3],
            h: parent.h - safe[0] - safe[2],
          }
        : parent;
    const inst = componentOf(node);
    let rect: Rect;
    if (placed) rect = placed;
    else if (inst) {
      // An instance keeps the component's size and limits unless it sets its own.
      rect = placeRect({ ...(obj(inst.root.rect) ?? {}), ...(rectJson ?? {}) }, area);
    } else if (!rectJson && depth === 0) rect = area;
    else rect = placeRect(rectJson, area);

    const isVisible = visible && resolveVisible(node.visible, input.state, props);
    const type = str(node.type) ?? (str(node.actor) ? "actor" : "group");
    const laid: LaidNode = { trail, name, type, rect, node, props, depth, visible: isVisible };
    const pointer = pointers.get(node);
    if (pointer !== undefined) laid.pointer = pointer;
    if (parentTrail !== undefined) laid.parent = parentTrail;
    if (component) laid.component = component;
    if (isVisible) {
      const unbound = [node.text, node.image, obj(node.repeat)?.each]
        .map((v) => unboundKey(v, input.state, props))
        .filter((k): k is string => k !== undefined);
      if (unbound.length > 0) laid.unbound = unbound;
    }

    if (type === "text") {
      const resolved = resolveBinding(node.text, input.state, props);
      const text =
        resolved === undefined || resolved === null ? String(node.text ?? "") : String(resolved);
      const style = obj(obj(input.tokens.text)?.[str(node.style) ?? ""]);
      const base = num(style?.size) ?? num(node.fontSize) ?? 24;
      const min = num(style?.min) ?? 0;
      // Never below the token minimum in real pixels.
      const floor = min / scale;
      const size = Math.max(base, floor);
      const fontKey = str(style?.font);
      const font = str(obj(input.tokens.font)?.[fontKey ?? ""]) ?? fontKey;
      const fitted = fitText({
        text,
        box: rect,
        size,
        floor: Math.max(floor, Math.min(min, base)),
        lineHeight: num(style?.lineHeight) ?? LINE_HEIGHT,
        font,
        fit: str(node.fit),
        overflow: str(node.overflow),
        measure,
      });
      laid.text = text;
      laid.fontSize = fitted.size;
      laid.lineHeight = fitted.lineHeight;
      laid.lines = fitted.lines;
      if (fitted.overflow) laid.overflow = true;
      if (fitted.truncated) laid.truncated = true;
    }
    out.push(laid);

    if (inst) {
      const compProps: JsonObject = {};
      for (const [k, decl] of Object.entries(obj(inst.comp.props) ?? {})) {
        const d = obj(decl)?.default;
        if (d !== undefined) compProps[k] = d;
      }
      for (const [k, v] of Object.entries(obj(node.props) ?? {})) {
        compProps[k] = resolveBinding(v, input.state, props) ?? v;
      }
      const inner: JsonObject = { ...inst.root, rect: { anchor: "stretch" } };
      pointers.set(inner, "/root");
      walk(inner, rect, trail, depth + 1, compProps, isVisible, inst.id);
    }

    const children: JsonObject[] = [];
    if (Array.isArray(node.children)) {
      node.children.forEach((c, i) => {
        const child = obj(c);
        if (!child) return;
        if (pointer !== undefined) pointers.set(child, `${pointer}/children/${i}`);
        children.push(child);
      });
    }
    if (type === "stack") {
      const items: StackItem[] = children.map((c) => ({ node: c, props }));
      const repeat = obj(node.repeat);
      if (repeat) {
        const list = resolveBinding(repeat.each, input.state, props);
        const actorRef = str(repeat.actor);
        if (Array.isArray(list) && actorRef) {
          list.slice(0, MAX_REPEAT_ITEMS).forEach((entry, i) => {
            const itemProps = obj(entry) ?? { value: entry };
            items.push({
              node: { name: `${name}[${i}]`, actor: actorRef, props: itemProps },
              props: itemProps,
            });
          });
        }
      }
      stack(laid, rect, items, trail, depth, isVisible, component);
    } else {
      for (const child of children)
        walk(child, rect, trail, depth + 1, props, isVisible, component);
    }
  };

  const naturalSize = (item: StackItem, dir: string, inner: Rect): [number, number] => {
    const own = pair(obj(item.node.rect)?.size);
    if (own) return own;
    const comp = componentOf(item.node);
    const fromComp = pair(obj(comp?.root.rect)?.size);
    if (fromComp) return fromComp;
    return dir === "row" ? [64, inner.h] : [inner.w, 64];
  };

  const stack = (
    laid: LaidNode,
    rect: Rect,
    items: StackItem[],
    trail: string,
    depth: number,
    visible: boolean,
    component: string | undefined,
  ) => {
    const node = laid.node;
    const dir = node.dir === "row" ? "row" : node.dir === "grid" ? "grid" : "column";
    const gap = spaceOf(input.tokens, node.gap);
    const pad = spaceOf(input.tokens, node.pad);
    const inner: Rect = {
      x: rect.x + pad,
      y: rect.y + pad,
      w: rect.w - pad * 2,
      h: rect.h - pad * 2,
    };
    const align = str(node.align) ?? "stretch";
    const justify = str(node.justify) ?? "start";
    const shown = items.filter((it) => resolveVisible(it.node.visible, input.state, it.props));
    const sizes = shown.map((it) => naturalSize(it, dir, inner));
    const rects: Rect[] = [];

    const cross = (start: number, room: number, size: number): [number, number] => {
      if (align === "stretch") return [start, room];
      if (align === "center") return [start + (room - size) / 2, size];
      if (align === "end") return [start + room - size, size];
      return [start, size];
    };
    const mainStart = (room: number, total: number, count: number): [number, number] => {
      const free = room - total - gap * Math.max(0, count - 1);
      if (justify === "center") return [free / 2, gap];
      if (justify === "end") return [free, gap];
      if (justify === "between" && count > 1) return [0, gap + free / (count - 1)];
      return [0, gap];
    };

    if (dir === "grid") {
      const cols = Math.max(1, Math.floor(num(node.cols) ?? 3));
      const cw = (inner.w - gap * (cols - 1)) / cols;
      let y = inner.y;
      for (let row = 0; row * cols < sizes.length; row++) {
        const rowSizes = sizes.slice(row * cols, row * cols + cols);
        const rh = Math.max(...rowSizes.map((s) => s[1]));
        rowSizes.forEach((_, c) => {
          rects.push({ x: inner.x + c * (cw + gap), y, w: cw, h: rh });
        });
        y += rh + gap;
      }
    } else if (dir === "column") {
      const total = sizes.reduce((a, s) => a + s[1], 0);
      const [start, step] = mainStart(inner.h, total, sizes.length);
      let y = inner.y + start;
      for (const [w, h] of sizes) {
        const [x, cw] = cross(inner.x, inner.w, w);
        rects.push({ x, y, w: cw, h });
        y += h + step;
      }
    } else {
      // Rows wrap onto new lines when `wrap` is set.
      const lines: number[][] = [[]];
      let used = 0;
      sizes.forEach(([w], i) => {
        const line = lines[lines.length - 1] as number[];
        if (node.wrap === true && line.length > 0 && used + gap + w > inner.w) {
          lines.push([i]);
          used = w;
        } else {
          line.push(i);
          used += (line.length > 1 ? gap : 0) + w;
        }
      });
      let y = inner.y;
      for (const line of lines) {
        const lineSizes = line.map((i) => sizes[i] as [number, number]);
        const lh = lines.length > 1 ? Math.max(...lineSizes.map((s) => s[1])) : inner.h;
        const total = lineSizes.reduce((a, s) => a + s[0], 0);
        const [start, step] = mainStart(inner.w, total, line.length);
        let x = inner.x + start;
        for (const i of line) {
          const [w, h] = sizes[i] as [number, number];
          const [cy, ch] = cross(y, lh, h);
          rects[i] = { x, y: cy, w, h: ch };
          x += w + step;
        }
        y += lh + gap;
      }
    }

    // Content past the stack's box (a `long` state with too many items) is an overflow.
    const over = rects.reduce(
      (m, r) => Math.max(m, r.x + r.w - (inner.x + inner.w), r.y + r.h - (inner.y + inner.h)),
      0,
    );
    if (over > 0.5) {
      laid.overflow = true;
      laid.overflowBy = Math.round(over);
    }

    shown.forEach((item, i) => {
      const r = rects[i];
      if (r) walk(item.node, r, trail, depth + 1, item.props, visible, component, r);
    });
    // Hidden items take no room but stay in the tree (the editor lists them).
    const hidden: Rect = { x: inner.x, y: inner.y, w: 0, h: 0 };
    for (const item of items) {
      if (!shown.includes(item))
        walk(item.node, hidden, trail, depth + 1, item.props, false, component, hidden);
    }
  };

  walk(input.root, screen, undefined, 0, {}, true, undefined);
  return out;
}
