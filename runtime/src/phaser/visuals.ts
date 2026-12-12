/**
 * Phaser objects for the leaf node types (doc 03): `text`, `slice`, `sprite`, `shape`,
 * `particles`. Shared by UI layouts and world actors. Every visual is centred on (0, 0) of its
 * holder container, so scaling and feel effects pivot around the middle.
 */
import Phaser from "phaser";
import type { Content } from "../core/content";
import type { JsonObject } from "../core/json";
import { num, obj, pair, quad, str } from "../core/json";
import { fontStack } from "../core/measure";
import type { Assets } from "./assets";
import { color } from "./assets";

export type Visual =
  | Phaser.GameObjects.Text
  | Phaser.GameObjects.NineSlice
  | Phaser.GameObjects.Image
  | Phaser.GameObjects.Graphics
  | Phaser.GameObjects.Particles.ParticleEmitter
  /** A character: a Sprite, or a rig (a Container). */
  | Phaser.GameObjects.Container;

export interface VisualCtx {
  scene: Phaser.Scene;
  content: Content;
  assets: Assets;
  /** Called when a texture the visual needed has loaded, so it can be rebuilt. */
  retry: () => void;
  /** Real pixels per design pixel, so text renders crisp under the UI scale. */
  resolution: number;
}

/** What a visual should look like now: the node plus its resolved values. */
export interface VisualSpec {
  type: string;
  node: JsonObject;
  /** Box size in local units, when the node has one (UI rects, shape `size`). */
  size?: [number, number];
  text?: string;
  fontSize?: number;
  lineHeight?: number;
  /** A resolved `image` (bindings already applied). */
  image?: string;
}

export const DOT_TEXTURE = "__mosim_dot";

export function ensureDot(scene: Phaser.Scene): void {
  if (scene.textures.exists(DOT_TEXTURE)) return;
  const g = scene.make.graphics({ x: 0, y: 0 }, false);
  g.fillStyle(0xffffff, 1).fillCircle(8, 8, 8);
  g.generateTexture(DOT_TEXTURE, 16, 16);
  g.destroy();
}

const PARTICLE_PRESETS: Record<
  string,
  { tint: number[]; speed: [number, number]; gravity: number; life: number }
> = {
  embers: { tint: [0xff9a3c, 0xffd27a, 0xff6a2c], speed: [60, 220], gravity: -80, life: 700 },
  sparks: { tint: [0xffffff, 0xfff3dc], speed: [200, 420], gravity: 300, life: 450 },
  snow: { tint: [0xffffff, 0xdff3ff], speed: [20, 80], gravity: 40, life: 1600 },
  confetti: {
    tint: [0xff6b6b, 0xffd93d, 0x6bcb77, 0x4d96ff],
    speed: [180, 380],
    gravity: 500,
    life: 1100,
  },
};

export function particleConfig(
  preset: string | undefined,
): Phaser.Types.GameObjects.Particles.ParticleEmitterConfig {
  const p = PARTICLE_PRESETS[preset ?? ""] ?? PARTICLE_PRESETS.embers;
  if (!p) return {};
  return {
    speed: { min: p.speed[0], max: p.speed[1] },
    angle: { min: 0, max: 360 },
    gravityY: p.gravity,
    lifespan: p.life,
    scale: { start: 0.6, end: 0 },
    alpha: { start: 1, end: 0 },
    tint: p.tint,
    emitting: false,
  };
}

function radiusOf(tokens: JsonObject, v: unknown, w: number, h: number): number {
  const n = num(v) ?? num(obj(tokens.radius)?.[str(v) ?? ""]) ?? 0;
  return Math.min(n, w / 2, h / 2);
}

export function textStyle(
  content: Content,
  node: JsonObject,
  fontSize: number | undefined,
  resolution: number,
): Phaser.Types.GameObjects.Text.TextStyle {
  const tokens = content.tokens;
  const style = obj(obj(tokens.text)?.[str(node.style) ?? ""]) ?? {};
  const fontKey = str(style.font);
  const family = str(obj(tokens.font)?.[fontKey ?? ""]) ?? fontKey ?? "sans-serif";
  const fill = color(tokens, style.color) ?? color(tokens, node.color);
  const stroke = color(tokens, style.strokeColor) ?? color(tokens, "outline");
  const strokeWidth = num(style.stroke) ?? 0;
  const size = fontSize ?? num(style.size) ?? num(node.fontSize) ?? 24;
  const align = str(node.align) ?? str(style.align) ?? "center";
  return {
    fontFamily: fontStack(family),
    fontSize: `${size}px`,
    ...(style.weight !== undefined ? { fontStyle: String(style.weight) } : {}),
    color: fill?.css ?? "#ffffff",
    ...(strokeWidth > 0 && stroke ? { stroke: stroke.css, strokeThickness: strokeWidth } : {}),
    align,
    resolution,
  };
}

/** Left or right text sits on its box's edge; centred text in the middle. */
function alignInBox(
  t: Phaser.GameObjects.Text,
  content: Content,
  node: JsonObject,
  w: number,
): void {
  const style = obj(obj(content.tokens.text)?.[str(node.style) ?? ""]);
  const align = str(node.align) ?? str(style?.align) ?? "center";
  const ox = align === "left" ? 0 : align === "right" ? 1 : 0.5;
  t.setOrigin(ox, 0.5).setX((ox - 0.5) * w);
}

/** Builds the Phaser object for a leaf node, or undefined for `group`, `stack`, `slot`, `actor`. */
export function createVisual(ctx: VisualCtx, spec: VisualSpec): Visual | undefined {
  const { scene, content } = ctx;
  const node = spec.node;
  const [w, h] = spec.size ?? [0, 0];
  switch (spec.type) {
    case "text": {
      const t = scene.add.text(
        0,
        0,
        spec.text ?? "",
        textStyle(content, node, spec.fontSize, ctx.resolution),
      );
      alignInBox(t, content, node, w);
      if (spec.lineHeight && spec.fontSize)
        t.setLineSpacing(spec.fontSize * (spec.lineHeight - 1.15));
      return t;
    }
    case "slice": {
      const slice = content.slices[str(node.slice) ?? ""];
      const image = str(slice?.image);
      if (!slice || !image) return shapeFallback(ctx, w, h);
      const tex = ctx.assets.texture(scene, image, ctx.retry);
      if (!tex) return shapeFallback(ctx, w, h);
      const [t, r, b, l] = quad(slice.insets) ?? [0, 0, 0, 0];
      const k = sliceScale(slice);
      const tile = slice.fill === "tile";
      // Insets are image px; `scale` draws the whole slice smaller (art made at 2x), corners too.
      const box = scene.add
        .nineslice(0, 0, tex.key, tex.frame, (w || 1) / k, (h || 1) / k, l, r, t, b, tile, tile)
        .setScale(k);
      const tint = color(content.tokens, node.tint);
      if (tint) box.setTint(tint.color);
      return box.setData("mosim:slice", sliceKey(node));
    }
    case "sprite": {
      if (typeof node.character === "string") {
        const visual = characterVisual?.(ctx, spec);
        visual?.setData(CHARACTER_SOURCE, characterSource(ctx, spec));
        return visual;
      }
      const image = spec.image ?? str(node.image);
      const tex = image ? ctx.assets.texture(scene, image, ctx.retry) : undefined;
      if (!tex) return undefined;
      const frame = node.frame;
      const img = scene.add.image(
        0,
        0,
        tex.key,
        typeof frame === "string" || typeof frame === "number" ? frame : tex.frame,
      );
      const tint = color(content.tokens, node.tint);
      if (tint) img.setTint(tint.color);
      img.setFlip(
        node.flipX === true || node.flip === "x" || node.flip === "xy",
        node.flipY === true || node.flip === "y" || node.flip === "xy",
      );
      if (spec.size) fitImage(img, w, h, str(obj(node.rect)?.fit) ?? str(node.fit) ?? "contain");
      return img;
    }
    case "shape": {
      const size = spec.size ?? pair(node.size) ?? [64, 64];
      return drawShape(scene.add.graphics(), content.tokens, node, size[0], size[1]);
    }
    case "particles": {
      ensureDot(scene);
      return scene.add.particles(0, 0, DOT_TEXTURE, particleConfig(str(node.preset)));
    }
    default:
      return undefined;
  }
}

/**
 * Draws `sprite` nodes that name a `character` (registered sprite sheets and rigs). Games that
 * use characters turn it on (`useCharacters()`); the rest never load that code.
 */
export type CharacterVisual = (ctx: VisualCtx, spec: VisualSpec) => Visual | undefined;

let characterVisual: CharacterVisual | undefined;

const CHARACTER_SOURCE = "mosim:characterSource";

/** What a character visual is drawn from: its node, its definition and its rig. */
function characterSource(ctx: VisualCtx, spec: VisualSpec): unknown[] {
  const id = str(spec.node.character) ?? "";
  return [JSON.stringify([spec.node, spec.size]), ctx.content.characters[id], ctx.content.rigs[id]];
}

export function setCharacterVisual(fn: CharacterVisual): void {
  characterVisual = fn;
}

export function shapeFallback(ctx: VisualCtx, w: number, h: number): Phaser.GameObjects.Graphics {
  const g = ctx.scene.add.graphics();
  g.fillStyle(0x888888, 0.25).fillRect(-w / 2, -h / 2, w, h);
  return g;
}

export function fitImage(img: Phaser.GameObjects.Image, w: number, h: number, fit: string): void {
  const iw = img.frame.realWidth || 1;
  const ih = img.frame.realHeight || 1;
  if (fit === "stretch") img.setDisplaySize(w, h);
  else if (fit === "none") img.setScale(1);
  else {
    const s = fit === "cover" ? Math.max(w / iw, h / ih) : Math.min(w / iw, h / ih);
    img.setScale(s);
  }
}

export function drawShape(
  g: Phaser.GameObjects.Graphics,
  tokens: JsonObject,
  node: JsonObject,
  w: number,
  h: number,
): Phaser.GameObjects.Graphics {
  g.clear();
  const kind = str(node.shape) ?? "rect";
  const fill = color(tokens, node.fill);
  const stroke = color(tokens, node.stroke);
  const sw = num(node.strokeWidth) ?? (stroke ? 2 : 0);
  const r = radiusOf(tokens, node.radius ?? (kind === "rounded" ? "m" : 0), w, h);
  const paint = (mode: "fill" | "stroke") => {
    if (kind === "circle" || kind === "ellipse") {
      if (mode === "fill") g.fillEllipse(0, 0, w, h);
      else g.strokeEllipse(0, 0, w, h);
    } else if (r > 0) {
      if (mode === "fill") g.fillRoundedRect(-w / 2, -h / 2, w, h, r);
      else g.strokeRoundedRect(-w / 2, -h / 2, w, h, r);
    } else if (mode === "fill") g.fillRect(-w / 2, -h / 2, w, h);
    else g.strokeRect(-w / 2, -h / 2, w, h);
  };
  if (fill) {
    g.fillStyle(fill.color, fill.alpha);
    paint("fill");
  }
  if (stroke && sw > 0) {
    g.lineStyle(sw, stroke.color, stroke.alpha);
    paint("stroke");
  }
  // The editor's box takes in the outline's outer half.
  g.setData("mosim:pad", stroke && sw > 0 ? sw / 2 : 0);
  return g;
}

/** What a slice is drawn from; a change rebuilds it. */
const sliceKey = (node: JsonObject): string => `${str(node.slice) ?? ""}|${str(node.tint) ?? ""}`;

function sliceScale(slice: JsonObject | undefined): number {
  const k = num(slice?.scale) ?? 1;
  return k > 0 ? k : 1;
}

/** Updates a visual in place when only its box or text changed; false means rebuild it. */
export function updateVisual(ctx: VisualCtx, visual: Visual, spec: VisualSpec): boolean {
  const [w, h] = spec.size ?? [0, 0];
  if (visual instanceof Phaser.GameObjects.Text && spec.type === "text") {
    if (visual.text !== (spec.text ?? "")) visual.setText(spec.text ?? "");
    visual.setStyle(textStyle(ctx.content, spec.node, spec.fontSize, ctx.resolution));
    alignInBox(visual, ctx.content, spec.node, w);
    return true;
  }
  if (visual instanceof Phaser.GameObjects.NineSlice && spec.type === "slice") {
    const k = sliceScale(ctx.content.slices[str(spec.node.slice) ?? ""]);
    if (visual.scaleX !== k || visual.getData("mosim:slice") !== sliceKey(spec.node)) return false;
    if (visual.width !== (w || 1) / k || visual.height !== (h || 1) / k)
      visual.setSize((w || 1) / k, (h || 1) / k);
    return true;
  }
  if (visual instanceof Phaser.GameObjects.Graphics && spec.type === "shape") {
    drawShape(visual, ctx.content.tokens, spec.node, w || 64, h || 64);
    return true;
  }
  if (spec.type === "sprite" && typeof spec.node.character === "string") {
    // Kept while nothing it is drawn from changed, so a data update doesn't restart its animation.
    const was = visual.getData(CHARACTER_SOURCE) as unknown[] | undefined;
    const now = characterSource(ctx, spec);
    return was?.length === now.length && was.every((v, i) => v === now[i]);
  }
  if (visual instanceof Phaser.GameObjects.Image && spec.type === "sprite") {
    const image = spec.image ?? str(spec.node.image);
    if (visual.texture.key !== image) return false;
    if (spec.size) fitImage(visual, w, h, str(obj(spec.node.rect)?.fit) ?? "contain");
    return true;
  }
  return false;
}
