/**
 * The Phaser feel player: plays a `*.feel.json` timeline (doc 03) on a target. Layers start at
 * `t` ms and run for `duration`. Targets: `ctx.at` (an object or a point), a bound node inside it
 * (`lid`), `camera` or `screen`. `particles` and `sprite` can draw the game's effect art.
 */
import Phaser from "phaser";
import { artImages, spriteAt, spriteSpec } from "../core/feelArt";
import { isNeutral, readKnobs, scaleLayer } from "../core/feelProfile";
import { missingTarget, SPECIAL_TARGETS } from "../core/feelTargets";
import type { JsonObject } from "../core/json";
import { num, obj, pair, str } from "../core/json";
import { resolveBinding } from "../core/layout";
import type { ContentStore } from "../core/store";
import { noteLayer } from "../core/take";
import type { Assets, TextureRef } from "./assets";
import { color } from "./assets";
import { DOT_TEXTURE, ensureDot, particleConfig, textStyle } from "./visuals";
import { findNode } from "./world";

export type At = Phaser.GameObjects.GameObject | { x: number; y: number };

export interface MomentCtx {
  /** Where it plays: a game object, a UI node from `handle.get()`, or a world point. */
  at?: At;
  /** Values for `@bindings` in layers (`"value": "@amount"`). */
  [key: string]: unknown;
}

type Transformable = Phaser.GameObjects.GameObject & Phaser.GameObjects.Components.Transform;

function isTransformable(go: unknown): go is Transformable {
  return go instanceof Phaser.GameObjects.GameObject && "x" in go && "scaleX" in go;
}

const EASES: Record<string, string> = {
  linear: "Linear",
  quadIn: "Quad.easeIn",
  quadOut: "Quad.easeOut",
  quadInOut: "Quad.easeInOut",
  cubicOut: "Cubic.easeOut",
  sineInOut: "Sine.easeInOut",
  backOut: "Back.easeOut",
  backIn: "Back.easeIn",
  elasticOut: "Elastic.easeOut",
  bounceOut: "Bounce.easeOut",
  expoOut: "Expo.easeOut",
};

function ease(name: string | undefined, fallback = "Quad.easeOut"): string {
  return (name && EASES[name]) ?? name ?? fallback;
}

export class FeelPlayer {
  /** Real-time timers (hitstop and slowmo must not be slowed by themselves). */
  private timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly scene: Phaser.Scene,
    private readonly runtime: ContentStore,
    private readonly sound: (id: string) => void,
    /** Makes a screen-space object drawn above the world without camera zoom. */
    private readonly overlay: <T extends Phaser.GameObjects.GameObject>(make: () => T) => T,
    private readonly assets: Assets,
  ) {
    scene.events.once("shutdown", () => {
      for (const t of this.timers) clearTimeout(t);
      this.timers.clear();
    });
  }

  play(feel: JsonObject, ctx: MomentCtx = {}): void {
    const layers = Array.isArray(feel.layers) ? feel.layers : [];
    const knobs = readKnobs(this.runtime.content.feelProfile);
    const neutral = isNeutral(knobs);
    for (const l of layers) {
      const authored = obj(l);
      if (!authored) continue;
      const layer = neutral ? authored : scaleLayer(authored, knobs);
      const t = num(layer.t) ?? 0;
      const run = () => this.layer(feel, layer, ctx);
      if (t <= 0) run();
      else this.later(t, run);
    }
  }

  private later(ms: number, fn: () => void): void {
    const id = setTimeout(() => {
      this.timers.delete(id);
      if (this.scene.sys.isActive() || this.scene.sys.isPaused()) fn();
    }, ms);
    this.timers.add(id);
  }

  /** Runs `run` once every image has loaded (now, when they already have). */
  private withTextures(paths: string[], run: (refs: TextureRef[]) => void): void {
    let done = false;
    const attempt = () => {
      if (done || !this.scene.sys.settings.active) return;
      const refs = paths.map((p) => this.assets.texture(this.scene, p, attempt));
      if (refs.every((r) => r !== undefined)) {
        done = true;
        run(refs as TextureRef[]);
      }
    };
    attempt();
  }

  /** The object a layer acts on: a named node inside `at`, else `at` itself. */
  private target(feel: JsonObject, layer: JsonObject, ctx: MomentCtx): Transformable | undefined {
    const at = ctx.at;
    const name = str(layer.target) ?? str(feel.target);
    if (at instanceof Phaser.GameObjects.GameObject) {
      if (name && !SPECIAL_TARGETS.has(name)) {
        const found = findNode(at, name);
        if (isTransformable(found)) return found;
        missingTarget(this.runtime, feel, name);
      }
      return isTransformable(at) ? at : undefined;
    }
    return undefined;
  }

  /** World point of `ctx.at` (centre of an object's bounds). */
  private point(ctx: MomentCtx): { x: number; y: number } {
    const at = ctx.at;
    if (at instanceof Phaser.GameObjects.GameObject) {
      const b = (at as unknown as Phaser.GameObjects.Components.GetBounds).getBounds?.();
      if (b) return { x: b.centerX, y: b.centerY };
      if (isTransformable(at)) return { x: at.x, y: at.y };
    }
    if (at && typeof at === "object" && "x" in at) return { x: at.x, y: at.y };
    const cam = this.scene.cameras.main;
    return { x: cam.worldView.centerX, y: cam.worldView.centerY };
  }

  private layer(feel: JsonObject, layer: JsonObject, ctx: MomentCtx): void {
    const scene = this.scene;
    const tokens = this.runtime.content.tokens;
    const duration = num(layer.duration) ?? 200;
    const cam = scene.cameras.main;
    noteLayer(this.runtime.dev, feel, layer);
    switch (str(layer.type)) {
      case "shake": {
        const px = num(layer.amount) ?? 6;
        cam.shake(duration, px / Math.max(cam.width, cam.height));
        break;
      }
      case "flash": {
        const c = color(tokens, layer.color) ?? { color: 0xffffff, alpha: 1, css: "#fff" };
        const rect = this.overlay(() =>
          scene.add
            .rectangle(
              0,
              0,
              scene.scale.width,
              scene.scale.height,
              c.color,
              num(layer.alpha) ?? 0.5,
            )
            .setOrigin(0)
            .setScrollFactor(0)
            .setDepth(1e6),
        );
        scene.tweens.add({ targets: rect, alpha: 0, duration, onComplete: () => rect.destroy() });
        break;
      }
      case "squash": {
        const t = this.target(feel, layer, ctx);
        if (!t) break;
        const a = num(layer.amount) ?? 0.12;
        const sx = t.scaleX;
        const sy = t.scaleY;
        scene.tweens.add({
          targets: t,
          scaleX: sx * (1 + a),
          scaleY: sy * (1 - a),
          duration: duration / 2,
          yoyo: true,
          ease: ease(str(layer.ease)),
          onComplete: () => t.setScale(sx, sy),
        });
        break;
      }
      case "punch": {
        const t = this.target(feel, layer, ctx);
        if (!t) break;
        const [dx, dy] = pair(layer.offset) ?? [0, -16];
        const x = t.x;
        const y = t.y;
        scene.tweens.add({
          targets: t,
          x: x + dx,
          y: y + dy,
          duration: duration / 2,
          yoyo: true,
          ease: ease(str(layer.ease), "Quad.easeOut"),
          onComplete: () => t.setPosition(x, y),
        });
        break;
      }
      case "tween": {
        const t = this.target(feel, layer, ctx);
        if (!t) break;
        const to = obj(layer.to) ?? {};
        const props: Record<string, number> = {};
        if (num(to.x) !== undefined) props.x = t.x + (num(to.x) ?? 0);
        if (num(to.y) !== undefined) props.y = t.y + (num(to.y) ?? 0);
        if (num(to.scale) !== undefined) {
          props.scaleX = num(to.scale) ?? 1;
          props.scaleY = num(to.scale) ?? 1;
        }
        if (num(to.alpha) !== undefined) props.alpha = num(to.alpha) ?? 1;
        if (num(to.angle) !== undefined) props.angle = t.angle + (num(to.angle) ?? 0);
        (t as unknown as Phaser.GameObjects.Components.Visible).setVisible?.(true);
        scene.tweens.add({ targets: t, ...props, duration, ease: ease(str(layer.ease)) });
        break;
      }
      case "hitstop":
        this.timeScale(0.0001, duration);
        break;
      case "slowmo":
        this.timeScale(num(layer.scale) ?? 0.3, duration);
        break;
      case "particles": {
        const p = this.point(ctx);
        const count = num(layer.count) ?? 12;
        const images = artImages(layer.image);
        if (images.length === 0) {
          ensureDot(scene);
          const emitter = scene.add.particles(
            p.x,
            p.y,
            DOT_TEXTURE,
            particleConfig(str(layer.preset)),
          );
          emitter.setDepth(1e5);
          emitter.explode(count);
          scene.time.delayedCall(duration + 2000, () => emitter.destroy());
          break;
        }
        // Drawn art: one emitter per texture, the count shared between them.
        const tint = color(tokens, layer.color)?.color;
        const size = num(layer.size) ?? 1;
        this.withTextures(images, (refs) => {
          const byKey = new Map<string, Array<string | undefined>>();
          for (const r of refs) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r.frame]);
          for (const [key, frames] of byKey) {
            const base = particleConfig(str(layer.preset));
            const emitter = scene.add.particles(p.x, p.y, key, {
              ...base,
              ...(frames.every((f) => f !== undefined) ? { frame: frames as string[] } : {}),
              scale: { start: size, end: size * 0.3 },
              rotate: { min: 0, max: 360 },
              tint: tint ?? 0xffffff,
              ...(str(layer.blend) === "add" ? { blendMode: "ADD" } : {}),
            });
            emitter.setDepth(1e5);
            emitter.explode(Math.max(1, Math.round((count * frames.length) / refs.length)));
            scene.time.delayedCall(duration + 2000, () => emitter.destroy());
          }
        });
        break;
      }
      case "sprite": {
        const spec = spriteSpec(layer);
        if (!spec) break;
        const p = this.point(ctx);
        const tint = color(tokens, layer.color)?.color;
        this.withTextures(spec.frames, (refs) => {
          const first = refs[0] as TextureRef;
          const img = scene.add
            .image(p.x + spec.offset[0], p.y + spec.offset[1], first.key, first.frame)
            .setDepth(1e5)
            .setAngle(spec.angle);
          if (tint !== undefined) img.setTint(tint);
          if (spec.additive) img.setBlendMode(Phaser.BlendModes.ADD);
          const show = (ms: number) => {
            const s = spriteAt(spec, ms);
            const r = refs[s.frame] as TextureRef;
            img.setTexture(r.key, r.frame).setScale(s.scale).setAlpha(s.alpha);
          };
          show(0);
          scene.tweens.addCounter({
            from: 0,
            to: spec.duration,
            duration: spec.duration,
            onUpdate: (tw) => show(tw.getValue() ?? 0),
            onComplete: () => img.destroy(),
          });
        });
        break;
      }
      case "number": {
        const p = this.point(ctx);
        const raw = resolveBinding(layer.value ?? null, ctx as never, {});
        const label = raw === undefined || raw === null ? "" : String(raw);
        const style = textStyle(
          this.runtime.content,
          { style: str(layer.style) ?? "number" },
          undefined,
          globalThis.devicePixelRatio || 1,
        );
        const text = scene.add
          .text(p.x, p.y, `+${label}`.replace(/^\+([+-])/, "$1"), style)
          .setOrigin(0.5)
          .setDepth(1e5);
        const s = num(layer.scale) ?? 1;
        text.setScale(s * (num(layer.from) ?? 0.6));
        scene.tweens.add({
          targets: text,
          scale: s,
          duration: Math.min(160, duration / 3),
          ease: "Back.easeOut",
        });
        scene.tweens.add({
          targets: text,
          y: p.y - (num(layer.rise) ?? 80),
          alpha: 0,
          duration,
          ease: "Quad.easeIn",
          onComplete: () => text.destroy(),
        });
        break;
      }
      case "ring": {
        const p = this.point(ctx);
        const c = color(tokens, layer.color) ?? { color: 0xffffff, alpha: 1, css: "#fff" };
        const [r0, r1] = pair(layer.radius) ?? [10, 120];
        const g = scene.add.graphics({ x: p.x, y: p.y }).setDepth(1e5);
        const state = { r: r0, a: 1 };
        scene.tweens.add({
          targets: state,
          r: r1,
          a: 0,
          duration,
          ease: "Quad.easeOut",
          onUpdate: () => {
            g.clear()
              .lineStyle(num(layer.width) ?? 6, c.color, state.a * c.alpha)
              .strokeCircle(0, 0, state.r);
          },
          onComplete: () => g.destroy(),
        });
        break;
      }
      case "camera": {
        const zoom = num(layer.zoom) ?? 1.1;
        const z0 = cam.zoom;
        cam.zoomTo(z0 * zoom, duration / 2, ease(str(layer.ease), "Quad.easeOut"));
        this.later(duration / 2, () => cam.zoomTo(z0, duration / 2));
        break;
      }
      case "sound": {
        const id = str(layer.sound) ?? str(layer.event) ?? str(layer.id);
        if (id) this.sound(id);
        break;
      }
      case "trail": {
        // A fading ribbon of dots behind the target while it moves.
        ensureDot(scene);
        const t = this.target(feel, layer, ctx);
        const p = this.point(ctx);
        const tint = color(this.runtime.content.tokens, layer.color)?.color ?? 0xffffff;
        const size = num(layer.size) ?? 0.6;
        const emitter = scene.add.particles(t ? 0 : p.x, t ? 0 : p.y, DOT_TEXTURE, {
          lifespan: num(layer.life) ?? 320,
          speed: 0,
          frequency: 16,
          quantity: 1,
          scale: { start: size, end: 0 },
          alpha: { start: 0.8, end: 0 },
          tint,
          blendMode: "ADD",
          ...(t ? { follow: t } : {}),
        });
        emitter.setDepth((t as unknown as { depth?: number })?.depth ?? 1e5);
        this.later(duration, () => emitter.stop());
        scene.time.delayedCall(duration + 1000, () => emitter.destroy());
        break;
      }
      default:
        this.runtime.warn(`unknown feel layer type ${JSON.stringify(layer.type)}`);
    }
  }

  private timeScale(scale: number, ms: number): void {
    const scene = this.scene;
    const prevTime = scene.time.timeScale;
    const prevTweens = scene.tweens.timeScale;
    const prevPhysics = (scene as { physics?: { world?: { timeScale: number } } }).physics?.world;
    scene.time.timeScale = scale;
    scene.tweens.timeScale = scale;
    const physicsPrev = prevPhysics?.timeScale;
    if (prevPhysics) prevPhysics.timeScale = 1 / Math.max(scale, 0.0001);
    this.later(ms, () => {
      scene.time.timeScale = prevTime;
      scene.tweens.timeScale = prevTweens;
      if (prevPhysics && physicsPrev !== undefined) prevPhysics.timeScale = physicsPrev;
    });
  }
}
