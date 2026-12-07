/**
 * UI layouts as DOM elements over any canvas (Three.js games, or any web game). Same layout
 * engine, same states and bindings as the Phaser UI layer: `ui.open(id, data)` gives a handle
 * with `on(bind, fn)`, `set(data)` and `close()`.
 *
 * The root element should cover the game canvas (`position: absolute; inset: 0`). Visible images
 * and shapes catch taps; empty space lets them through to the canvas.
 */
import { affects, imageUrl } from "../core/content";
import type { Json, JsonObject } from "../core/json";
import { num, obj, quad, str } from "../core/json";
import type { LaidNode } from "../core/layout";
import { computeLayout, resolveBinding, uiScale } from "../core/layout";
import { canvasMeasure, fontStack, readSafeArea } from "../core/measure";
import type { ContentStore } from "../core/store";

type Handler = (...args: unknown[]) => void;

const BLOCKING = new Set(["slice", "shape", "sprite"]);

function cssColor(tokens: JsonObject, value: Json | undefined): string | undefined {
  const v = str(value);
  if (!v) return undefined;
  const named = str(obj(tokens.color)?.[v]);
  const hex = named ?? v;
  if (!/^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(hex)) return undefined;
  return hex;
}

export class DomLayout {
  readonly el: HTMLDivElement;
  private nodes = new Map<string, { el: HTMLElement; laid: LaidNode }>();
  private laid: LaidNode[] = [];
  private handlers = new Map<string, Set<Handler>>();
  private closed = false;
  scale = 1;

  constructor(
    private readonly ui: DomUi,
    readonly id: string,
    private state: JsonObject,
  ) {
    this.el = document.createElement("div");
    this.el.dataset.mosimLayout = id;
    this.el.style.cssText =
      "position:absolute;left:0;top:0;transform-origin:0 0;pointer-events:none";
    ui.root.appendChild(this.el);
  }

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

  set(patch: JsonObject): this {
    this.state = { ...this.state, ...patch };
    this.layout();
    return this;
  }

  replace(state: JsonObject): this {
    this.state = state;
    this.layout();
    return this;
  }

  /** The element for a node, by `bind`, name or trail. */
  get(name: string): HTMLElement | undefined {
    for (const { el, laid } of this.nodes.values()) if (str(laid.node.bind) === name) return el;
    for (const { el, laid } of this.nodes.values()) if (laid.name === name) return el;
    return this.nodes.get(name)?.el;
  }

  laidOut(): readonly LaidNode[] {
    return this.laid;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.el.remove();
    this.nodes.clear();
  }

  layout(): void {
    if (this.closed) return;
    const { runtime } = this.ui;
    const root = obj(runtime.content.layouts[this.id]?.root);
    const box = this.ui.root.getBoundingClientRect();
    const s = uiScale(runtime.content.design, box.width || 1, box.height || 1);
    this.scale = s;
    const safe = this.ui.safeArea().map((v) => v / s) as [number, number, number, number];
    this.laid = root
      ? computeLayout({
          root,
          state: this.state,
          tokens: runtime.content.tokens,
          components: runtime.content.components,
          screen: { w: box.width / s, h: box.height / s },
          safe,
          scale: s,
          measure: canvasMeasure,
        })
      : [];
    runtime.reportUnbound(this.id, this.laid);
    this.el.style.transform = `scale(${s})`;
    const keep = new Set(this.laid.map((n) => n.trail));
    for (const [trail, n] of this.nodes) {
      if (!keep.has(trail)) {
        n.el.remove();
        this.nodes.delete(trail);
      }
    }
    for (const laid of this.laid) {
      let entry = this.nodes.get(laid.trail);
      if (entry && entry.laid.type !== laid.type) {
        entry.el.remove();
        entry = undefined;
      }
      if (!entry) {
        const el = document.createElement(laid.type === "sprite" ? "img" : "div");
        el.dataset.mosimNode = laid.trail;
        el.addEventListener("pointerdown", (e) => {
          e.stopPropagation();
          this.ui.pressed = this.boundFrom(laid.trail);
        });
        el.addEventListener("pointerup", (e) => {
          e.stopPropagation();
          const target = this.boundFrom(el.dataset.mosimNode ?? "");
          if (target && target === this.ui.pressed) {
            const bind = str(this.nodes.get(target)?.laid.node.bind);
            if (bind) this.emit(bind);
          }
          this.ui.pressed = undefined;
        });
        entry = { el, laid };
        this.nodes.set(laid.trail, entry);
      }
      entry.laid = laid;
      this.el.appendChild(entry.el); // keeps paint order
      this.paint(entry.el, laid);
    }
    this.ui.onLayout?.(this);
  }

  private boundFrom(trail: string): string | undefined {
    for (
      let n = this.nodes.get(trail);
      n;
      n = n.laid.parent ? this.nodes.get(n.laid.parent) : undefined
    ) {
      if (str(n.laid.node.bind)) return n.laid.trail;
    }
    return undefined;
  }

  private paint(el: HTMLElement, n: LaidNode): void {
    const content = this.ui.runtime.content;
    const tokens = content.tokens;
    const node = n.node;
    const st = el.style;
    st.cssText = "";
    st.position = "absolute";
    st.left = `${n.rect.x}px`;
    st.top = `${n.rect.y}px`;
    st.width = `${n.rect.w}px`;
    st.height = `${n.rect.h}px`;
    st.boxSizing = "border-box";
    st.display = n.visible ? "" : "none";
    const bound = this.boundFrom(n.trail) !== undefined;
    st.pointerEvents = (BLOCKING.has(n.type) || str(node.bind)) && n.visible ? "auto" : "none";
    if (bound) st.cursor = "pointer";
    el.textContent = "";
    switch (n.type) {
      case "text": {
        const style = obj(obj(tokens.text)?.[str(node.style) ?? ""]) ?? {};
        const fontKey = str(style.font);
        const family = str(obj(tokens.font)?.[fontKey ?? ""]) ?? fontKey ?? "sans-serif";
        st.display = n.visible ? "flex" : "none";
        st.alignItems = "center";
        st.justifyContent =
          { left: "flex-start", right: "flex-end" }[str(node.align) ?? ""] ?? "center";
        st.textAlign = str(node.align) ?? "center";
        st.whiteSpace = "pre";
        st.fontFamily = fontStack(family);
        st.fontSize = `${n.fontSize ?? 24}px`;
        st.lineHeight = String(n.lineHeight ?? 1.2);
        st.color = cssColor(tokens, style.color) ?? cssColor(tokens, node.color) ?? "#fff";
        const stroke = num(style.stroke);
        const strokeColor = cssColor(tokens, style.strokeColor) ?? cssColor(tokens, "outline");
        if (stroke && strokeColor) {
          st.setProperty("-webkit-text-stroke", `${stroke}px ${strokeColor}`);
          st.setProperty("paint-order", "stroke fill");
        }
        el.textContent = (n.lines ?? [n.text ?? ""]).join("\n");
        break;
      }
      case "slice": {
        const slice = content.slices[str(node.slice) ?? ""];
        const image = str(slice?.image);
        if (!slice || !image) break;
        const [t, r, b, l] = quad(slice.insets) ?? [0, 0, 0, 0];
        const k = num(slice.scale) ?? 1;
        st.borderStyle = "solid";
        st.borderWidth = `${t * k}px ${r * k}px ${b * k}px ${l * k}px`;
        st.borderImage = `url("${imageUrl(content, image)}") ${t} ${r} ${b} ${l} fill / ${t * k}px ${r * k}px ${b * k}px ${l * k}px ${slice.fill === "tile" ? "round" : "stretch"}`;
        break;
      }
      case "sprite": {
        const image = resolveBinding(node.image, this.state, n.props);
        if (typeof image === "string" && el instanceof HTMLImageElement) {
          const url = imageUrl(content, image);
          if (el.getAttribute("src") !== url) el.src = url;
          el.draggable = false;
          st.objectFit =
            { stretch: "fill", none: "none", cover: "cover" }[str(obj(node.rect)?.fit) ?? ""] ??
            "contain";
        }
        break;
      }
      case "shape": {
        const fill = cssColor(tokens, node.fill);
        const stroke = cssColor(tokens, node.stroke);
        if (fill) st.background = fill;
        if (stroke) st.border = `${num(node.strokeWidth) ?? 2}px solid ${stroke}`;
        const kind = str(node.shape);
        if (kind === "circle" || kind === "ellipse") st.borderRadius = "50%";
        else {
          const r =
            num(node.radius) ??
            num(obj(tokens.radius)?.[str(node.radius) ?? (kind === "rounded" ? "m" : "")]);
          if (r) st.borderRadius = `${r}px`;
        }
        break;
      }
    }
  }
}

export class DomUi {
  private open_ = new Map<string, DomLayout>();
  private adopted = new Set<DomLayout>();
  /** Dev hook: called after every layout pass (the live link and the loader listen). */
  onLayout?: (handle: DomLayout) => void;
  private resize: ResizeObserver | undefined;
  /** Trail of the bound node a press started on (a tap needs down and up on the same one). */
  pressed: string | undefined;
  private safeOverride: [number, number, number, number] | undefined;

  constructor(
    readonly runtime: ContentStore,
    readonly root: HTMLElement,
  ) {
    // Mosim's device emulation passes the safe area in the URL (`safe=t,r,b,l`).
    this.safeOverride = this.runtime.mode.safe;
    if (getComputedStyle(root).position === "static") root.style.position = "relative";
    root.style.overflow = "hidden";
    this.resize = new ResizeObserver(() => this.relayoutAll());
    this.resize.observe(root);
    this.runtime.onChange((changed) => {
      if (changed.some((f) => affects(f, "ui"))) this.relayoutAll();
    });
  }

  open(id: string, state: JsonObject = {}): DomLayout {
    const existing = this.open_.get(id);
    if (existing && !existing.isClosed) {
      this.root.appendChild(existing.el);
      return existing.replace(state);
    }
    this.runtime.layout(id);
    const handle = new DomLayout(this, id, state);
    this.open_.set(id, handle);
    handle.layout();
    return handle;
  }

  close(id: string): void {
    this.open_.get(id)?.close();
    this.open_.delete(id);
  }

  get(id: string): DomLayout | undefined {
    return this.open_.get(id) ?? [...this.adopted].find((h) => h.id === id && !h.isClosed);
  }

  /**
   * Dev: counts a screen another copy of this layer opened (the game's own content loader) as
   * open here, so the editor sees it. That copy keeps laying it out.
   */
  adopt(handle: DomLayout): void {
    for (const h of this.adopted) if (h.isClosed) this.adopted.delete(h);
    this.adopted.add(handle);
  }

  openLayouts(): DomLayout[] {
    return [...this.open_.values(), ...this.adopted].filter((h) => !h.isClosed);
  }

  relayoutAll(): void {
    for (const h of this.open_.values()) if (!h.isClosed) h.layout();
  }

  /** Overrides the device safe area (CSS px), e.g. from Mosim's device emulation. */
  setSafeArea(insets: [number, number, number, number] | undefined): void {
    this.safeOverride = insets;
    this.relayoutAll();
  }

  safeArea(): [number, number, number, number] {
    return this.safeOverride ?? readSafeArea();
  }

  destroy(): void {
    this.resize?.disconnect();
    for (const h of this.open_.values()) h.close();
    this.open_.clear();
  }
}

/** The element a game's DOM UI lives in when it gives none: one made over the canvas. */
export function coverOf(canvas: HTMLElement | undefined): HTMLElement {
  const parent = canvas?.parentElement ?? document.body;
  const root = document.createElement("div");
  root.style.cssText = "position:absolute;inset:0;pointer-events:none";
  if (getComputedStyle(parent).position === "static") parent.style.position = "relative";
  parent.appendChild(root);
  return root;
}

/** A full-size layer inside `parent`, stacked at `z`. */
export function layerIn(parent: HTMLElement, z: number): HTMLDivElement {
  const el = document.createElement("div");
  el.style.cssText = `position:absolute;inset:0;pointer-events:none;z-index:${z}`;
  parent.appendChild(el);
  return el;
}
