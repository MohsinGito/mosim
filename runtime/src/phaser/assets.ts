/**
 * Asset helpers for the Phaser adapter: token colours, and textures/sounds loaded on demand.
 * Texture keys are the content path (`ui/gem.png`), so a game that preloads with the same keys
 * (as Phaser games usually do in a boot scene) never waits. An image packed into a sprite sheet
 * (`sheets.json`) draws from the sheet: key = the sheet's name, frame = the path without `.png`,
 * the same texture the game's own `this.load.multiatlas` makes.
 */
import type Phaser from "phaser";
import type { Content } from "../core/content";
import { audioUrl, imageUrl, sheetFrame, sheetsUrl } from "../core/content";
import type { Json, JsonObject } from "../core/json";
import { obj, str } from "../core/json";
import type { IssueDetail } from "../core/store";

export interface Color {
  color: number;
  alpha: number;
  css: string;
}

/** A colour from a token name (`flame`) or hex (`#RGB`, `#RRGGBB`, `#RRGGBBAA`). */
export function color(tokens: JsonObject, value: Json | undefined): Color | undefined {
  let v = str(value);
  if (!v) return undefined;
  const named = str(obj(tokens.color)?.[v]);
  if (named) v = named;
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v);
  if (!m?.[1]) return undefined;
  let hex = m[1];
  if (hex.length === 3) hex = [...hex].map((c) => c + c).join("");
  const color = Number.parseInt(hex.slice(0, 6), 16);
  const alpha = hex.length === 8 ? Number.parseInt(hex.slice(6), 16) / 255 : 1;
  return { color, alpha, css: `#${hex.slice(0, 6)}` };
}

/** Where an image is drawn from: a texture key, and its frame in a sheet. */
export interface TextureRef {
  key: string;
  frame?: string;
}

/**
 * Queues every packed sprite sheet (or only `names`) on the scene's loader; call it in
 * `preload`. Each loads as a multi-atlas under its sheet name, so `this.add.image(x, y, "ui",
 * "ui/gem")` draws `ui/gem.png` from it.
 */
export function loadSheets(scene: Phaser.Scene, content: Content, names?: string[]): void {
  const base = sheetsUrl(content);
  // Phaser's loader loses sight of a multi-atlas between its JSON and its images, so a second
  // ask for a sheet still loading would add it twice ("Texture key already in use").
  const loading = loadingSheets.get(scene.textures) ?? new Set<string>();
  loadingSheets.set(scene.textures, loading);
  for (const name of names ?? Object.keys(content.sheets.sheets)) {
    if (!content.sheets.sheets[name] || scene.textures.exists(name) || loading.has(name)) continue;
    loading.add(name);
    const done = () => loading.delete(name);
    scene.textures.once(`addtexture-${name}`, done);
    scene.load.once("complete", done);
    scene.load.multiatlas(name, `${base}${name}.json`, base);
  }
}

/** Sheets asked for and not loaded yet, per game. */
const loadingSheets = new WeakMap<Phaser.Textures.TextureManager, Set<string>>();

/** The frame `ui/gem` in a texture the game already loaded as `ui`, for `ui/gem.png`. */
export function loadedFrame(scene: Phaser.Scene, path: string): TextureRef | undefined {
  const slash = path.indexOf("/");
  if (slash <= 0) return undefined;
  const key = path.slice(0, slash);
  const frame = path.replace(/\.png$/i, "");
  return scene.textures.exists(key) && scene.textures.get(key).has(frame)
    ? { key, frame }
    : undefined;
}

/** Loads textures and audio the first time content asks for them. */
export class Assets {
  private waiting = new Map<string, Array<() => void>>();
  /** Files that failed once; they aren't requested again (one warning, not one per tap). */
  private failed = new Set<string>();

  constructor(
    private readonly content: () => Content,
    /** Reports a file that failed to load (the runtime's `warn`, so Mosim's checks see it). */
    private readonly report: (message: string, detail: IssueDetail) => void = (m) =>
      console.warn(`[content] ${m}`),
  ) {}

  /**
   * The texture (and sheet frame) to draw an image with once it is ready; otherwise starts
   * loading it and calls `onReady` later. A packed image loads its sheet; a frame the sheet
   * doesn't have yet (packed before the image changed) loads the file.
   */
  texture(scene: Phaser.Scene, path: string, onReady: () => void): TextureRef | undefined {
    if (scene.textures.exists(path)) return { key: path };
    const content = this.content();
    const packed = sheetFrame(content, path);
    if (packed && !this.failed.has(`multiatlas:${packed.sheet}`)) {
      const { sheet, frame } = packed;
      if (!scene.textures.exists(sheet)) {
        const base = sheetsUrl(content);
        this.queue(scene, `multiatlas:${sheet}`, onReady, () => {
          scene.load.multiatlas(sheet, `${base}${sheet}.json`, base);
        });
        return undefined;
      }
      if (scene.textures.get(sheet).has(frame)) return { key: sheet, frame };
    }
    // A sheet the game loaded itself, named after the image's folder (`ui/gem.png` → `ui`, `ui/gem`).
    const own = loadedFrame(scene, path);
    if (own) return own;
    this.queue(scene, `image:${path}`, onReady, () => {
      scene.load.image(path, imageUrl(content, path));
    });
    return undefined;
  }

  /** A sprite sheet cut into `w`×`h` frames; its key is `<path>#<w>x<h>`. */
  sheet(
    scene: Phaser.Scene,
    path: string,
    w: number,
    h: number,
    onReady: () => void,
  ): string | undefined {
    const key = `${path}#${w}x${h}`;
    if (scene.textures.exists(key)) return key;
    this.queue(scene, `spritesheet:${key}`, onReady, () => {
      scene.load.spritesheet(key, imageUrl(this.content(), path), {
        frameWidth: w,
        frameHeight: h,
      });
    });
    return undefined;
  }

  audio(scene: Phaser.Scene, path: string, onReady: () => void): boolean {
    if (scene.cache.audio.exists(path)) return true;
    this.queue(scene, `audio:${path}`, onReady, () => {
      scene.load.audio(path, audioUrl(this.content(), path));
    });
    return false;
  }

  private queue(scene: Phaser.Scene, id: string, onReady: () => void, add: () => void): void {
    if (this.failed.has(id)) return;
    const list = this.waiting.get(id);
    if (list) {
      list.push(onReady);
      return;
    }
    this.waiting.set(id, [onReady]);
    const [type, key] = [id.slice(0, id.indexOf(":")), id.slice(id.indexOf(":") + 1)];
    const done = () => {
      const cbs = this.waiting.get(id) ?? [];
      this.waiting.delete(id);
      for (const cb of cbs) cb();
    };
    scene.load.once(`filecomplete-${type}-${key}`, done);
    const onError = (file: Phaser.Loader.File) => {
      if (file.key !== key) return;
      scene.load.off("loaderror", onError);
      this.report(`could not load ${type} ${key} (${String(file.url)})`, {
        code: "asset.load",
        node: key,
      });
      this.waiting.delete(id);
      this.failed.add(id);
    };
    scene.load.on("loaderror", onError);
    scene.load.once(`filecomplete-${type}-${key}`, () => scene.load.off("loaderror", onError));
    add();
    if (!scene.load.isLoading()) scene.load.start();
  }
}
