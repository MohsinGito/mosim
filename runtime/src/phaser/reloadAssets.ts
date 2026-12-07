/**
 * Asset files changed on disk (doc 25 Part E, dev only): reload them in place under the same key.
 * An image becomes a new texture with the same key and every object showing it switches to it
 * (same frame name); audio gets a new decoded buffer under the same key, so the next play uses it.
 *
 * A packed sheet (`mosim art pack`) that changed is fetched again and swapped under its name;
 * objects keep their frame.
 *
 * Not reloaded: grid sprite sheets (character animations hold the old frames), and audio when
 * the game runs on HTML5 audio (no decoder to hand). Those wait for the next page load.
 */
import type Phaser from "phaser";
import { audioUrl, imageUrl, sheetsUrl } from "../core/content";
import type { MosimGame } from "./plugin";

export interface AssetFile {
  kind: "image" | "audio" | "model";
  /** Relative to that asset folder, as content refers to it (`ui/gem.png`). */
  path: string;
}

function bust(url: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}t=${Date.now()}`;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`could not load ${url}`));
    img.src = bust(url);
  });
}

/** Every game object in a scene, containers walked. */
function everyObject(scene: Phaser.Scene): Phaser.GameObjects.GameObject[] {
  const out: Phaser.GameObjects.GameObject[] = [];
  const walk = (list: Phaser.GameObjects.GameObject[]) => {
    for (const go of list) {
      out.push(go);
      const kids = (go as Phaser.GameObjects.Container).list;
      if (Array.isArray(kids)) walk(kids);
    }
  };
  walk(scene.children.list);
  return out;
}

type Textured = Phaser.GameObjects.GameObject & {
  texture?: { key?: string };
  frame?: { name?: string | number };
  setTexture?: (key: string, frame?: string | number) => unknown;
};

async function reloadImage(g: MosimGame, path: string): Promise<number> {
  const textures = g.phaserGame.textures;
  if (!textures.exists(path)) return 0;
  const img = await loadImage(imageUrl(g.runtime.content, path));
  // Which objects show it, and on which frame, before the old texture goes.
  const users: Array<[Textured, string | number | undefined]> = [];
  for (const s of g.phaserGame.scene.getScenes(false)) {
    for (const go of everyObject(s) as Textured[]) {
      if (go.texture?.key === path && go.setTexture) users.push([go, go.frame?.name]);
    }
  }
  textures.remove(path);
  textures.addImage(path, img);
  for (const [go, frame] of users) {
    const name = frame !== undefined && textures.get(path).has(String(frame)) ? frame : undefined;
    go.setTexture?.(path, name);
  }
  return users.length;
}

/** Swaps a loaded sheet for its new pages and frames. Returns how many objects show it. */
async function reloadSheet(g: MosimGame, name: string): Promise<number> {
  const textures = g.phaserGame.textures;
  if (!textures.exists(name)) return 0;
  const base = sheetsUrl(g.runtime.content);
  const res = await fetch(bust(`${base}${name}.json`));
  if (!res.ok) throw new Error(`could not load sheet ${name} (${res.status})`);
  const data = (await res.json()) as { textures?: Array<{ image: string }> };
  const pages = data.textures ?? [];
  const images = await Promise.all(pages.map((p) => loadImage(base + p.image)));
  const users: Array<[Textured, string | number | undefined]> = [];
  for (const s of g.phaserGame.scene.getScenes(false)) {
    for (const go of everyObject(s) as Textured[]) {
      if (go.texture?.key === name && go.setTexture) users.push([go, go.frame?.name]);
    }
  }
  textures.remove(name);
  textures.addAtlasJSONArray(name, images, pages as never);
  for (const [go, frame] of users) {
    const keep = frame !== undefined && textures.get(name).has(String(frame)) ? frame : undefined;
    go.setTexture?.(name, keep);
  }
  return users.length;
}

/** Reloads packed sheets that changed (by name). Returns how many objects picked them up. */
export async function reloadSheets(g: MosimGame, names: string[]): Promise<number> {
  let count = 0;
  for (const name of names) {
    try {
      count += await reloadSheet(g, name);
    } catch (err) {
      g.runtime.warn(
        `could not reload sheet ${name}: ${err instanceof Error ? err.message : String(err)}`,
        { code: "asset.load", node: name },
      );
    }
  }
  return count;
}

async function reloadAudio(g: MosimGame, path: string): Promise<number> {
  const game = g.phaserGame;
  const context = (game.sound as unknown as { context?: BaseAudioContext }).context;
  if (!context || !game.cache.audio.exists(path)) return 0;
  const res = await fetch(bust(audioUrl(g.runtime.content, path)));
  if (!res.ok) throw new Error(`could not load ${path} (${res.status})`);
  const buffer = await context.decodeAudioData(await res.arrayBuffer());
  game.cache.audio.remove(path);
  game.cache.audio.add(path, buffer);
  return 1;
}

/** Reloads changed assets in place. Returns how many objects or sounds picked up the change. */
export async function reloadAssets(g: MosimGame, files: AssetFile[]): Promise<number> {
  let count = 0;
  for (const f of files) {
    try {
      if (f.kind === "image") count += await reloadImage(g, f.path);
      else if (f.kind === "audio") count += await reloadAudio(g, f.path);
    } catch (err) {
      g.runtime.warn(
        `could not reload ${f.path}: ${err instanceof Error ? err.message : String(err)}`,
        { code: "asset.load", node: f.path },
      );
    }
  }
  return count;
}
