/**
 * Textures, text and models for the Three adapter, loaded the first time content asks. Textures
 * are cached by URL and shared between nodes; models load through `GLTFLoader`, imported lazily so
 * games without models never bundle it.
 */
import type { AnimationClip, Object3D } from "three";
import { CanvasTexture, Group, SRGBColorSpace, Texture } from "three";
import type { Content } from "../core/content";
import { imageUrl } from "../core/content";
import type { JsonObject } from "../core/json";
import { num, obj, str } from "../core/json";
import { fontStack } from "../core/measure";
import type { IssueDetail } from "../core/store";
import { color, modelUrl } from "./util";

type Gltf = { scene: Object3D; animations: AnimationClip[] };

export class Assets {
  private textures = new Map<string, Texture>();
  private models = new Map<string, Promise<Gltf | undefined>>();
  private failed = new Set<string>();

  constructor(
    private readonly content: () => Content,
    /** Reports a file that failed to load (the runtime's `warn`, so Mosim's checks see it). */
    private readonly report: (message: string, detail: IssueDetail) => void = (m) =>
      console.warn(`[mosim] ${m}`),
  ) {}

  /**
   * The texture for an image path. Returned at once (empty until loaded); `onLoad` runs when the
   * image is ready (right away when it already is), with its pixel size.
   */
  texture(path: string, onLoad?: (w: number, h: number) => void): Texture {
    const url = imageUrl(this.content(), path);
    let tex = this.textures.get(url);
    const ready = (t: Texture) => {
      const img = t.image as { width?: number; height?: number } | null;
      if (img?.width && img.height) onLoad?.(img.width, img.height);
    };
    if (tex) {
      if (tex.image) ready(tex);
      else if (onLoad)
        tex.userData.waiting = [...(tex.userData.waiting ?? []), () => ready(tex as Texture)];
      return tex;
    }
    tex = new Texture();
    tex.colorSpace = SRGBColorSpace;
    tex.userData.waiting = onLoad ? [() => ready(tex as Texture)] : [];
    this.textures.set(url, tex);
    if (typeof Image !== "undefined" && !this.failed.has(url)) {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        const t = tex as Texture;
        t.image = img;
        t.needsUpdate = true;
        for (const cb of t.userData.waiting as (() => void)[]) cb();
        t.userData.waiting = [];
      };
      img.onerror = () => {
        this.failed.add(url);
        this.report(`could not load image ${path} (${url})`, { code: "asset.load", node: path });
      };
      img.src = url;
    }
    return tex;
  }

  /** A model's scene graph, cloned per call. Resolves undefined when it can't load. */
  async model(path: string): Promise<Object3D | undefined> {
    return (await this.gltf(path))?.scene;
  }

  /**
   * A model with its animation clips; the scene is cloned per call with `SkeletonUtils` so
   * skinned meshes keep their bones.
   */
  async gltf(path: string): Promise<Gltf | undefined> {
    const url = modelUrl(this.content(), path);
    let p = this.models.get(url);
    if (!p) {
      p = import("three/examples/jsm/loaders/GLTFLoader.js")
        .then(({ GLTFLoader }) => new GLTFLoader().loadAsync(url) as Promise<Gltf>)
        .catch((err: unknown) => {
          this.report(
            `could not load model ${path} (${url}): ${err instanceof Error ? err.message : String(err)}`,
            { code: "asset.load", node: path },
          );
          return undefined;
        });
      this.models.set(url, p);
    }
    const gltf = await p;
    if (!gltf) return undefined;
    const { clone } = await import("three/examples/jsm/utils/SkeletonUtils.js");
    return { scene: clone(gltf.scene), animations: gltf.animations };
  }
}

export interface TextImage {
  texture: Texture;
  /** Canvas size in CSS px. */
  w: number;
  h: number;
}

/** Renders `text` with a token style (`tokens.text[style]`) to a canvas texture. */
export function textTexture(
  content: Content,
  node: JsonObject,
  text: string,
  fontSize?: number,
): TextImage | undefined {
  if (typeof document === "undefined") return undefined;
  const tokens = content.tokens;
  const style = obj(obj(tokens.text)?.[str(node.style) ?? ""]) ?? {};
  const fontKey = str(style.font);
  const family = str(obj(tokens.font)?.[fontKey ?? ""]) ?? fontKey ?? "sans-serif";
  const size = fontSize ?? num(node.fontSize) ?? num(style.size) ?? 32;
  const fill = color(tokens, style.color) ?? color(tokens, node.color);
  const stroke = num(style.stroke) ?? 0;
  const strokeColor = color(tokens, style.strokeColor) ?? color(tokens, "outline");
  const font = `${size}px ${fontStack(family)}`;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return undefined;
  ctx.font = font;
  const lines = text.split("\n");
  const pad = stroke + 4;
  const w = Math.ceil(Math.max(1, ...lines.map((l) => ctx.measureText(l).width)) + pad * 2);
  const lineH = size * 1.2;
  const h = Math.ceil(lines.length * lineH + pad * 2);
  const dpr = Math.min(2, globalThis.devicePixelRatio || 1);
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  ctx.scale(dpr, dpr);
  ctx.font = font;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.lineJoin = "round";
  lines.forEach((line, i) => {
    const y = pad + lineH * (i + 0.5);
    if (stroke > 0 && strokeColor) {
      ctx.strokeStyle = strokeColor.css;
      ctx.lineWidth = stroke * 2;
      ctx.strokeText(line, w / 2, y);
    }
    ctx.fillStyle = fill?.css ?? "#ffffff";
    ctx.fillText(line, w / 2, y);
  });
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  return { texture, w, h };
}

/** An empty group a model is added into when it loads. */
export function modelHolder(assets: Assets, path: string, onLoad?: (o: Object3D) => void): Group {
  const g = new Group();
  g.name = "model";
  void assets.model(path).then((m) => {
    if (!m) return;
    g.add(m);
    onLoad?.(m);
  });
  return g;
}
