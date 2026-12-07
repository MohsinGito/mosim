/**
 * The Phaser UI layer: `ui.open(id, state)` builds a layout from `.mosim/content/ui/<id>.layout.json`
 * with the shared layout engine, fixed to the camera and scaled by the canvas scaler.
 * `set(state)` reconciles in place (objects are kept by node trail), so tweens and handlers
 * survive the HUD updating every second.
 *
 * Input works like Unity's UI: visible images and shapes in an open layout catch taps, so a
 * popup's dim layer blocks the world, while empty space in the HUD lets taps through. Nodes with
 * `bind` fire `handle.on(bind)` on tap.
 */
import Phaser from "phaser";
import { affects } from "../core/content";
import type { ContentId } from "../core/ids";
import type { JsonObject } from "../core/json";
import { obj, str } from "../core/json";
import type { LaidNode, Rect } from "../core/layout";
import { bindNode, computeLayout, resolveBinding, uiScale } from "../core/layout";
import { canvasMeasure, readSafeArea } from "../core/measure";
import type { ContentStore } from "../core/store";
import type { Assets } from "./assets";
import type { Visual, VisualCtx } from "./visuals";
import { createVisual, updateVisual } from "./visuals";

type Handler = (...args: unknown[]) => void;

interface Built {
  holder: Phaser.GameObjects.Container;
  visual: Visual | undefined;
  laid: LaidNode;
}

const UI_DEPTH = 10_000;
const BLOCKING = new Set(["slice", "shape", "sprite"]);

/** Every open layout (the game's Mosim UI), so a recording can hide them. */
export const openLayouts = new Set<LayoutHandle>();

export class LayoutHandle {
  readonly root: Phaser.GameObjects.Container;
  private built = new Map<string, Built>();
  private handlers = new Map<string, Set<Handler>>();
  private nodes: LaidNode[] = [];
  private closed = false;
  /** UI scale used by the last layout pass: design px to canvas px (the editor's zoom included). */
  scale = 1;
  /** The screen the last pass laid out on, in design px. */
  screen = { w: 0, h: 0 };

  constructor(
    private readonly ui: UiLayer,
    readonly id: string,
    private state: JsonObject,
  ) {
    this.root = ui.building(() => ui.scene.add.container(0, 0).setScrollFactor(0));
    ui.claim(this.root);
    openLayouts.add(this);
  }

  /** Calls `fn` when the node with this `bind` is tapped. */
  on(bind: string, fn: Handler): this {
    this.ui.runtime.checkBind(this.id, bind);
    let set = this.handlers.get(bind);
    if (!set) {
      set = new Set();
      this.handlers.set(bind, set);
    }
    set.add(fn);
    return this;
  }

  off(bind: string, fn?: Handler): this {
    if (fn) this.handlers.get(bind)?.delete(fn);
    else this.handlers.delete(bind);
    return this;
  }

  emit(bind: string, ...args: unknown[]): void {
    for (const fn of this.handlers.get(bind) ?? []) fn(...args);
  }

  /** Merges `patch` into the bound data and updates the layout in place. */
  set(patch: JsonObject): this {
    this.state = { ...this.state, ...patch };
    this.layout();
    return this;
  }

  /** Replaces all bound data. */
  replace(state: JsonObject): this {
    this.state = state;
    this.layout();
    return this;
  }

  get data(): JsonObject {
    return this.state;
  }

  /**
   * The Phaser object for a node, by `bind`, name or trail. Leaf nodes (text, sprite, shape,
   * slice without children) return the object itself; others return their container.
   */
  get(name: string): Phaser.GameObjects.GameObject | undefined {
    const b =
      this.find((l) => str(l.node.bind) === name) ??
      this.find((l) => l.name === name) ??
      this.built.get(name);
    if (!b) return undefined;
    const leaf = b.holder.list.length === 1 && b.visual;
    return leaf ? b.visual : b.holder;
  }

  /** The container holding a node and its children (always a container). */
  holder(name: string): Phaser.GameObjects.Container | undefined {
    return (
      this.find((l) => str(l.node.bind) === name) ??
      this.find((l) => l.name === name) ??
      this.built.get(name)
    )?.holder;
  }

  private find(pred: (l: LaidNode) => boolean): Built | undefined {
    for (const b of this.built.values()) if (pred(b.laid)) return b;
    return undefined;
  }

  /** The laid-out nodes from the last pass (design pixels). */
  laidOut(): readonly LaidNode[] {
    return this.nodes;
  }

  /** A node's rect in screen (canvas CSS) pixels. */
  screenRect(trail: string): Rect | undefined {
    const n = this.built.get(trail)?.laid;
    if (!n) return undefined;
    const s = this.scale;
    const { x, y } = this.ui.view();
    return { x: x + n.rect.x * s, y: y + n.rect.y * s, w: n.rect.w * s, h: n.rect.h * s };
  }

  /** The whole screen's rect in canvas pixels (the canvas, unless it sits on the stage). */
  frameRect(): Rect {
    const s = this.scale;
    const { x, y } = this.ui.view();
    return { x, y, w: this.screen.w * s, h: this.screen.h * s };
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    openLayouts.delete(this);
    this.ui.onClose?.(this);
    this.root.destroy(true);
    this.built.clear();
    this.handlers.clear();
  }

  get isClosed(): boolean {
    return this.closed;
  }

  setDepth(depth: number): void {
    this.root.setDepth(depth);
  }

  /** Runs the layout engine and reconciles Phaser objects with the result. */
  layout(): void {
    if (this.closed) return;
    this.ui.building(() => this.reconcile());
    this.ui.onLayout?.(this);
  }

  private reconcile(): void {
    const { scene, runtime } = this.ui;
    const file = runtime.content.layouts[this.id];
    const root = obj(file?.root);
    const view = this.ui.view();
    const sw = view.w;
    const sh = view.h;
    const s = uiScale(runtime.content.design, sw, sh);
    this.scale = s * view.zoom;
    this.screen = { w: sw / s, h: sh / s };
    const safe = this.ui.safeArea().map((v) => v / s) as [number, number, number, number];
    this.nodes = root
      ? computeLayout({
          root,
          state: this.state,
          tokens: runtime.content.tokens,
          components: runtime.content.components,
          screen: { w: sw / s, h: sh / s },
          safe,
          scale: s,
          measure: canvasMeasure,
        })
      : [];
    runtime.reportUnbound(this.id, this.nodes);
    this.root.setScale(this.scale).setPosition(view.x, view.y);
    const ctx: VisualCtx = {
      scene,
      content: runtime.content,
      assets: this.ui.assets,
      retry: () => this.ui.relayoutSoon(this),
      resolution: Math.max(1, this.scale * (globalThis.devicePixelRatio || 1)),
    };

    // Drop nodes that are gone (children first, so holders aren't destroyed twice).
    const keep = new Set(this.nodes.map((n) => n.trail));
    const gone = [...this.built.entries()].filter(([t]) => !keep.has(t));
    gone.sort((a, b) => b[1].laid.depth - a[1].laid.depth);
    for (const [trail, b] of gone) {
      b.holder.destroy(true);
      this.built.delete(trail);
    }

    for (const laid of this.nodes) {
      const parent = laid.parent !== undefined ? this.built.get(laid.parent) : undefined;
      const parentHolder = parent?.holder ?? this.root;
      const pr = parent?.laid.rect ?? { x: 0, y: 0, w: 0, h: 0 };
      const cx = laid.rect.x + laid.rect.w / 2 - (parent ? pr.x + pr.w / 2 : 0);
      const cy = laid.rect.y + laid.rect.h / 2 - (parent ? pr.y + pr.h / 2 : 0);

      let b = this.built.get(laid.trail);
      if (b && b.laid.type !== laid.type) {
        b.holder.destroy(true);
        this.built.delete(laid.trail);
        b = undefined;
      }
      if (!b) {
        const holder = scene.add.container(cx, cy);
        holder.setData("mosim:name", laid.name);
        const bind = str(laid.node.bind);
        if (bind) holder.setData("mosim:bind", bind);
        b = { holder, visual: undefined, laid };
        this.built.set(laid.trail, b);
      }
      b.laid = laid;
      // Re-parent if the node moved under a different parent.
      if (b.holder.parentContainer !== parentHolder) {
        b.holder.parentContainer?.remove(b.holder);
        parentHolder.add(b.holder);
      }
      parentHolder.bringToTop(b.holder);
      b.holder.setPosition(cx, cy).setVisible(laid.visible);
      // Fill, stroke, alpha and the like may read the screen's data (`"fill": "@edge"`).
      const node = bindNode(laid.node, this.state, laid.props);
      // Only when set: the game may fade a node in.
      if (typeof node.alpha === "number") b.holder.setAlpha(node.alpha);

      const image = resolveBinding(laid.node.image, this.state, laid.props);
      const spec = {
        type: laid.type,
        node,
        size: [laid.rect.w, laid.rect.h] as [number, number],
        ...(laid.lines
          ? { text: laid.lines.join("\n") }
          : laid.text !== undefined
            ? { text: laid.text }
            : {}),
        ...(laid.fontSize !== undefined ? { fontSize: laid.fontSize } : {}),
        ...(laid.lineHeight !== undefined ? { lineHeight: laid.lineHeight } : {}),
        ...(typeof image === "string" ? { image } : {}),
      };
      if (!b.visual || !updateVisual(ctx, b.visual, spec)) {
        b.visual?.destroy();
        b.visual = createVisual(ctx, spec);
        if (b.visual) b.holder.addAt(b.visual, 0);
      }
      if (b.visual) b.holder.sendToBack(b.visual);
      this.input(b);
    }
  }

  /** The nearest node with a `bind`, from `trail` up through its parents. */
  private boundFrom(trail: string): { trail: string; bind: string } | undefined {
    for (
      let b = this.built.get(trail);
      b;
      b = b.laid.parent ? this.built.get(b.laid.parent) : undefined
    ) {
      const bind = str(b.laid.node.bind);
      if (bind) return { trail: b.laid.trail, bind };
    }
    return undefined;
  }

  private pressed: string | null = null;

  private input(b: Built): void {
    const bind = str(b.laid.node.bind);
    const blocks = BLOCKING.has(b.laid.type) && b.visual !== undefined && b.laid.visible;
    const { w, h } = b.laid.rect;
    b.holder.setData("mosim:trail", b.laid.trail);
    if (!bind && !blocks) {
      if (b.holder.input) b.holder.disableInteractive();
      return;
    }
    b.holder.setSize(w, h);
    if (!b.holder.input) {
      b.holder.setInteractive(
        new Phaser.Geom.Rectangle(0, 0, w, h),
        Phaser.Geom.Rectangle.Contains,
      );
      type Ev = Phaser.Types.Input.EventData;
      // A tap anywhere inside a bound node (its label, its slice) fires that node's bind.
      b.holder.on("pointerdown", (_p: unknown, _x: number, _y: number, e: Ev) => {
        e.stopPropagation();
        this.pressed = this.boundFrom(b.holder.getData("mosim:trail") as string)?.trail ?? null;
      });
      b.holder.on("pointerup", (_p: unknown, _x: number, _y: number, e: Ev) => {
        e.stopPropagation();
        const target = this.boundFrom(b.holder.getData("mosim:trail") as string);
        if (target && target.trail === this.pressed) this.emit(target.bind);
        this.pressed = null;
      });
    } else {
      b.holder.setInteractive();
      (b.holder.input.hitArea as Phaser.Geom.Rectangle).setSize(w, h);
    }
    if (b.holder.input)
      b.holder.input.cursor = this.boundFrom(b.laid.trail) ? "pointer" : "default";
  }
}

export class UiLayer {
  private open_ = new Map<string, LayoutHandle>();
  private adopted = new Set<LayoutHandle>();
  private order = 0;
  private pending = new Set<LayoutHandle>();
  private safeOverride: [number, number, number, number] | undefined;
  private safeCss: [number, number, number, number] = [0, 0, 0, 0];
  /** Where the screen sits when it's shown on the stage canvas (Scene view, layout mode). */
  private staged: { w: number; h: number; x: number; y: number; zoom: number } | undefined;

  /** UI renders through its own camera, so world camera zoom and scroll never touch it. */
  private camera: Phaser.Cameras.Scene2D.Camera | undefined;
  private roots = new Set<Phaser.GameObjects.GameObject>();
  private buildDepth = 0;
  /** Dev hooks (the live link listens to keep Mosim's hierarchy and overlays current). */
  onLayout?: (handle: LayoutHandle) => void;
  onClose?: (handle: LayoutHandle) => void;

  constructor(
    readonly scene: Phaser.Scene,
    readonly runtime: ContentStore,
    readonly assets: Assets,
  ) {
    this.safeCss = readSafeArea();
    // Mosim's device emulation passes the safe area in the URL (`safe=t,r,b,l`).
    this.safeOverride = runtime.mode.safe;
    const onResize = () => {
      this.safeCss = readSafeArea();
      this.camera?.setSize(scene.scale.width, scene.scale.height);
      this.relayoutAll();
    };
    scene.scale.on("resize", onResize);
    // Text drawn before the game's fonts arrived is drawn again in them. A font the game loads
    // itself and then adds (`document.fonts.add`) fires no event, so new faces are watched for a
    // while too.
    const fonts = typeof document !== "undefined" ? document.fonts : undefined;
    const onFonts = () => this.relayoutAll();
    fonts?.addEventListener("loadingdone", onFonts);
    let faces = fonts?.size ?? 0;
    const watch = fonts
      ? setInterval(() => {
          if (fonts.size === faces) return;
          faces = fonts.size;
          onFonts();
        }, 250)
      : undefined;
    const stopWatch = setTimeout(() => clearInterval(watch), 10_000);
    const off = runtime.onChange((changed) => {
      if (changed.some((f) => affects(f, "ui"))) this.relayoutAll();
    });
    scene.events.once("shutdown", () => {
      scene.scale.off("resize", onResize);
      fonts?.removeEventListener("loadingdone", onFonts);
      clearInterval(watch);
      clearTimeout(stopWatch);
      off();
      for (const h of this.open_.values()) h.close();
      this.open_.clear();
    });
  }

  /** Runs `fn` while building UI objects, so they aren't hidden from the UI camera. */
  building<T>(fn: () => T): T {
    this.buildDepth++;
    try {
      return fn();
    } finally {
      this.buildDepth--;
    }
  }

  /** Creates a screen-space object (flash, vignette) drawn by the UI camera, above the world. */
  overlay<T extends Phaser.GameObjects.GameObject>(make: () => T): T {
    const go = this.building(make);
    this.claim(go);
    return go;
  }

  /** Routes a UI root to the UI camera (and hides it from every other camera). */
  claim(root: Phaser.GameObjects.GameObject): void {
    this.roots.add(root);
    const cam = this.uiCamera();
    for (const c of this.scene.cameras.cameras) if (c !== cam) c.ignore(root);
    root.once("destroy", () => this.roots.delete(root));
  }

  private uiCamera(): Phaser.Cameras.Scene2D.Camera {
    if (this.camera) return this.camera;
    const { scene } = this;
    const cam = scene.cameras.add(0, 0, scene.scale.width, scene.scale.height, false, "mosim-ui");
    cam.transparent = true;
    this.camera = cam;
    // Everything already in the scene, and everything added later, stays off the UI camera.
    const hide = (go: Phaser.GameObjects.GameObject) => {
      if (this.buildDepth === 0 && !this.roots.has(go)) cam.ignore(go);
    };
    for (const go of scene.children.list) hide(go);
    scene.events.on("addedtoscene", hide);
    scene.events.once("shutdown", () => scene.events.off("addedtoscene", hide));
    return cam;
  }

  /** Opens a layout (or updates and raises it if already open). */
  open(id: ContentId<"layout">, state: JsonObject = {}): LayoutHandle {
    const existing = this.open_.get(id);
    if (existing && !existing.isClosed) {
      existing.replace(state);
      existing.setDepth(UI_DEPTH + ++this.order);
      return existing;
    }
    this.runtime.layout(id);
    const handle = new LayoutHandle(this, id, state);
    handle.setDepth(UI_DEPTH + ++this.order);
    this.open_.set(id, handle);
    handle.layout();
    return handle;
  }

  close(id: string): void {
    const h = this.open_.get(id);
    this.open_.delete(id);
    h?.close();
  }

  get(id: string): LayoutHandle | undefined {
    return this.open_.get(id) ?? [...this.adopted].find((h) => h.id === id && !h.isClosed);
  }

  /**
   * Dev: counts a screen another copy of this layer opened in this scene (the game's own content
   * loader) as open here, so the editor sees it. That copy keeps laying it out.
   */
  adopt(handle: LayoutHandle): void {
    for (const h of this.adopted) if (h.isClosed) this.adopted.delete(h);
    this.adopted.add(handle);
    this.onLayout?.(handle);
  }

  isOpen(id: string): boolean {
    return this.open_.get(id)?.isClosed === false;
  }

  openLayouts(): LayoutHandle[] {
    return [...this.open_.values(), ...this.adopted].filter((h) => !h.isClosed);
  }

  /** Overrides the device safe area (CSS px), e.g. from Mosim's device emulation. */
  setSafeArea(insets: [number, number, number, number] | undefined): void {
    this.safeOverride = insets;
    this.relayoutAll();
  }

  /**
   * The screen layouts fill: its size (CSS px), where its top-left sits on the canvas and the
   * zoom. The whole canvas unless `stageView` put it on the stage.
   */
  view(): { w: number; h: number; x: number; y: number; zoom: number } {
    return (
      this.staged ?? { w: this.scene.scale.width, h: this.scene.scale.height, x: 0, y: 0, zoom: 1 }
    );
  }

  /**
   * Shows the screen at `w`×`h` on the stage, its top-left at canvas (`x`, `y`) and scaled by
   * `zoom`, so the editor camera pans and zooms it like an actor. A pan only moves the roots; a
   * zoom lays out again so text stays sharp.
   */
  stageView(v: { w: number; h: number; x: number; y: number; zoom: number }): void {
    const was = this.staged;
    if (was && was.w === v.w && was.h === v.h && was.zoom === v.zoom) {
      if (was.x === v.x && was.y === v.y) return;
      this.staged = v;
      for (const h of this.open_.values()) h.root.setPosition(v.x, v.y);
      return;
    }
    this.staged = v;
    this.relayoutAll();
  }

  safeArea(): [number, number, number, number] {
    return this.safeOverride ?? this.safeCss;
  }

  relayoutAll(): void {
    for (const h of this.open_.values()) h.layout();
  }

  /** Coalesces relayouts after assets load (one per frame). */
  relayoutSoon(handle: LayoutHandle): void {
    if (this.pending.size === 0) {
      requestAnimationFrame(() => {
        const list = [...this.pending];
        this.pending.clear();
        for (const h of list) h.layout();
      });
    }
    this.pending.add(handle);
  }
}
