/**
 * The Scene view editor for Phaser games (doc 04 "Edit loop", doc 05 "Scene view"). Dev only:
 * the live link loads it with `import()` in `scene`, `actor` and `layout` modes, so it never
 * ships to players.
 *
 * - Click selects (UI nodes win over the world); the selection is sent to Mosim as `select`.
 * - Tools: hand (Q, or space/middle/right drag) pans, wheel zooms. Unity-style gizmos at the
 *   pivot: move (W) has X/Y arrows (one axis) and an XY square (free), along the world's or the
 *   object's own axes; rotate (E) a ring, with the turned wedge and angle while dragging; scale
 *   (R) X/Y arms ending in boxes and a centre box for both. Dragging the object itself moves it
 *   freely. Rect (T) resizes by edge and corner handles: UI boxes by their rect, world objects by
 *   scale with the opposite edge kept still. Snapping is on (grid, siblings' edges, 15° steps,
 *   0.05 scale steps); hold Shift to turn it off. The value being changed shows by the pointer.
 *   Arrow keys nudge.
 * - Every drag edits the node locally at 60 fps (`runtime.patch`) and streams the same JSON patch
 *   to Mosim at most once per frame, one undo group per gesture. Mosim saves the file.
 * - Objects made by plain game code (doc 25) move, rotate, scale and resize live too; on drop Mosim
 *   rewrites the literals at the line that made them (`code-edit`). In the Game view the editor runs `codeOnly`, turned on
 *   and off by "Edit", and leaves the game's camera alone. The Scene view of a Scenario runs it
 *   `staged` too: everything selects and every tool works as in a scene, and its wheel and pans
 *   move Mosim's stage around the game.
 */
import Phaser from "phaser";
import { overrideList, overrideOps, resolveValue } from "../core/actorOverrides";
import { fileOf } from "../core/content";
import type { Json, JsonObject } from "../core/json";
import { num, obj, pair, quad, scale2, str } from "../core/json";
import type { Rect } from "../core/layout";
import { ANCHOR_PRESETS, anchorOf, uiScale } from "../core/layout";
import type { CodeChange, Link, Tool } from "../core/link";
import type { PatchOp } from "../core/patch";
import { getPointer, pointerSegment } from "../core/patch";
import { propDef } from "../core/props";
import type { CodeTarget, Target, UiTarget, WorldTarget } from "../phaser/pick";
import {
  pick,
  pickAll,
  pointToCanvas,
  shownScenes,
  targets,
  viewOf,
  worldBounds,
} from "../phaser/pick";
import type { MosimGame, MosimScene } from "../phaser/plugin";

export interface EditorHost {
  link: Link;
  /** Re-sends rects (and the tree) after an edit or a camera move. */
  refresh: () => void;
  /** Reports the selected code-made object's properties to Mosim. */
  props?: (id: string | null) => void;
}

export interface EditorOptions {
  /** Game view: only code-made objects, no grid, no camera moves, off until enabled. */
  codeOnly?: boolean;
  /** With `codeOnly`, the Scene view of a Scenario: everything selects, with every scene tool. */
  staged?: boolean;
}

const ACCENT = 0x5b8cff;
const HOVER = 0xffffff;
const GUIDE = 0xff5bd0;
const HANDLE = 7;
const EDGE_SNAP = 6;
const ROT_SNAP = 15;
/** How far (client px) a press may wander and still be a click. */
const CLICK_SLOP = 4;
/** Gizmo colours, as in every engine: X red, Y green, Z (2D rotation) blue, the grabbed one yellow. */
const AXIS_X = 0xff5a6e;
const AXIS_Y = 0x5ad97f;
const AXIS_Z = 0x4f9dff;
const ACTIVE = 0xffd34d;
const CENTRE = 0xe8e4ef;
/** Gizmo arm length in screen (CSS) pixels: the gizmo keeps its size at any zoom. */
const GIZMO = 80;
/** Half the move gizmo's free-move square, as a share of the arm. */
const MOVE_BOX = 0.12;

/** A gizmo part: one axis, the XY plane (move) or both axes (scale), the Z ring (rotate). */
type Axis = "x" | "y" | "xy" | "z";
interface Vec {
  x: number;
  y: number;
}
/** Where the gizmo is: its origin (the pivot), unit X and Y (up) directions, arm length. */
interface GizmoFrame {
  o: Vec;
  ax: Vec;
  ay: Vec;
  len: number;
  /** Canvas px per screen px. */
  k: number;
}

type Handle = [number, number];
const HANDLES: Handle[] = [
  [-1, -1],
  [0, -1],
  [1, -1],
  [-1, 0],
  [1, 0],
  [-1, 1],
  [0, 1],
  [1, 1],
];

interface Drag {
  kind: "move" | "resize" | "rotate" | "scale" | "pan" | "anchor";
  target?: Target;
  handle?: Handle;
  /** The gizmo part grabbed; none = free (dragging the object itself). */
  axis?: Axis;
  /** The gizmo when the drag began (axes stay put while dragging). */
  gizmo?: GizmoFrame;
  start: { x: number; y: number };
  /** The node's JSON when the drag began. */
  node?: JsonObject;
  rect?: Rect;
  group: string;
  file?: string;
  pointer?: string;
  /** A code-made object's transform when the drag began. */
  code?: CodeTransform;
}

/** The parts of a code-made object the gizmos change (Mosim rewrites them in its code). */
interface CodeTransform {
  x: number;
  y: number;
  angle: number;
  scaleX: number;
  scaleY: number;
}
const CODE_KEYS = ["x", "y", "angle", "scaleX", "scaleY"] as const;

function codeTransform(go: Phaser.GameObjects.GameObject): CodeTransform {
  const o = go as unknown as Partial<CodeTransform>;
  return {
    x: o.x ?? 0,
    y: o.y ?? 0,
    // Phaser wraps the angle into ±180° through radians: drop the float noise.
    angle: Number((o.angle ?? 0).toFixed(4)),
    scaleX: o.scaleX ?? 1,
    scaleY: o.scaleY ?? 1,
  };
}

/** Phaser's point lists take plain `{ x, y }` objects. */
const pts = (v: Vec[]) => v as unknown as Phaser.Math.Vector2[];

/**
 * A drag of (`dx`, `dy`) canvas px as a change to the object's `x`/`y`: through its scene's
 * camera zoom, then out of its containers' scale and rotation (a container's part).
 */
function localDelta(go: Phaser.GameObjects.GameObject, dx: number, dy: number): [number, number] {
  const z = go.scene?.cameras?.main?.zoom || 1;
  const wx = dx / z;
  const wy = dy / z;
  const parent = go.parentContainer;
  if (!parent) return [wx, wy];
  const m = parent.getWorldTransformMatrix();
  const a = m.applyInverse(0, 0);
  const b = m.applyInverse(wx, wy);
  return [b.x - a.x, b.y - a.y];
}

/** A number for the readout: whole, or up to two decimals. */
function fmt(v: number): string {
  return String(Math.round(v * 100) / 100);
}

/** Rounds to a step, without float noise (1.2, not 1.2000000000000002). */
function round(v: number, step = 0.5): number {
  return Number((Math.round(v / step) * step).toFixed(6));
}

function snapTo(v: number, step: number): number {
  return step > 0 ? Number((Math.round(v / step) * step).toFixed(6)) : round(v);
}

export class PhaserEditor {
  tool: Tool = "move";
  snap = 8;
  grid = { show: true, size: 64 };
  selected: string | null = null;
  private hover: string | null = null;
  private drag: Drag | null = null;
  /**
   * A press on the selection with more under it: released without moving, it selects the next
   * one behind (back to the front after the last), as in a scene editor (client px).
   */
  private cycle: { x: number; y: number; next: string } | null = null;
  private all: Target[] = [];
  private guides: { x?: number; y?: number } = {};
  private space = false;
  /** Move gizmo axes: the world's or the object's own (rotate and scale are always its own). */
  private axes: "world" | "local" = "world";
  /** The gizmo part under the pointer. */
  private gizmoHover: Axis | null = null;
  /** The live value shown beside the pointer while dragging (`X 120  Y 48`, `45°`). */
  private readout: { text: string; at: Vec } | null = null;
  private label?: Phaser.GameObjects.Text;
  private labelScene?: Phaser.Scene;
  private overlay?: Phaser.GameObjects.Graphics;
  private gridLayer?: Phaser.GameObjects.Graphics;
  private overlayScene?: Phaser.Scene;
  private queued = new Map<string, Map<string, PatchOp>>();
  private queuedGroup = new Map<string, string>();
  private flushQueued = false;
  private readonly game: Phaser.Game;
  private enabled: boolean;
  private readonly codeOnly: boolean;
  /** The Game view's Edit: no grid, hand, rect or camera moves (a Scenario's Scene view has them). */
  private readonly light: boolean;
  /** A Scenario's Scene view: the stage around the game pans and zooms, so wheel and pan go to Mosim. */
  private readonly staged: boolean;

  constructor(
    private readonly g: MosimGame,
    private readonly host: EditorHost,
    options: EditorOptions = {},
  ) {
    this.game = g.phaserGame;
    this.codeOnly = options.codeOnly === true;
    this.staged = this.codeOnly && options.staged === true;
    this.light = this.codeOnly && !this.staged;
    this.enabled = !this.codeOnly;
    if (this.light) this.grid.show = false;
    const canvas = this.game.canvas;
    // The editor owns the pointer: game input (buttons, taps) stays off in edit modes.
    if (this.enabled) this.game.input.enabled = false;
    canvas.addEventListener("pointerdown", this.onDown, true);
    window.addEventListener("pointermove", this.onMove, true);
    window.addEventListener("pointerup", this.onUp, true);
    canvas.addEventListener("wheel", this.onWheel, { passive: false });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    window.addEventListener("keydown", this.onKey);
    window.addEventListener("keyup", (e) => {
      if (e.code === "Space") {
        this.space = false;
        this.updateCursor();
      }
    });
    this.game.events.on(Phaser.Core.Events.POST_STEP, this.frame, this);

    const { link } = host;
    link.on("select", (m) => {
      this.selected = m.id;
    });
    link.on("tool", (m) => {
      this.tool = this.light && (m.tool === "hand" || m.tool === "rect") ? "move" : m.tool;
      this.updateCursor();
      if (m.snap !== undefined) this.snap = Math.max(0, m.snap);
      if (m.space) this.axes = m.space;
    });
    link.on("grid", (m) => {
      if (!this.codeOnly) this.grid = { show: m.show, size: m.size ?? this.grid.size };
    });
    link.on("focus", (m) => this.focus(m.id));
    link.on("drop", (m) => this.dropActor(m.actor, m.x, m.y));
  }

  private get mode() {
    return this.g.runtime.mode.mode;
  }

  /** The camera pans and zooms: always but in a layout filling the page (a screen on the stage does). */
  private get pans(): boolean {
    return !this.codeOnly && (this.mode !== "layout" || !!this.g.runtime.mode.frame);
  }

  /** Turns editing on or off (the Game view's "Edit"); off gives the pointer back to the game. */
  setEnabled(on: boolean): void {
    if (this.enabled === on) return;
    this.enabled = on;
    this.drag = null;
    this.hover = null;
    this.game.input.enabled = !on;
    for (const s of this.g.scenes) if (s.phaserScene.input) s.phaserScene.input.enabled = !on;
    if (!on) {
      this.overlay?.clear();
      this.gridLayer?.clear();
      this.label?.setVisible(false);
    }
    this.updateCursor();
  }

  /** Every target this editor can select (a Scenario's Scene view selects as a scene does). */
  private targets(): Target[] {
    const all = targets(this.g);
    return this.light ? all.filter((t) => t.kind === "code") : all;
  }

  /** The content file this Scene view edits. */
  private editFile(): string | undefined {
    const { mode, scene, id } = this.g.runtime.mode;
    const { content } = this.g.runtime;
    if (mode === "scene" && scene) return fileOf(content, "scene", scene);
    if (mode === "actor" && id) return fileOf(content, "actor", id);
    if (mode === "layout" && id) return fileOf(content, "layout", id);
    return undefined;
  }

  /**
   * The stage scene (the one the editor draws in): the running one, or with the game paused for
   * editing, the topmost scene on screen (a game's first scene may be asleep and hidden).
   */
  private stage(): MosimScene | undefined {
    // A paused game's gizmos go on top of what is shown, never in a scene behind it.
    if (this.codeOnly) {
      const top = shownScenes(this.g).at(-1);
      if (top) return top;
    }
    const running = this.game.scene.getScenes(true)[0];
    for (const s of this.g.scenes) if (s.phaserScene === running) return s;
    return shownScenes(this.g).at(-1) ?? [...this.g.scenes][0];
  }

  private canvasPoint(e: { clientX: number; clientY: number }): { x: number; y: number } {
    const r = this.game.canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) * this.game.scale.width) / (r.width || 1),
      y: ((e.clientY - r.top) * this.game.scale.height) / (r.height || 1),
    };
  }

  private find(id: string | null): Target | undefined {
    return id ? this.all.find((t) => t.id === id) : undefined;
  }

  private select(id: string | null): void {
    if (this.selected === id) return;
    this.selected = id;
    this.host.link.send({ type: "select", id });
    this.host.props?.(id);
  }

  /** The pointer over the canvas (canvas px); null when it is elsewhere. */
  private pointer: Vec | null = null;

  /**
   * The canvas cursor for what a press would do: a grab hand to pan, resize arrows on the rect
   * tool's edges and corners, a pointer on a gizmo part.
   */
  private updateCursor(): void {
    const style = this.game.canvas.style;
    const d = this.drag;
    if (d?.kind === "pan") {
      style.cursor = "grabbing";
      return;
    }
    if (d) return; // A drag keeps the cursor it started with.
    if (!this.enabled) {
      style.cursor = "";
      return;
    }
    if ((this.pans || this.staged) && (this.space || this.tool === "hand")) {
      style.cursor = "grab";
      return;
    }
    const p = this.pointer;
    const sel = p ? this.find(this.selected) : undefined;
    const sizable = sel && (sel.kind !== "code" || !!sel.site);
    const h = p && sel && sizable && this.tool === "rect" && this.handleAt(sel.rect, p);
    if (h) {
      const [hx, hy] = h;
      style.cursor =
        hx === 0 ? "ns-resize" : hy === 0 ? "ew-resize" : hx === hy ? "nwse-resize" : "nesw-resize";
      return;
    }
    style.cursor = this.gizmoHover ? "pointer" : "";
  }

  // --- pointer ---------------------------------------------------------------------------------

  private onDown = (e: PointerEvent): void => {
    if (!this.enabled) return;
    e.preventDefault();
    e.stopPropagation();
    this.game.canvas.setPointerCapture?.(e.pointerId);
    const p = this.canvasPoint(e);
    const group = `drag-${Date.now().toString(36)}`;
    this.cycle = null;
    this.all = this.targets();
    if (e.button === 1 || e.button === 2 || this.space || this.tool === "hand") {
      if (this.pans) this.drag = { kind: "pan", start: p, group };
      else if (this.staged) {
        this.drag = { kind: "pan", start: p, group };
        this.panFrom = { x: e.clientX, y: e.clientY };
      }
      this.updateCursor();
      return;
    }
    const sel = this.find(this.selected);
    if (sel && sel.kind === "ui" && (this.tool === "move" || this.tool === "rect")) {
      const corner = this.anchorAt(sel, p);
      if (corner) {
        this.begin({ kind: "anchor", target: sel, handle: corner, start: p, group });
        return;
      }
    }
    if (sel && this.tool === "rect" && sel.kind === "ui") {
      const h = this.handleAt(sel.rect, p);
      if (h) {
        this.begin({ kind: "resize", target: sel, handle: h, start: p, group });
        return;
      }
    }
    if (sel) {
      const part = this.gizmoHit(sel, p);
      if (part) {
        const kind = this.tool === "rotate" ? "rotate" : this.tool === "scale" ? "scale" : "move";
        this.begin({ kind, axis: part, gizmo: this.gizmo(sel), target: sel, start: p, group });
        return;
      }
    }
    if (sel && (sel.kind === "world" || sel.kind === "code") && this.tool === "rect") {
      const h = this.handleAt(sel.rect, p);
      if (h) {
        // The pivot as the drag began: the box shares out the growth around it.
        const gizmo = this.gizmo(sel);
        this.begin({ kind: "resize", target: sel, handle: h, gizmo, start: p, group });
        return;
      }
    }
    // Everything under the pointer, front to back. A press on the selection keeps it (a drag
    // moves it); released in place, the next one behind is selected.
    const stack = pickAll(this.all, p.x, p.y, this.editFile());
    const at = sel ? stack.findIndex((t) => t.id === sel.id) : -1;
    const next = at >= 0 && stack.length > 1 ? stack[(at + 1) % stack.length] : undefined;
    this.cycle = next ? { x: e.clientX, y: e.clientY, next: next.id } : null;
    if (sel && sel.kind !== "ui" && (this.tool === "rotate" || this.tool === "scale")) {
      // Off the gizmo but on (or near) the object: a free rotate or uniform scale.
      if (this.near(sel.rect, p, 24)) {
        this.begin({ kind: this.tool, gizmo: this.gizmo(sel), target: sel, start: p, group });
        return;
      }
    }
    const hit = at >= 0 ? sel : stack[0];
    this.select(hit?.id ?? null);
    if (hit && (this.tool === "move" || this.tool === "rect")) {
      this.begin({ kind: "move", target: hit, start: p, group });
    }
  };

  private begin(d: Drag): void {
    const t = d.target;
    if (t?.kind === "code") {
      // Only traced objects can be written back; untraced ones can be selected.
      if (!t.site || d.kind === "pan" || d.kind === "anchor") return;
      this.drag = { ...d, rect: { ...t.rect }, code: codeTransform(t.object) };
      return;
    }
    const source = t?.source;
    if (!t || !source) {
      // Repeat-built nodes have no file of their own; selecting them is fine, moving isn't.
      return;
    }
    const json = this.g.runtime.fileJson(source.file);
    const node = obj(getPointer(json, source.pointer));
    if (!node) return;
    this.drag = {
      ...d,
      node: structuredClone(node),
      rect: { ...t.rect },
      file: source.file,
      pointer: source.pointer,
    };
    this.g.runtime.hold(source.file, true);
  }

  private onMove = (e: PointerEvent): void => {
    if (!this.enabled) return;
    const p = this.canvasPoint(e);
    const d = this.drag;
    // Held still, the press is still a click (it may go one deeper); past the slop it's a drag.
    if (this.cycle) {
      if (Math.hypot(e.clientX - this.cycle.x, e.clientY - this.cycle.y) <= CLICK_SLOP) return;
      this.cycle = null;
    }
    if (!d) {
      if (e.target === this.game.canvas) {
        const sel = this.find(this.selected);
        this.gizmoHover = sel ? (this.gizmoHit(sel, p) ?? null) : null;
        const hit = pick(this.all.length ? this.all : this.targets(), p.x, p.y, this.editFile());
        this.hover = this.gizmoHover ? null : (hit?.id ?? null);
        this.pointer = p;
      } else this.pointer = null;
      this.updateCursor();
      return;
    }
    e.preventDefault();
    let dx = p.x - d.start.x;
    let dy = p.y - d.start.y;
    // A grabbed move axis keeps only the part of the drag along it.
    if (d.kind === "move" && d.gizmo && (d.axis === "x" || d.axis === "y")) {
      const dir = d.axis === "x" ? d.gizmo.ax : d.gizmo.ay;
      const along = dx * dir.x + dy * dir.y;
      dx = dir.x * along;
      dy = dir.y * along;
    }
    if (d.kind === "pan" && this.staged) {
      const from = this.panFrom ?? { x: e.clientX, y: e.clientY };
      this.toStage({ pan: [e.clientX - from.x, e.clientY - from.y] });
      this.panFrom = { x: e.clientX, y: e.clientY };
      return;
    }
    if (d.kind === "pan") {
      const cam = this.stage()?.phaserScene.cameras.main;
      if (cam) {
        this.camMoved = true;
        cam.scrollX -= dx / cam.zoom;
        cam.scrollY -= dy / cam.zoom;
      }
      d.start = p;
      return;
    }
    const free = e.shiftKey;
    const t = d.target;
    if (t?.kind === "code" && d.code && d.kind !== "move") {
      const o = t.object as unknown as {
        setAngle: (a: number) => void;
        setScale: (x: number, y: number) => void;
        setPosition: (x: number, y: number) => void;
      };
      const c = d.gizmo?.o ?? this.pivotOf(t);
      if (d.kind === "rotate") {
        const from = d.code.angle;
        const angle = this.turned(d, p, c, from, free);
        o.setAngle(angle);
        this.readout = {
          text: `${fmt(angle)}°  (${angle - from >= 0 ? "+" : ""}${fmt(angle - from)}°)`,
          at: p,
        };
      } else if (d.kind === "scale") {
        const step = free ? 0.01 : 0.05;
        const [rx, ry] = this.stretched(d, p, c, dx, dy);
        const sx = round(d.code.scaleX * rx, step);
        const sy = round(d.code.scaleY * ry, step);
        o.setScale(sx, sy);
        this.readout = { text: `${fmt(sx)} × ${fmt(sy)}`, at: p };
      } else if (d.kind === "resize" && d.handle && d.rect) {
        // The rect tool: drag an edge or corner, the opposite one stays put.
        const { scaleX, scaleY, x, y } = d.code;
        const r = d.rect;
        const [hx, hy] = d.handle;
        const ps = [1, 1];
        for (let k = t.object.parentContainer; k; k = k.parentContainer) {
          ps[0] = (ps[0] as number) * (k.scaleX || 1);
          ps[1] = (ps[1] as number) * (k.scaleY || 1);
        }
        const z = t.object.scene?.cameras?.main?.zoom || 1;
        const step = free ? 0.01 : 0.05;
        const pivot = c;
        const next = [scaleX, scaleY, x, y];
        const axis = (i: 0 | 1, h: number, delta: number, size: number, f: number) => {
          if (h === 0 || size <= 0) return;
          const s = i === 0 ? scaleX : scaleY;
          const grown = Math.max(1, h > 0 ? size + delta : size - delta);
          const sc = round(s * (grown / size), step);
          const real = (size * sc) / s - size;
          next[i] = sc;
          // The pivot slides with the moving edge by its share of the box.
          const shift = h > 0 ? real * f : -real * (1 - f);
          next[i + 2] = round((i === 0 ? x : y) + shift / z / (ps[i] as number));
        };
        axis(0, hx, dx, r.w, r.w > 0 ? (pivot.x - r.x) / r.w : 0.5);
        axis(1, hy, dy, r.h, r.h > 0 ? (pivot.y - r.y) / r.h : 0.5);
        const [sx, sy, nx, ny] = next as [number, number, number, number];
        o.setScale(sx, sy);
        o.setPosition(nx, ny);
        this.readout = { text: `${fmt(sx)} × ${fmt(sy)}`, at: p };
      }
      return;
    }
    if (t?.kind === "code" && d.code) {
      const o = t.object as unknown as { setPosition: (x: number, y: number) => void };
      const snap = free ? 0 : this.snap;
      // The drag in the object's own space: its scene's zoom, then its containers' transforms.
      const [lx, ly] = localDelta(t.object, dx, dy);
      const nx = d.axis === "y" && this.axes === "world" ? d.code.x : snapTo(d.code.x + lx, snap);
      const ny = d.axis === "x" && this.axes === "world" ? d.code.y : snapTo(d.code.y + ly, snap);
      o.setPosition(nx, ny);
      this.readout = { text: `X ${fmt(nx)}  Y ${fmt(ny)}`, at: p };
      return;
    }
    if (!t || t.kind === "code" || !d.node || !d.file || !d.pointer) return;
    const ops =
      t.kind === "ui" ? this.uiOps(t, d, dx, dy, free) : this.worldOps(t, d, p, dx, dy, free);
    if (ops) this.apply(d.file, ops, d.group);
    if (this.readout) this.readout.at = p;
  };

  /** Sends a code-made object's new transform to Mosim, which rewrites its literals. */
  private commitCode(t: CodeTarget, before: CodeTransform, group: string, label = "Move"): void {
    const now = codeTransform(t.object);
    const changes: CodeChange[] = [];
    // Scale goes as a pair: a call without one gets `setScale(x, y)`, which needs both.
    const scaled = now.scaleX !== before.scaleX || now.scaleY !== before.scaleY;
    for (const k of CODE_KEYS) {
      const def = propDef(t.object.type, k);
      const pair = scaled && (k === "scaleX" || k === "scaleY");
      if (def && (pair || now[k] !== before[k]))
        changes.push({ prop: k, before: before[k], after: now[k], code: def.code });
    }
    if (!t.site || changes.length === 0) return;
    this.host.link.send({
      type: "code-edit",
      site: t.site,
      id: t.id,
      changes,
      group,
      label,
    });
    this.host.props?.(t.id);
  }

  private onUp = (e: PointerEvent): void => {
    // A click (not a drag) on the selection goes one deeper.
    const next = this.cycle?.next;
    this.cycle = null;
    this.endDrag(e);
    if (next) {
      this.select(next);
      this.host.refresh();
    }
  };

  private endDrag(e: PointerEvent): void {
    const d = this.drag;
    if (!d) return;
    e.preventDefault();
    this.drag = null;
    this.updateCursor();
    this.guides = {};
    this.readout = null;
    if (d.target?.kind === "code" && d.code) {
      const label =
        d.kind === "rotate"
          ? "Rotate"
          : d.kind === "scale" || d.kind === "resize"
            ? "Scale"
            : "Move";
      this.commitCode(d.target, d.code, d.group, label);
      this.host.refresh();
      return;
    }
    this.flush();
    if (d.file) this.g.runtime.hold(d.file, false);
    this.host.refresh();
  }

  /** Where the last staged pan event was (iframe CSS px). */
  private panFrom: Vec | null = null;

  /** Tells Mosim's stage around the game to pan (iframe CSS px), zoom at a point or frame the selection. */
  private toStage(view: {
    pan?: [number, number];
    zoom?: number;
    at?: [number, number];
    frame?: boolean;
  }): void {
    window.parent.postMessage({ type: "mosim-stage", ...view }, "*");
  }

  private onWheel = (e: WheelEvent): void => {
    if (this.enabled && this.staged) {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || !e.shiftKey)
        this.toStage({ zoom: Math.exp(-e.deltaY * 0.0015), at: [e.clientX, e.clientY] });
      else this.toStage({ pan: [-e.deltaX, -e.deltaY] });
      return;
    }
    if (!this.enabled || !this.pans) return;
    e.preventDefault();
    const cam = this.stage()?.phaserScene.cameras.main;
    if (!cam) return;
    const p = this.canvasPoint(e);
    const hw = cam.width / 2;
    const hh = cam.height / 2;
    const z0 = cam.zoom;
    const z1 = Phaser.Math.Clamp(z0 * Math.exp(-e.deltaY * 0.0015), 0.05, 20);
    this.camMoved = true;
    // Keep the world point under the cursor still.
    const wx = cam.scrollX + hw - hw / z0 + (p.x - cam.x) / z0;
    const wy = cam.scrollY + hh - hh / z0 + (p.y - cam.y) / z0;
    cam.setZoom(z1);
    cam.scrollX = wx - hw + hw / z1 - (p.x - cam.x) / z1;
    cam.scrollY = wy - hh + hh / z1 - (p.y - cam.y) / z1;
  };

  private onKey = (e: KeyboardEvent): void => {
    if (!this.enabled) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "z") {
      e.preventDefault();
      this.host.link.send({ type: "command", name: e.shiftKey ? "redo" : "undo" });
      return;
    }
    if (mod && e.key.toLowerCase() === "y") {
      e.preventDefault();
      this.host.link.send({ type: "command", name: "redo" });
      return;
    }
    if (mod) return;
    if (e.code === "Space") {
      this.space = true;
      this.updateCursor();
      return;
    }
    const tools: Record<string, Tool> = {
      q: "hand",
      w: "move",
      e: "rotate",
      r: "scale",
      t: "rect",
    };
    const key = e.key.toLowerCase();
    const tool = this.light && (key === "q" || key === "t") ? undefined : tools[key];
    if (tool) {
      this.tool = tool;
      this.updateCursor();
      this.host.link.send({ type: "tool", tool });
      return;
    }
    if (e.key === "Escape") this.select(null);
    if (e.key.toLowerCase() === "f" && this.selected) {
      if (this.staged) this.toStage({ frame: true });
      else this.focus(this.selected);
    }
    const arrows: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const step = arrows[e.key];
    if (step) {
      e.preventDefault();
      this.nudge(step[0] * (e.shiftKey ? 10 : 1), step[1] * (e.shiftKey ? 10 : 1));
    }
  };

  /** Moves the selection by design (UI) or world pixels, as one undo step per key burst. */
  private nudge(dx: number, dy: number): void {
    this.all = this.targets();
    const t = this.find(this.selected);
    if (t?.kind === "code") {
      if (!t.site) return;
      const o = t.object as unknown as {
        x: number;
        y: number;
        setPosition: (x: number, y: number) => void;
      };
      const before = codeTransform(t.object);
      o.setPosition(o.x + dx, o.y + dy);
      this.commitCode(t, before, `nudge-${t.id}`);
      this.host.refresh();
      return;
    }
    if (!t?.source) return;
    const node = obj(getPointer(this.g.runtime.fileJson(t.source.file), t.source.pointer));
    if (!node) return;
    const d: Drag = {
      kind: "move",
      target: t,
      start: { x: 0, y: 0 },
      node,
      rect: t.rect,
      group: `nudge-${t.id}`,
      file: t.source.file,
      pointer: t.source.pointer,
    };
    const ops =
      t.kind === "ui"
        ? this.uiOps(t, d, dx * t.layout.scale, dy * t.layout.scale, true)
        : this.worldOps(t, d, { x: 0, y: 0 }, dx * this.zoom(), dy * this.zoom(), true);
    if (ops) {
      this.apply(t.source.file, ops, d.group);
      this.flush();
      this.host.refresh();
    }
  }

  private zoom(): number {
    return this.stage()?.phaserScene.cameras.main.zoom ?? 1;
  }

  // --- edits -----------------------------------------------------------------------------------

  /** Applies ops locally now and queues them for Mosim (one message per file per frame). */
  private apply(file: string, ops: PatchOp[], group: string): void {
    this.g.runtime.patch(file, ops, { force: true });
    let q = this.queued.get(file);
    if (!q) {
      q = new Map();
      this.queued.set(file, q);
    }
    // Ops set whole values, so only the newest per path matters.
    for (const op of ops) q.set(op.path, op);
    this.queuedGroup.set(file, group);
    if (!this.flushQueued) {
      this.flushQueued = true;
      requestAnimationFrame(() => this.flush());
    }
  }

  private flush(): void {
    this.flushQueued = false;
    for (const [file, q] of this.queued) {
      const group = this.queuedGroup.get(file);
      this.host.link.send({
        type: "patch",
        file,
        ops: [...q.values()],
        ...(group ? { group } : {}),
      });
    }
    this.queued.clear();
    this.queuedGroup.clear();
  }

  private uiOps(t: UiTarget, d: Drag, dxc: number, dyc: number, free: boolean): PatchOp[] {
    if (d.kind === "anchor") return this.anchorOps(t, d, dxc, dyc, free);
    const node = d.node as JsonObject;
    const s = t.layout.scale || 1;
    let dx = dxc / s;
    let dy = dyc / s;
    const rectJ: JsonObject = structuredClone(obj(node.rect) ?? {});
    const [ax0, ay0, ax1, ay1] = anchorOf(obj(node.rect));
    const stretch = [ax1 !== ax0, ay1 !== ay0];
    const start = d.rect as Rect;
    const inset = [...(quad(rectJ.inset) ?? [0, 0, 0, 0])] as [number, number, number, number];
    const offset = [...(pair(rectJ.offset) ?? [0, 0])] as [number, number];
    const pivot = pair(rectJ.pivot) ?? [(ax0 + ax1) / 2, (ay0 + ay1) / 2];
    const snap = free ? 0 : this.snap;

    if (d.kind === "move") {
      // Snap the moved box's edges to its siblings' edges (canvas px), else to the grid.
      const edge = free || d.axis ? {} : this.edgeSnap(t, start, dxc, dyc);
      this.guides = edge.guides ?? {};
      if (edge.dx !== undefined) dx = (dxc + edge.dx) / s;
      if (edge.dy !== undefined) dy = (dyc + edge.dy) / s;
      const gx = edge.dx === undefined ? snap : 0;
      const gy = edge.dy === undefined ? snap : 0;
      if (stretch[0]) {
        const l = snapTo(inset[3] + dx, gx);
        inset[1] -= l - inset[3];
        inset[3] = l;
      } else offset[0] = snapTo(offset[0] + dx, gx);
      if (stretch[1]) {
        const top = snapTo(inset[0] + dy, gy);
        inset[2] -= top - inset[0];
        inset[0] = top;
      } else offset[1] = snapTo(offset[1] + dy, gy);
    } else if (d.kind === "resize" && d.handle) {
      const [hx, hy] = d.handle;
      const size = [...(pair(rectJ.size) ?? [start.w / s, start.h / s])] as [number, number];
      const axis = (i: 0 | 1, h: number, delta: number) => {
        if (h === 0) return;
        const v = snap > 0 ? snapTo(delta, snap) : round(delta);
        if (stretch[i]) {
          // inset is [t, r, b, l]: x uses l (3) and r (1), y uses t (0) and b (2).
          if (h < 0) inset[i === 0 ? 3 : 0] += v;
          else inset[i === 0 ? 1 : 2] -= v;
          return;
        }
        const startSize = i === 0 ? start.w / s : start.h / s;
        const p = pivot[i] as number;
        if (h < 0) {
          size[i] = Math.max(1, startSize - v);
          offset[i] += v * (1 - p);
        } else {
          size[i] = Math.max(1, startSize + v);
          offset[i] += v * p;
        }
      };
      axis(0, hx, dx);
      axis(1, hy, dy);
      if (!stretch[0] || !stretch[1]) rectJ.size = size.map((v) => round(v)) as Json;
    }
    if (d.kind === "move") {
      // A grabbed axis keeps the other one where it was (no grid snap pulling it).
      const before = pair(obj(node.rect)?.offset) ?? [0, 0];
      if (d.axis === "x") offset[1] = before[1];
      if (d.axis === "y") offset[0] = before[0];
      this.readout = { text: `X ${fmt(offset[0])}  Y ${fmt(offset[1])}`, at: d.start };
    } else if (d.kind === "resize") {
      const sz = pair(rectJ.size);
      if (sz) this.readout = { text: `W ${fmt(sz[0])}  H ${fmt(sz[1])}`, at: d.start };
    }
    if (!stretch[0] || !stretch[1]) rectJ.offset = offset.map((v) => round(v)) as Json;
    if (stretch[0] || stretch[1] || rectJ.inset !== undefined)
      rectJ.inset = inset.map((v) => round(v)) as Json;
    if (rectJ.anchor === undefined && obj(node.rect) === undefined) rectJ.anchor = "stretch";
    return [{ op: "add", path: `${d.pointer}/rect`, value: rectJ }];
  }

  /** The parent's screen rect of a UI target (the canvas for top-level nodes). */
  private parentRect(t: UiTarget): Rect | undefined {
    const me = t.layout.laidOut().find((n) => n.trail === t.trail);
    if (!me) return undefined;
    return me.parent ? t.layout.screenRect(me.parent) : t.layout.frameRect();
  }

  /** Which anchor triangle (as its corner `[sx, sy]`) is under `p`, if any. */
  private anchorAt(t: UiTarget, p: { x: number; y: number }): Handle | undefined {
    const me = t.layout.laidOut().find((n) => n.trail === t.trail);
    const parent = this.parentRect(t);
    if (!me || !parent) return undefined;
    const [ax0, ay0, ax1, ay1] = anchorOf(obj(me.node.rect));
    const corners: [number, number, number, number][] = [
      [ax0, ay0, -1, -1],
      [ax1, ay0, 1, -1],
      [ax0, ay1, -1, 1],
      [ax1, ay1, 1, 1],
    ];
    for (const [ax, ay, sx, sy] of corners) {
      const x = parent.x + parent.w * ax;
      const y = parent.y + parent.h * ay;
      // The triangle spans 9 px from its tip, outward; allow 3 px around it.
      const inX = sx < 0 ? p.x <= x + 3 && p.x >= x - 12 : p.x >= x - 3 && p.x <= x + 12;
      const inY = sy < 0 ? p.y <= y + 3 && p.y >= y - 12 : p.y >= y - 3 && p.y <= y + 12;
      if (inX && inY) return [sx, sy];
    }
    return undefined;
  }

  /**
   * Dragging an anchor triangle (Unity-style): moves that anchor corner inside the parent
   * (snapping to 5% steps and the parent's edges and centre unless Shift is held; a point
   * anchor moves as one) and rewrites offset/size/inset so the node stays where it is.
   */
  private anchorOps(t: UiTarget, d: Drag, dxc: number, dyc: number, free: boolean): PatchOp[] {
    const node = d.node as JsonObject;
    const parent = this.parentRect(t);
    const start = d.rect;
    if (!parent || !start || !d.handle || parent.w <= 0 || parent.h <= 0) return [];
    const [sx, sy] = d.handle;
    const a = [...anchorOf(obj(node.rect))] as [number, number, number, number];
    const px = d.start.x + dxc;
    const py = d.start.y + dyc;
    const snapF = (v: number) => {
      const c = Math.min(1, Math.max(0, v));
      if (free) return Math.round(c * 1000) / 1000;
      for (const k of [0, 0.5, 1]) if (Math.abs(c - k) < 0.03) return k;
      return Math.round(c * 20) / 20;
    };
    const fx = snapF((px - parent.x) / parent.w);
    const fy = snapF((py - parent.y) / parent.h);
    if (a[0] === a[2]) {
      a[0] = fx;
      a[2] = fx;
    } else if (sx < 0) a[0] = Math.min(fx, a[2]);
    else a[2] = Math.max(fx, a[0]);
    if (a[1] === a[3]) {
      a[1] = fy;
      a[3] = fy;
    } else if (sy < 0) a[1] = Math.min(fy, a[3]);
    else a[3] = Math.max(fy, a[1]);

    // Keep the node in place: the same maths as the inspector's anchor picker.
    const s = t.layout.scale || 1;
    const P = { x: parent.x / s, y: parent.y / s, w: parent.w / s, h: parent.h / s };
    const R = { x: start.x / s, y: start.y / s, w: start.w / s, h: start.h / s };
    const rectJ: JsonObject = structuredClone(obj(node.rect) ?? {});
    const preset = Object.entries(ANCHOR_PRESETS).find(([, v]) => v.every((x, i) => x === a[i]));
    rectJ.anchor = preset ? preset[0] : (a as unknown as Json);
    const stretch = [a[2] !== a[0], a[3] !== a[1]];
    const pivot = pair(rectJ.pivot) ?? [(a[0] + a[2]) / 2, (a[1] + a[3]) / 2];
    const pos = [R.x, R.y];
    const size = [R.w, R.h];
    const pp = [P.x, P.y];
    const ps = [P.w, P.h];
    const offset: [number, number] = [0, 0];
    const inset: [number, number, number, number] = [0, 0, 0, 0];
    for (const i of [0, 1] as const) {
      const lo = (pp[i] as number) + (ps[i] as number) * (a[i] as number);
      const hi = (pp[i] as number) + (ps[i] as number) * (a[i + 2] as number);
      if (stretch[i]) {
        inset[i === 0 ? 3 : 0] = round((pos[i] as number) - lo);
        inset[i === 0 ? 1 : 2] = round(hi - (pos[i] as number) - (size[i] as number));
      } else {
        offset[i] = round((pos[i] as number) - lo + (pivot[i] as number) * (size[i] as number));
      }
    }
    if (!stretch[0] || !stretch[1]) {
      rectJ.offset = offset as unknown as Json;
      rectJ.size = [round(R.w), round(R.h)] as unknown as Json;
    } else {
      delete rectJ.offset;
      delete rectJ.size;
    }
    if (stretch[0] || stretch[1]) rectJ.inset = inset as unknown as Json;
    else delete rectJ.inset;
    return [{ op: "add", path: `${d.pointer}/rect`, value: rectJ }];
  }

  /** Nearest sibling-edge snap for a box moved by (dx, dy) canvas px. */
  private edgeSnap(
    t: UiTarget,
    start: Rect,
    dx: number,
    dy: number,
  ): { dx?: number; dy?: number; guides?: { x?: number; y?: number } } {
    const laid = t.layout.laidOut();
    const me = laid.find((n) => n.trail === t.trail);
    if (!me) return {};
    const sibs = laid
      .filter((n) => n.parent === me.parent && n.trail !== me.trail && n.visible)
      .flatMap((n) => {
        const parentRect = n.parent ? t.layout.screenRect(n.parent) : undefined;
        const r = t.layout.screenRect(n.trail);
        return r ? [r, ...(parentRect ? [parentRect] : [])] : [];
      });
    const moved = { x: start.x + dx, y: start.y + dy, w: start.w, h: start.h };
    const best = (mine: number[], theirs: number[]) => {
      let out: { d: number; at: number } | undefined;
      for (const a of mine)
        for (const b of theirs) {
          const diff = b - a;
          if (Math.abs(diff) <= EDGE_SNAP && (!out || Math.abs(diff) < Math.abs(out.d)))
            out = { d: diff, at: b };
        }
      return out;
    };
    const xs = sibs.flatMap((r) => [r.x, r.x + r.w / 2, r.x + r.w]);
    const ys = sibs.flatMap((r) => [r.y, r.y + r.h / 2, r.y + r.h]);
    const bx = best([moved.x, moved.x + moved.w / 2, moved.x + moved.w], xs);
    const by = best([moved.y, moved.y + moved.h / 2, moved.y + moved.h], ys);
    return {
      ...(bx ? { dx: dx + bx.d - dx } : {}),
      ...(by ? { dy: dy + by.d - dy } : {}),
      guides: { ...(bx ? { x: bx.at } : {}), ...(by ? { y: by.at } : {}) },
    };
  }

  private worldOps(
    t: WorldTarget,
    d: Drag,
    p: { x: number; y: number },
    dxc: number,
    dyc: number,
    free: boolean,
  ): PatchOp[] | undefined {
    const node = d.node as JsonObject;
    const tr: JsonObject = structuredClone(obj(node.transform) ?? {});
    // An instance with overrides shows its actor's values where it sets none: start from those.
    if (str(node.actor) && overrideList(node)) {
      const content = this.g.runtime.content;
      const lookup = (ref: string) =>
        obj(
          (ref.startsWith("kit/") ? content.components[ref.slice(4)] : content.actors[ref])?.root,
        );
      for (const k of ["pos", "rot", "scale"]) {
        const v = resolveValue(node, k, lookup);
        if (v !== undefined) tr[k] = structuredClone(v);
      }
    }
    const zoom = this.zoom();
    // Moves happen in the parent's space: undo its scale.
    let ps = [1, 1];
    for (let c = t.holder.parentContainer; c; c = c.parentContainer)
      ps = [(ps[0] as number) * (c.scaleX || 1), (ps[1] as number) * (c.scaleY || 1)];
    const r = d.rect as Rect;
    const g = d.gizmo;
    const cx = g ? g.o.x : r.x + r.w / 2;
    const cy = g ? g.o.y : r.y + r.h / 2;
    const toParent = (v: number, i: 0 | 1) => v / zoom / (ps[i] as number);
    if (d.kind === "move") {
      const pos = pair(tr.pos) ?? [0, 0];
      // Snapping per component would pull a local-axis drag off its axis.
      const snap = free || (d.axis && d.axis !== "xy" && this.axes === "local") ? 0 : this.snap;
      const x =
        d.axis === "y" && this.axes === "world" ? pos[0] : snapTo(pos[0] + toParent(dxc, 0), snap);
      const y =
        d.axis === "x" && this.axes === "world" ? pos[1] : snapTo(pos[1] + toParent(dyc, 1), snap);
      tr.pos = [x, y];
      this.readout = { text: `X ${fmt(x)}  Y ${fmt(y)}`, at: p };
    } else if (d.kind === "rotate") {
      const from = num(tr.rot) ?? 0;
      const rot = this.turned(d, p, { x: cx, y: cy }, from, free);
      tr.rot = rot;
      this.readout = {
        text: `${fmt(rot)}°  (${rot - from >= 0 ? "+" : ""}${fmt(rot - from)}°)`,
        at: p,
      };
    } else if (d.kind === "scale") {
      const s = scale2(tr.scale) ?? [1, 1];
      const step = free ? 0.01 : 0.05;
      const [rx, ry] = this.stretched(d, p, { x: cx, y: cy }, dxc, dyc);
      const next: [number, number] = [round(s[0] * rx, step), round(s[1] * ry, step)];
      tr.scale = next;
      this.readout = { text: `${fmt(next[0])} × ${fmt(next[1])}`, at: p };
    } else if (d.kind === "resize" && d.handle) {
      // The rect tool on a world object: drag an edge or corner, the opposite one stays put.
      const [hx, hy] = d.handle;
      const s = scale2(tr.scale) ?? [1, 1];
      const pos = pair(tr.pos) ?? [0, 0];
      const pivot = { x: cx, y: cy };
      const fx = r.w > 0 ? (pivot.x - r.x) / r.w : 0.5;
      const fy = r.h > 0 ? (pivot.y - r.y) / r.h : 0.5;
      const nextScale: [number, number] = [s[0], s[1]];
      const nextPos: [number, number] = [pos[0], pos[1]];
      const step = free ? 0.01 : 0.05;
      const axis = (i: 0 | 1, h: number, delta: number, size: number, f: number) => {
        if (h === 0 || size <= 0) return;
        const grown = Math.max(1, h > 0 ? size + delta : size - delta);
        const sc = round((s[i] as number) * (grown / size), step);
        const real = (size * sc) / (s[i] as number) - size;
        nextScale[i] = sc;
        // The pivot slides with the moving edge by its share of the box.
        const shift = h > 0 ? real * f : -real * (1 - f);
        nextPos[i] = round((pos[i] as number) + toParent(shift, i));
      };
      axis(0, hx, dxc, r.w, fx);
      axis(1, hy, dyc, r.h, fy);
      tr.scale = nextScale;
      tr.pos = nextPos;
      this.readout = { text: `${fmt(nextScale[0])} × ${fmt(nextScale[1])}`, at: p };
    } else return undefined;
    // On an actor instance the tool's value becomes the instance's own (doc 25 C2).
    const keys =
      d.kind === "move"
        ? ["pos"]
        : d.kind === "rotate"
          ? ["rot"]
          : d.kind === "resize"
            ? ["scale", "pos"]
            : ["scale"];
    const own = str(node.actor) && d.pointer ? overrideOps(d.pointer, node, keys) : [];
    return [...own, { op: "add", path: `${d.pointer}/transform`, value: tr }];
  }

  /** A rotate drag's new angle (degrees) around `c`, snapped to 15° unless `free`. */
  private turned(d: Drag, p: Vec, c: Vec, from: number, free: boolean): number {
    const a0 = Math.atan2(d.start.y - c.y, d.start.x - c.x);
    const a1 = Math.atan2(p.y - c.y, p.x - c.x);
    // Unwrapped, so a drag past ±180° keeps turning the same way.
    let delta = Phaser.Math.RadToDeg(a1 - a0);
    delta -= 360 * Math.round(delta / 360);
    return free ? round(from + delta, 0.1) : snapTo(from + delta, ROT_SNAP);
  }

  /** A scale drag's X and Y ratios: one gizmo arm, the centre box, or free around `c`. */
  private stretched(d: Drag, p: Vec, c: Vec, dx: number, dy: number): [number, number] {
    const g = d.gizmo;
    if (g && (d.axis === "x" || d.axis === "y")) {
      const dir = d.axis === "x" ? g.ax : g.ay;
      const ratio = Math.max(0.01, 1 + (dx * dir.x + dy * dir.y) / g.len);
      return d.axis === "x" ? [ratio, 1] : [1, ratio];
    }
    if (g && d.axis === "xy") {
      // The centre box: right or up grows both.
      const ratio = Math.max(0.01, 1 + (dx - dy) / (g.len * 1.5));
      return [ratio, ratio];
    }
    const d0 = Math.hypot(d.start.x - c.x, d.start.y - c.y) || 1;
    const ratio = Math.hypot(p.x - c.x, p.y - c.y) / d0;
    return [ratio, ratio];
  }

  /** Adds an actor instance where it was dropped (drag from Mosim's content browser). */
  private dropActor(actor: string, x: number, y: number): void {
    const { mode, scene, id } = this.g.runtime.mode;
    const name = actor
      .replace(/^kit\//, "")
      .replace(/(^|[-_.])(\w)/g, (_, _s, c: string) => c.toUpperCase());
    if (mode === "layout" && id) {
      const t = this.all.find((a) => a.kind === "ui") as UiTarget | undefined;
      const s = t?.layout.scale ?? 1;
      const o = t?.layout.frameRect() ?? { x: 0, y: 0 };
      const node: JsonObject = {
        name,
        actor,
        rect: { anchor: "top-left", offset: [round((x - o.x) / s), round((y - o.y) / s)] },
      };
      this.addChild(fileOf(this.g.runtime.content, "layout", id), "/root", node);
      return;
    }
    const cam = this.stage()?.phaserScene.cameras.main;
    if (!cam) return;
    const hw = cam.width / 2;
    const hh = cam.height / 2;
    let wx = cam.scrollX + hw - hw / cam.zoom + (x - cam.x) / cam.zoom;
    let wy = cam.scrollY + hh - hh / cam.zoom + (y - cam.y) / cam.zoom;
    if (mode === "scene" && scene) {
      const file = this.g.runtime.content.scenes[scene];
      const layers = Array.isArray(file?.layers) ? file.layers.map(String) : [];
      const node: JsonObject = {
        name,
        actor,
        ...(layers.includes("world") ? { layer: "world" } : {}),
        transform: { pos: [snapTo(wx, this.snap), snapTo(wy, this.snap)] },
      };
      this.addChild(`scenes/${scene}.scene.json`, "/root", node);
    } else if (mode === "actor" && id) {
      const root = this.stage()?.builtActors()[0];
      if (root?.parentContainer) {
        wx -= root.parentContainer.x;
        wy -= root.parentContainer.y;
      }
      const node: JsonObject = { name, actor, transform: { pos: [round(wx), round(wy)] } };
      this.addChild(fileOf(this.g.runtime.content, "actor", id), "/root", node);
    }
  }

  private addChild(file: string, parent: string, node: JsonObject): void {
    const json = this.g.runtime.fileJson(file);
    const p = obj(getPointer(json, parent));
    if (!p) return;
    const ops: PatchOp[] = Array.isArray(p.children)
      ? [{ op: "add", path: `${parent}/children/-`, value: node }]
      : [{ op: "add", path: `${parent}/children`, value: [node] }];
    const index = Array.isArray(p.children) ? p.children.length : 0;
    this.apply(file, ops, `drop-${Date.now().toString(36)}`);
    this.flush();
    const pointer = `${parent}/children/${pointerSegment(index)}`;
    // Select the new node once it's built.
    requestAnimationFrame(() => {
      this.all = targets(this.g);
      const hit = this.all.find(
        (t) => t.kind !== "code" && t.source?.file === file && t.source.pointer === pointer,
      );
      if (hit) this.select(hit.id);
      this.host.refresh();
    });
  }

  /** Centres the editor camera on a node (F). */
  private focus(id: string): void {
    if (this.codeOnly) return;
    this.all = targets(this.g);
    const t = this.find(id);
    const cam = this.stage()?.phaserScene.cameras.main;
    if (t?.kind !== "world" || !cam) return;
    const b = worldBounds(t.holder);
    if (!b) return;
    const fit = Math.min(cam.width / (b.w * 1.6 || 1), cam.height / (b.h * 1.6 || 1));
    cam.setZoom(Phaser.Math.Clamp(fit, 0.05, 8));
    cam.centerOn(b.x + b.w / 2, b.y + b.h / 2);
    this.camMoved = true;
  }

  /**
   * Frames the device's screen when it's outlined, else the whole scene (every world object), with
   * a small margin. Runs once a scene's objects are built, and again on resize until the camera is panned, zoomed or focused.
   */
  private frameScene(): void {
    const shown = this.screenRect();
    if (this.codeOnly || (this.mode !== "scene" && !shown)) return;
    const { scene, id: item } = this.g.runtime.mode;
    const id = `${this.mode}:${this.mode === "scene" ? scene : item}`;
    const size = `${this.game.scale.width}x${this.game.scale.height}`;
    const fresh = id !== this.framedScene;
    if (!fresh && (this.camMoved || size === this.framedSize)) return;
    const cam = this.stage()?.phaserScene.cameras.main;
    if (!cam) return;
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    let x1 = Number.NEGATIVE_INFINITY;
    let y1 = Number.NEGATIVE_INFINITY;
    // With the device's screen outlined, the view fits that screen (what the player sees).
    if (shown) [x0, y0, x1, y1] = [shown.x, shown.y, shown.x + shown.w, shown.y + shown.h];
    // World nodes, and a scene file's code-made objects (doc 29).
    for (const t of shown ? [] : this.all) {
      const held = t.kind === "world" ? t.holder : t.kind === "code" ? t.object : undefined;
      if (!held) continue;
      const b = worldBounds(held);
      if (!b) continue;
      x0 = Math.min(x0, b.x);
      y0 = Math.min(y0, b.y);
      x1 = Math.max(x1, b.x + b.w);
      y1 = Math.max(y1, b.y + b.h);
    }
    // Nothing built yet: try again next frame.
    if (!Number.isFinite(x0)) return;
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    const fit = Math.min(cam.width / (w * 1.1), cam.height / (h * 1.1));
    cam.setZoom(Phaser.Math.Clamp(fit, 0.05, 8));
    cam.centerOn(x0 + w / 2, y0 + h / 2);
    if (fresh) this.camMoved = false;
    this.framedScene = id;
    this.framedSize = size;
  }

  /**
   * What the player sees on the Play device (`frame=w,h`), in world px. A screen is the device's
   * area at the world origin; a scene's (or an actor's, the design's) camera view is fitted to
   * the device as the game does (`loadScene`), centred on it.
   */
  private screenRect(): Rect | undefined {
    const { mode, scene, frame } = this.g.runtime.mode;
    if (!frame) return undefined;
    if (mode === "layout") return { x: 0, y: 0, w: frame[0], h: frame[1] };
    if (mode !== "scene" && mode !== "actor") return undefined;
    const { content } = this.g.runtime;
    const camera = mode === "scene" && scene ? obj(content.scenes[scene]?.camera) : undefined;
    const [vw, vh] = pair(camera?.size) ?? [content.design.width, content.design.height];
    const z = uiScale({ width: vw, height: vh, match: content.design.match }, frame[0], frame[1]);
    const w = frame[0] / z;
    const h = frame[1] / z;
    return { x: vw / 2 - w / 2, y: vh / 2 - h / 2, w, h };
  }

  private framedScene: string | null = null;
  private framedSize = "";
  /** The user moved the editor camera since the scene was framed: resizes leave it alone. */
  private camMoved = false;

  // --- drawing ---------------------------------------------------------------------------------

  private handleAt(r: Rect, p: { x: number; y: number }): Handle | undefined {
    for (const h of HANDLES) {
      const hx = r.x + ((h[0] + 1) / 2) * r.w;
      const hy = r.y + ((h[1] + 1) / 2) * r.h;
      if (Math.abs(p.x - hx) <= HANDLE + 2 && Math.abs(p.y - hy) <= HANDLE + 2) return h;
    }
    return undefined;
  }

  private near(r: Rect, p: { x: number; y: number }, pad: number): boolean {
    return p.x >= r.x - pad && p.y >= r.y - pad && p.x <= r.x + r.w + pad && p.y <= r.y + r.h + pad;
  }

  private ensureGraphics(): Phaser.GameObjects.Graphics | undefined {
    const stage = this.stage();
    if (!stage?.ui) return undefined;
    const scene = stage.phaserScene;
    if (this.overlayScene !== scene || !this.overlay?.active) {
      this.overlayScene = scene;
      this.overlay = stage.ui.overlay(() => scene.add.graphics());
      this.overlay.setDepth(1e9).setData("mosim:editor", true).setScrollFactor(0);
      if (this.pans) {
        this.gridLayer = scene.add.graphics().setDepth(-1e9).setData("mosim:editor", true);
      }
    }
    return this.overlay;
  }

  private frame(): void {
    if (!this.enabled) return;
    const gfx = this.ensureGraphics();
    if (!gfx) return;
    for (const s of this.g.scenes) if (s.phaserScene.input) s.phaserScene.input.enabled = false;
    const cam = this.overlayScene?.cameras.main;
    const camKey = cam ? `${cam.scrollX},${cam.scrollY},${cam.zoom}` : "";
    if (camKey !== this.lastCam) {
      this.lastCam = camKey;
      this.host.refresh();
    }
    this.all = this.targets();
    this.frameScene();
    gfx.clear();
    this.drawGrid();
    const hover = this.hover !== this.selected ? this.find(this.hover) : undefined;
    if (hover) {
      gfx.lineStyle(1, HOVER, 0.5);
      gfx.strokeRect(hover.rect.x, hover.rect.y, hover.rect.w, hover.rect.h);
    }
    const sel = this.find(this.selected);
    if (sel) this.drawSelection(gfx, sel);
    gfx.lineStyle(1, GUIDE, 0.9);
    const { width, height } = this.game.scale;
    if (this.guides.x !== undefined) gfx.lineBetween(this.guides.x, 0, this.guides.x, height);
    if (this.guides.y !== undefined) gfx.lineBetween(0, this.guides.y, width, this.guides.y);
    this.drawReadout();
  }

  private lastCam = "";

  // --- gizmos --------------------------------------------------------------------------------

  /** The object's pivot (its origin) in canvas px; a UI box's centre. */
  private pivotOf(t: Target): Vec {
    const go = t.kind === "world" ? t.holder : t.kind === "code" ? t.object : undefined;
    const tf = go as unknown as
      | { getWorldTransformMatrix?: () => Phaser.GameObjects.Components.TransformMatrix }
      | undefined;
    const cam = go?.scene?.cameras?.main;
    if (tf?.getWorldTransformMatrix && cam) {
      const m = tf.getWorldTransformMatrix();
      return pointToCanvas(cam, m.tx, m.ty);
    }
    return { x: t.rect.x + t.rect.w / 2, y: t.rect.y + t.rect.h / 2 };
  }

  /** The object's rotation on screen (radians), from its world transform. */
  private rotationOf(t: Target): number {
    const go = t.kind === "world" ? t.holder : t.kind === "code" ? t.object : undefined;
    const tf = go as unknown as
      | { getWorldTransformMatrix?: () => Phaser.GameObjects.Components.TransformMatrix }
      | undefined;
    return tf?.getWorldTransformMatrix ? tf.getWorldTransformMatrix().rotation : 0;
  }

  /** The gizmo for a target: move axes follow World/Local; scale always uses the object's own. */
  private gizmo(t: Target): GizmoFrame {
    const shown = this.game.canvas.getBoundingClientRect().width || this.game.scale.width;
    const k = this.game.scale.width / shown;
    const local = this.tool === "scale" || this.tool === "rotate" || this.axes === "local";
    const a = t.kind === "ui" || !local ? 0 : this.rotationOf(t);
    return {
      o: this.pivotOf(t),
      ax: { x: Math.cos(a), y: Math.sin(a) },
      ay: { x: Math.sin(a), y: -Math.cos(a) },
      len: GIZMO * k,
      k,
    };
  }

  /** Which gizmo part is under `p` for the current tool, if any. */
  private gizmoHit(t: Target, p: Vec): Axis | undefined {
    const tool = this.tool;
    if (tool !== "move" && tool !== "rotate" && tool !== "scale") return undefined;
    if (t.kind === "ui" && tool !== "move") return undefined;
    if (t.kind === "code" && !t.site) return undefined;
    const g = this.gizmo(t);
    const tol = 7 * g.k;
    const rx = p.x - g.o.x;
    const ry = p.y - g.o.y;
    const along = (d: Vec) => rx * d.x + ry * d.y;
    const across = (d: Vec) => Math.abs(rx * d.y - ry * d.x);
    if (tool === "rotate") {
      const r = Math.hypot(rx, ry);
      return Math.abs(r - g.len) <= tol * 1.4 ? "z" : undefined;
    }
    const u = along(g.ax);
    const v = along(g.ay);
    if (tool === "move") {
      const half = g.len * MOVE_BOX;
      if (Math.abs(u) <= half && Math.abs(v) <= half) return "xy";
    }
    if (Math.abs(u) <= 8 * g.k && Math.abs(v) <= 8 * g.k) return "xy";
    if (across(g.ax) <= tol && u > 0 && u <= g.len + 8 * g.k) return "x";
    if (across(g.ay) <= tol && v > 0 && v <= g.len + 8 * g.k) return "y";
    return undefined;
  }

  private drawSelection(gfx: Phaser.GameObjects.Graphics, t: Target): void {
    const r = t.rect;
    const d = this.drag;
    const busy = !!d && d.target?.id === t.id;
    gfx.lineStyle(1.5, ACCENT, busy ? 0.5 : 0.9);
    gfx.strokeRect(r.x, r.y, r.w, r.h);
    if (this.tool === "rect") {
      gfx.fillStyle(0xffffff, 1);
      gfx.lineStyle(1.5, ACCENT, 1);
      for (const [hx, hy] of HANDLES) {
        const x = r.x + ((hx + 1) / 2) * r.w;
        const y = r.y + ((hy + 1) / 2) * r.h;
        gfx.fillRect(x - HANDLE / 2, y - HANDLE / 2, HANDLE, HANDLE);
        gfx.strokeRect(x - HANDLE / 2, y - HANDLE / 2, HANDLE, HANDLE);
      }
      if (t.kind === "ui") this.drawAnchors(gfx, t);
      const c = this.pivotOf(t);
      gfx.lineStyle(1.5, ACCENT, 1);
      gfx.strokeCircle(c.x, c.y, 4);
      return;
    }
    if (this.tool === "hand") return;
    if (t.kind === "code" && !t.site) return;
    if (t.kind === "ui" && this.tool !== "move") return;
    const g =
      busy && d?.gizmo ? { ...this.gizmo(t), ax: d.gizmo.ax, ay: d.gizmo.ay } : this.gizmo(t);
    const on = (a: Axis) => (busy ? d?.axis === a : this.gizmoHover === a);
    if (this.tool === "rotate") this.drawRotate(gfx, g, on("z"), busy ? d : null);
    else if (this.tool === "scale") this.drawScale(gfx, g, on);
    else this.drawMove(gfx, g, on);
  }

  /** Move: X and Y arrows from the pivot and the free-move square centred on it. */
  private drawMove(
    gfx: Phaser.GameObjects.Graphics,
    g: GizmoFrame,
    on: (a: Axis) => boolean,
  ): void {
    const { o, ax, ay, len, k } = g;
    const q = len * MOVE_BOX;
    const corner = (u: number, v: number) => ({
      x: o.x + ax.x * u + ay.x * v,
      y: o.y + ax.y * u + ay.y * v,
    });
    const sq = [corner(-q, -q), corner(q, -q), corner(q, q), corner(-q, q)];
    this.arrow(gfx, o, ax, len, on("x") ? ACTIVE : AXIS_X, k, "cone");
    this.arrow(gfx, o, ay, len, on("y") ? ACTIVE : AXIS_Y, k, "cone");
    // Over the arrows' roots, so the arrows start at its edges.
    const xy = on("xy");
    gfx.fillStyle(xy ? ACTIVE : AXIS_Z, xy ? 0.55 : 0.3);
    gfx.fillPoints(pts(sq), true);
    gfx.lineStyle(1.5 * k, xy ? ACTIVE : AXIS_Z, 0.95);
    gfx.strokePoints(pts(sq), true);
    gfx.fillStyle(CENTRE, 1);
    gfx.fillCircle(o.x, o.y, 2.5 * k);
  }

  /** Scale: X and Y arms ending in boxes, and a box at the centre for both. */
  private drawScale(
    gfx: Phaser.GameObjects.Graphics,
    g: GizmoFrame,
    on: (a: Axis) => boolean,
  ): void {
    const { o, ax, ay, len, k } = g;
    const d = this.drag;
    // While an arm is dragged it stretches with the scale, as in Unity.
    let lx = len;
    let ly = len;
    if (d?.kind === "scale" && d.gizmo && this.readout) {
      const p = this.readout.at;
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      if (d.axis === "x" || d.axis === "xy")
        lx = Math.max(10 * k, len + (d.axis === "xy" ? (dx - dy) / 1.5 : dx * ax.x + dy * ax.y));
      if (d.axis === "y" || d.axis === "xy")
        ly = Math.max(10 * k, len + (d.axis === "xy" ? (dx - dy) / 1.5 : dx * ay.x + dy * ay.y));
    }
    this.arrow(gfx, o, ax, lx, on("x") ? ACTIVE : AXIS_X, k, "box");
    this.arrow(gfx, o, ay, ly, on("y") ? ACTIVE : AXIS_Y, k, "box");
    const b = 6 * k;
    gfx.fillStyle(on("xy") ? ACTIVE : CENTRE, 1);
    gfx.fillRect(o.x - b, o.y - b, b * 2, b * 2);
    gfx.lineStyle(1 * k, 0x000000, 0.35);
    gfx.strokeRect(o.x - b, o.y - b, b * 2, b * 2);
  }

  /** Rotate: the Z ring around the pivot; while dragging, the turned wedge and its start line. */
  private drawRotate(
    gfx: Phaser.GameObjects.Graphics,
    g: GizmoFrame,
    hot: boolean,
    d: Drag | null,
  ): void {
    const { o, ax, len, k } = g;
    if (d && this.readout) {
      const a0 = Math.atan2(d.start.y - o.y, d.start.x - o.x);
      const p = this.readout.at;
      let a1 = Math.atan2(p.y - o.y, p.x - o.x);
      while (a1 - a0 > Math.PI) a1 -= Math.PI * 2;
      while (a1 - a0 < -Math.PI) a1 += Math.PI * 2;
      gfx.fillStyle(ACTIVE, 0.22);
      gfx.slice(o.x, o.y, len, a0, a1, a1 < a0);
      gfx.fillPath();
      gfx.lineStyle(1.5 * k, ACTIVE, 0.9);
      gfx.lineBetween(o.x, o.y, o.x + Math.cos(a0) * len, o.y + Math.sin(a0) * len);
      gfx.lineBetween(o.x, o.y, o.x + Math.cos(a1) * len, o.y + Math.sin(a1) * len);
    }
    // A faint disc so the ring reads as a handle, then the ring.
    gfx.fillStyle(AXIS_Z, 0.06);
    gfx.fillCircle(o.x, o.y, len);
    gfx.lineStyle((hot ? 3 : 2.25) * k, hot ? ACTIVE : AXIS_Z, 1);
    gfx.strokeCircle(o.x, o.y, len);
    // The object's own X, so its current angle shows.
    gfx.lineStyle(1.5 * k, AXIS_X, 0.9);
    gfx.lineBetween(o.x, o.y, o.x + ax.x * len * 0.35, o.y + ax.y * len * 0.35);
    gfx.fillStyle(CENTRE, 1);
    gfx.fillCircle(o.x, o.y, 2.5 * k);
  }

  /** One gizmo arm from `o` along `dir`, ending in a cone (move) or a box (scale). */
  private arrow(
    gfx: Phaser.GameObjects.Graphics,
    o: Vec,
    dir: Vec,
    len: number,
    color: number,
    k: number,
    end: "cone" | "box",
  ): void {
    const tip = { x: o.x + dir.x * len, y: o.y + dir.y * len };
    const head = 13 * k;
    const stop = end === "cone" ? len - head : len - 5 * k;
    gfx.lineStyle(2.25 * k, color, 1);
    gfx.lineBetween(o.x, o.y, o.x + dir.x * stop, o.y + dir.y * stop);
    gfx.fillStyle(color, 1);
    const n = { x: -dir.y, y: dir.x };
    if (end === "cone") {
      const w = 5.5 * k;
      const bx = tip.x - dir.x * head;
      const by = tip.y - dir.y * head;
      gfx.fillTriangle(tip.x, tip.y, bx + n.x * w, by + n.y * w, bx - n.x * w, by - n.y * w);
    } else {
      const b = 5 * k;
      const c = (u: number, v: number) => ({
        x: tip.x + dir.x * u + n.x * v,
        y: tip.y + dir.y * u + n.y * v,
      });
      gfx.fillPoints(pts([c(-b, -b), c(b, -b), c(b, b), c(-b, b)]), true);
    }
  }

  /** The value being changed, beside the pointer, while dragging. */
  private drawReadout(): void {
    const stage = this.stage();
    const scene = this.overlayScene;
    if (!stage?.ui || !scene) return;
    // Made once per stage scene (the overlay may live in another scene than the stage).
    if (!this.label?.active || this.labelScene !== scene) {
      this.label?.destroy();
      this.labelScene = scene;
      this.label = stage.ui.overlay(() =>
        scene.add.text(0, 0, "", {
          fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif",
          fontSize: "12px",
          color: "#ffffff",
          backgroundColor: "#1d1825",
          padding: { x: 6, y: 3 },
        }),
      );
      this.label
        .setDepth(1e9 + 1)
        .setData("mosim:editor", true)
        .setScrollFactor(0);
    }
    const r = this.readout;
    if (!r) {
      this.label.setVisible(false);
      return;
    }
    const k = this.game.scale.width / (this.game.canvas.getBoundingClientRect().width || 1);
    this.label
      .setText(r.text)
      .setScale(k)
      .setPosition(r.at.x + 16 * k, r.at.y + 16 * k)
      .setVisible(true);
  }

  /** Unity-style anchor triangles at the node's anchor points inside its parent. */
  private drawAnchors(gfx: Phaser.GameObjects.Graphics, t: UiTarget): void {
    const me = t.layout.laidOut().find((n) => n.trail === t.trail);
    if (!me) return;
    const parent = me.parent ? t.layout.screenRect(me.parent) : t.layout.frameRect();
    if (!parent) return;
    const [ax0, ay0, ax1, ay1] = anchorOf(obj(me.node.rect));
    gfx.fillStyle(0xffffff, 0.9);
    for (const [ax, ay, sx, sy] of [
      [ax0, ay0, -1, -1],
      [ax1, ay0, 1, -1],
      [ax0, ay1, -1, 1],
      [ax1, ay1, 1, 1],
    ] as const) {
      const x = parent.x + parent.w * ax;
      const y = parent.y + parent.h * ay;
      gfx.fillTriangle(x, y, x + 9 * sx, y, x, y + 9 * sy);
    }
  }

  private drawGrid(): void {
    const g = this.gridLayer;
    const cam = this.overlayScene?.cameras.main;
    if (!g || !cam) return;
    g.clear();
    const screen = this.screenRect();
    // The Play device's screen: what the player sees, whatever the grid shows.
    if (screen) {
      g.lineStyle(1.5 / cam.zoom, 0xffffff, 0.55);
      g.strokeRect(screen.x, screen.y, screen.w, screen.h);
    }
    if (!this.grid.show) return;
    let step = this.grid.size;
    while (step * cam.zoom < 12) step *= 2;
    const view = viewOf(cam);
    const v = { ...view, right: view.x + view.w, bottom: view.y + view.h };
    g.lineStyle(1 / cam.zoom, 0xffffff, 0.07);
    const x0 = Math.floor(v.x / step) * step;
    const y0 = Math.floor(v.y / step) * step;
    for (let x = x0; x <= v.right; x += step) g.lineBetween(x, v.y, x, v.bottom);
    for (let y = y0; y <= v.bottom; y += step) g.lineBetween(v.x, y, v.right, y);
    // Without a screen to show, the world's axes mark where things are.
    if (screen) return;
    g.lineStyle(1.5 / cam.zoom, 0xffffff, 0.18);
    g.lineBetween(0, v.y, 0, v.bottom);
    g.lineBetween(v.x, 0, v.right, 0);
  }
}

export function attachEditor(
  g: MosimGame,
  host: EditorHost,
  options: EditorOptions = {},
): PhaserEditor {
  return new PhaserEditor(g, host, options);
}

export type { Target };
export { str };
