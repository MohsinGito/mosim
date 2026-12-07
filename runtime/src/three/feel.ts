/**
 * The Three feel player: plays a `*.feel.json` timeline (doc 03) in a 3D scene. Layers start at
 * `t` ms (real time) and run for `duration` on the adapter's loop, so hitstop and slowmo slow
 * them like the game. Feel files are authored in pixels: offsets and rises convert to world units
 * with `unit` (px per world unit) and screen-y-down becomes world-y-up.
 *
 * Targets: `ctx.at` (an Object3D, a DOM element from `ui.get()`, or a world point), a bound node
 * inside it (`lid`), `camera` or `screen`. `particles` and `sprite` can draw the game's effect art.
 */
import type { Camera, Object3D, PerspectiveCamera } from "three";
import { Box3, BufferAttribute, BufferGeometry, Line, LineBasicMaterial, Vector3 } from "three";
import { imageUrl } from "../core/content";
import { artImages, spriteAt, spriteSpec } from "../core/feelArt";
import { isNeutral, readKnobs, scaleLayer } from "../core/feelProfile";
import { missingTarget, SPECIAL_TARGETS } from "../core/feelTargets";
import type { JsonObject } from "../core/json";
import { num, obj, pair, str } from "../core/json";
import { resolveBinding } from "../core/layout";
import { fontStack } from "../core/measure";
import { noteLayer } from "../core/take";
import { Emitter } from "./particles";
import type { Color } from "./util";
import { color, ease, materials } from "./util";
import type { WorldCtx } from "./world";
import { findNode } from "./world";

/** Where a moment plays: an object, a UI element, or a world point (`enemy.position`). */
export type At = Object3D | HTMLElement | { x: number; y: number; z?: number };

export interface MomentCtx {
  at?: At;
  /** Values for `@bindings` in layers (`"value": "@amount"`). */
  [key: string]: unknown;
}

export interface FeelView {
  camera: () => Camera;
  /** The canvas, for screen sizes and projection. */
  canvas: () => HTMLCanvasElement | undefined;
  /** The element screen-space effects (flash, numbers, rings) are drawn in. */
  overlay: () => HTMLElement | undefined;
  /** Where world-space effects (particles, trails) are added. */
  world: () => Object3D | undefined;
  sound: (id: string) => void;
}

function isObject3D(v: unknown): v is Object3D {
  return typeof v === "object" && v !== null && (v as { isObject3D?: boolean }).isObject3D === true;
}

function isElement(v: unknown): v is HTMLElement {
  return typeof HTMLElement !== "undefined" && v instanceof HTMLElement;
}

const WHITE: Color = { hex: 0xffffff, alpha: 1, css: "#ffffff" };

export class FeelPlayer {
  constructor(
    private readonly ctx: WorldCtx,
    private readonly view: FeelView,
  ) {}

  play(feel: JsonObject, ctx: MomentCtx = {}): void {
    const layers = Array.isArray(feel.layers) ? feel.layers : [];
    const knobs = readKnobs(this.ctx.runtime.content.feelProfile);
    const neutral = isNeutral(knobs);
    for (const l of layers) {
      const authored = obj(l);
      if (!authored) continue;
      const layer = neutral ? authored : scaleLayer(authored, knobs);
      const t = num(layer.t) ?? 0;
      const run = () => this.layer(feel, layer, ctx);
      if (t <= 0) run();
      else this.ctx.loop.after(t, run);
    }
  }

  /** The object a layer acts on: a named node inside `at`, else `at` itself. */
  private target(
    feel: JsonObject,
    layer: JsonObject,
    ctx: MomentCtx,
  ): Object3D | HTMLElement | undefined {
    const at = ctx.at;
    const name = str(layer.target) ?? str(feel.target);
    if (name === "camera") return this.view.camera();
    if (isObject3D(at)) {
      if (name && !SPECIAL_TARGETS.has(name)) {
        const found = findNode(at, name);
        if (found) return found;
        missingTarget(this.ctx.runtime, feel, name);
      }
      return at;
    }
    if (isElement(at)) return at;
    return undefined;
  }

  /** World point of `ctx.at`: the centre of an object's bounds, or the point itself. */
  point(at: At | undefined): Vector3 {
    if (isObject3D(at)) {
      const box = new Box3().setFromObject(at);
      return box.isEmpty() ? at.getWorldPosition(new Vector3()) : box.getCenter(new Vector3());
    }
    if (at && !isElement(at)) return new Vector3(at.x, at.y, at.z ?? 0);
    // In front of the camera.
    const cam = this.view.camera();
    return cam
      .getWorldPosition(new Vector3())
      .add(cam.getWorldDirection(new Vector3()).multiplyScalar(5));
  }

  /** CSS px of `at` inside the overlay (projected for world points). */
  screen(at: At | undefined): { x: number; y: number } {
    const overlay = this.view.overlay();
    const box = overlay?.getBoundingClientRect();
    if (isElement(at)) {
      const r = at.getBoundingClientRect();
      return {
        x: r.left + r.width / 2 - (box?.left ?? 0),
        y: r.top + r.height / 2 - (box?.top ?? 0),
      };
    }
    const canvas = this.view.canvas();
    const c = canvas?.getBoundingClientRect();
    const p = this.point(at).project(this.view.camera());
    const w = c?.width ?? box?.width ?? 0;
    const h = c?.height ?? box?.height ?? 0;
    return {
      x: ((p.x + 1) / 2) * w + (c?.left ?? 0) - (box?.left ?? 0),
      y: ((1 - p.y) / 2) * h + (c?.top ?? 0) - (box?.top ?? 0),
    };
  }

  private div(css: string): HTMLDivElement | undefined {
    const overlay = this.view.overlay();
    if (!overlay || typeof document === "undefined") return undefined;
    const el = document.createElement("div");
    el.style.cssText = `position:absolute;pointer-events:none;${css}`;
    overlay.appendChild(el);
    return el;
  }

  private layer(feel: JsonObject, layer: JsonObject, ctx: MomentCtx): void {
    const { loop, unit, runtime } = this.ctx;
    const tokens = runtime.content.tokens;
    const duration = num(layer.duration) ?? 200;
    noteLayer(runtime.dev, feel, layer);
    switch (str(layer.type)) {
      case "shake": {
        // A screen-space jitter through the projection's view offset: it never fights the
        // game's own camera movement.
        const cam = this.view.camera() as PerspectiveCamera;
        const canvas = this.view.canvas();
        if (!cam.setViewOffset || !canvas) break;
        const px = num(layer.amount) ?? 6;
        const w = canvas.clientWidth || canvas.width;
        const h = canvas.clientHeight || canvas.height;
        loop.tween({
          duration,
          update: (k) => {
            const a = px * (1 - k);
            cam.setViewOffset(w, h, (Math.random() * 2 - 1) * a, (Math.random() * 2 - 1) * a, w, h);
          },
          done: () => cam.clearViewOffset(),
        });
        break;
      }
      case "flash": {
        const c = color(tokens, layer.color) ?? WHITE;
        const a = (num(layer.alpha) ?? 0.5) * c.alpha;
        const el = this.div(`inset:0;background:${c.css};opacity:${a};z-index:1000`);
        if (!el) break;
        loop.tween({
          duration,
          real: true,
          update: (k) => {
            el.style.opacity = String(a * (1 - k));
          },
          done: () => el.remove(),
        });
        break;
      }
      case "squash": {
        const t = this.target(feel, layer, ctx);
        const a = num(layer.amount) ?? 0.12;
        if (isElement(t)) {
          t.animate(
            [
              { transform: "none" },
              { transform: `scale(${1 + a}, ${1 - a})` },
              { transform: "none" },
            ],
            { duration },
          );
          break;
        }
        if (!t) break;
        const s0 = t.scale.clone();
        const fn = ease(str(layer.ease));
        loop.tween({
          duration,
          update: (k) => {
            const y = fn(k < 0.5 ? k * 2 : 2 - k * 2);
            t.scale.set(s0.x * (1 + a * y), s0.y * (1 - a * y), s0.z * (1 + a * y));
          },
          done: () => t.scale.copy(s0),
        });
        break;
      }
      case "punch": {
        const t = this.target(feel, layer, ctx);
        const off = Array.isArray(layer.offset) ? layer.offset : [0, -16];
        const [dx, dy] = pair(off) ?? [0, -16];
        if (isElement(t)) {
          t.animate(
            [
              { transform: "none" },
              { transform: `translate(${dx}px, ${dy}px)` },
              { transform: "none" },
            ],
            { duration },
          );
          break;
        }
        if (!t) break;
        // Two numbers are px (screen-y down); three are world units.
        const d =
          off.length === 3
            ? new Vector3(dx, dy, num(off[2]) ?? 0)
            : new Vector3(dx / unit, -dy / unit, 0);
        const p0 = t.position.clone();
        const fn = ease(str(layer.ease));
        loop.tween({
          duration,
          update: (k) => {
            t.position.copy(p0).addScaledVector(d, fn(k < 0.5 ? k * 2 : 2 - k * 2));
          },
          done: () => t.position.copy(p0),
        });
        break;
      }
      case "tween": {
        const t = this.target(feel, layer, ctx);
        const to = obj(layer.to) ?? {};
        if (isElement(t)) {
          const parts: string[] = [];
          if (num(to.x) !== undefined || num(to.y) !== undefined)
            parts.push(`translate(${num(to.x) ?? 0}px, ${num(to.y) ?? 0}px)`);
          if (num(to.scale) !== undefined) parts.push(`scale(${num(to.scale)})`);
          if (num(to.angle) !== undefined) parts.push(`rotate(${num(to.angle)}deg)`);
          t.animate(
            [
              {},
              {
                transform: parts.join(" ") || "none",
                ...(num(to.alpha) !== undefined ? { opacity: num(to.alpha) } : {}),
              },
            ],
            { duration, fill: "forwards" },
          );
          break;
        }
        if (!t) break;
        t.visible = true;
        const p0 = t.position.clone();
        const p1 = p0
          .clone()
          .add(new Vector3((num(to.x) ?? 0) / unit, -(num(to.y) ?? 0) / unit, num(to.z) ?? 0));
        const s0 = t.scale.clone();
        const sTo = num(to.scale);
        const r0 = t.rotation.z;
        const r1 = r0 + ((num(to.angle) ?? 0) * Math.PI) / 180;
        const aTo = num(to.alpha);
        const mats = aTo !== undefined ? materials(t) : [];
        const a0 = mats.map((m) => m.opacity);
        for (const m of mats) m.transparent = true;
        const fn = ease(str(layer.ease));
        loop.tween({
          duration,
          update: (k0) => {
            const k = fn(k0);
            t.position.lerpVectors(p0, p1, k);
            if (sTo !== undefined)
              t.scale.set(
                ...(s0.toArray().map((v) => v + (sTo - v) * k) as [number, number, number]),
              );
            t.rotation.z = r0 + (r1 - r0) * k;
            if (aTo !== undefined)
              mats.forEach((m, i) => {
                const from = a0[i] ?? 1;
                m.opacity = from + (aTo - from) * k;
              });
          },
        });
        break;
      }
      case "hitstop":
        loop.slow(0, duration);
        break;
      case "slowmo":
        loop.slow(num(layer.scale) ?? 0.3, duration);
        break;
      case "particles": {
        const world = this.view.world();
        if (!world) break;
        // Drawn art bursts its first image (Points take one texture); without it, dots.
        const image = artImages(layer.image)[0];
        const art = image
          ? {
              map: this.ctx.assets.texture(image),
              size: num(layer.size) ?? 1,
              tint: color(tokens, layer.color)?.hex,
            }
          : undefined;
        const e = new Emitter(loop, str(layer.preset), num(layer.count) ?? 12, unit, false, art);
        e.position.copy(this.point(ctx.at));
        world.add(e);
        break;
      }
      case "sprite": {
        // Screen space, like numbers and rings: the art reads at its drawn size.
        const spec = spriteSpec(layer);
        if (!spec) break;
        const p = this.screen(ctx.at);
        const urls = spec.frames.map((f) => imageUrl(runtime.content, f));
        const el = this.div(
          `left:${p.x + spec.offset[0]}px;top:${p.y + spec.offset[1]}px;transform-origin:0 0;z-index:1001${spec.additive ? ";mix-blend-mode:screen" : ""}`,
        );
        if (!el || typeof document === "undefined") break;
        const img = document.createElement("img");
        img.style.cssText = "display:block;transform:translate(-50%,-50%)";
        el.appendChild(img);
        // Frames load ahead so the flipbook doesn't flicker.
        for (const u of urls.slice(1)) new Image().src = u;
        const show = (ms: number) => {
          const s = spriteAt(spec, ms);
          const url = urls[s.frame] ?? "";
          if (img.getAttribute("src") !== url) img.src = url;
          el.style.transform = `rotate(${spec.angle}deg) scale(${s.scale})`;
          el.style.opacity = String(s.alpha);
        };
        show(0);
        loop.tween({
          duration: spec.duration,
          update: (k) => show(k * spec.duration),
          done: () => el.remove(),
        });
        break;
      }
      case "number": {
        const raw = resolveBinding(layer.value ?? null, ctx as never, {});
        const label = `+${raw === undefined || raw === null ? "" : String(raw)}`.replace(
          /^\+([+-])/,
          "$1",
        );
        const style = obj(obj(tokens.text)?.[str(layer.style) ?? "number"]) ?? {};
        const family =
          str(obj(tokens.font)?.[str(style.font) ?? ""]) ?? str(style.font) ?? "sans-serif";
        const fill = color(tokens, style.color) ?? color(tokens, layer.color) ?? WHITE;
        const stroke = num(style.stroke) ?? 0;
        const strokeColor = color(tokens, style.strokeColor) ?? color(tokens, "outline");
        const p = this.screen(ctx.at);
        const el = this.div(
          `left:${p.x}px;top:${p.y}px;transform:translate(-50%,-50%);white-space:pre;z-index:1001;font:${num(style.size) ?? 36}px ${fontStack(family)};color:${fill.css};${stroke && strokeColor ? `-webkit-text-stroke:${stroke}px ${strokeColor.css};paint-order:stroke fill;` : ""}`,
        );
        if (!el) break;
        el.textContent = label;
        const s = num(layer.scale) ?? 1;
        const from = num(layer.from) ?? 0.6;
        const rise = num(layer.rise) ?? 80;
        const pop = ease("backOut");
        const fall = ease("quadIn");
        loop.tween({
          duration,
          update: (k) => {
            const sc =
              s *
              (from + (1 - from) * pop(Math.min(1, (k * duration) / Math.min(160, duration / 3))));
            el.style.transform = `translate(-50%, calc(-50% - ${rise * fall(k)}px)) scale(${sc})`;
            el.style.opacity = String(1 - fall(k));
          },
          done: () => el.remove(),
        });
        break;
      }
      case "ring": {
        const c = color(tokens, layer.color) ?? WHITE;
        const [r0, r1] = pair(layer.radius) ?? [10, 120];
        const width = num(layer.width) ?? 6;
        const p = this.screen(ctx.at);
        const el = this.div(
          `left:${p.x}px;top:${p.y}px;border-radius:50%;border:${width}px solid ${c.css};box-sizing:border-box;z-index:1001`,
        );
        if (!el) break;
        const fn = ease("quadOut");
        loop.tween({
          duration,
          update: (k) => {
            const r = r0 + (r1 - r0) * fn(k);
            el.style.cssText += `;width:${r * 2}px;height:${r * 2}px;margin:${-r}px 0 0 ${-r}px;opacity:${(1 - fn(k)) * c.alpha}`;
          },
          done: () => el.remove(),
        });
        break;
      }
      case "camera": {
        const cam = this.view.camera() as PerspectiveCamera;
        if (!("zoom" in cam)) break;
        const z0 = cam.zoom;
        const z1 = z0 * (num(layer.zoom) ?? 1.1);
        const fn = ease(str(layer.ease));
        loop.tween({
          duration,
          update: (k) => {
            cam.zoom = z0 + (z1 - z0) * fn(k < 0.5 ? k * 2 : 2 - k * 2);
            cam.updateProjectionMatrix();
          },
          done: () => {
            cam.zoom = z0;
            cam.updateProjectionMatrix();
          },
        });
        break;
      }
      case "sound": {
        const id = str(layer.sound) ?? str(layer.event) ?? str(layer.id);
        if (id) this.view.sound(id);
        break;
      }
      case "trail": {
        const t = this.target(feel, layer, ctx);
        const world = this.view.world();
        if (!isObject3D(t) || !world) break;
        this.trail(t, world, color(tokens, layer.color) ?? WHITE, duration);
        break;
      }
      default:
        runtime.warn(`unknown feel layer type ${JSON.stringify(layer.type)}`);
    }
  }

  /** A short line following `t` for `duration`, then fading out. */
  private trail(t: Object3D, world: Object3D, c: Color, duration: number): void {
    const n = 24;
    const pos = new Float32Array(n * 3);
    const start = t.getWorldPosition(new Vector3());
    for (let i = 0; i < n; i++) pos.set(start.toArray(), i * 3);
    const geo = new BufferGeometry();
    geo.setAttribute("position", new BufferAttribute(pos, 3));
    const mat = new LineBasicMaterial({ color: c.hex, transparent: true, opacity: c.alpha });
    const line = new Line(geo, mat);
    line.frustumCulled = false;
    world.add(line);
    const p = new Vector3();
    const fade = 250;
    const total = duration + fade;
    this.ctx.loop.tween({
      duration: total,
      update: (k) => {
        pos.copyWithin(3, 0, (n - 1) * 3);
        pos.set(t.getWorldPosition(p).toArray(), 0);
        (geo.attributes.position as BufferAttribute).needsUpdate = true;
        mat.opacity = c.alpha * Math.min(1, (total - k * total) / fade);
      },
      done: () => {
        line.removeFromParent();
        geo.dispose();
        mat.dispose();
      },
    });
  }
}
