/**
 * Scene files (doc 29): `<id>.scene.ts` modules in the game's own code, each one laid-out place
 * (a level, a background, a screen) that Mosim's Scene view opens on its own, like a Unity
 * scene. Plain Phaser: the game imports the file and calls it; nothing in it imports Mosim.
 *
 * ```ts
 * // src/scenes/forest.scene.ts
 * export const name = "Forest";
 * export function preload(scene: Phaser.Scene) {
 *   scene.load.image("tree", "assets/tree.png");
 * }
 * export function create(scene: Phaser.Scene) {
 *   const tree = scene.add.image(200, 500, "tree").setScale(2);
 *   return { tree };
 * }
 * ```
 *
 * The objects are code-made (doc 25), so Scene view edits rewrite the file's literals. The names
 * `create` returns label them in the hierarchy.
 */
import type Phaser from "phaser";

export interface SceneModule {
  /** What Mosim calls it; the file name when absent. */
  name?: string;
  /** Loads what `create` uses. */
  preload?: (scene: Phaser.Scene) => void;
  /** Builds the objects; returns them by name. */
  create?: (scene: Phaser.Scene) => unknown;
}

export type SceneFiles = Record<string, () => Promise<SceneModule>>;

let files: SceneFiles = {};

/** The dev link hands over the game's scene files (`import.meta.glob`). */
export function setSceneFiles(f: SceneFiles): void {
  files = f;
}

/** `forest` for `/src/scenes/forest.scene.ts`. */
export function sceneFileId(path: string): string | undefined {
  const m = /([^/]+)\.scene\.(?:ts|tsx|js|mjs)$/.exec(path);
  return m?.[1] || undefined;
}

/** The loader of scene file `id`, if the game has one. */
export function sceneFile(id: string): (() => Promise<SceneModule>) | undefined {
  for (const [path, load] of Object.entries(files)) if (sceneFileId(path) === id) return load;
  return undefined;
}

/**
 * Builds a scene file into `scene`: its `preload`, then its `create`. Objects `create` returns
 * by name get that name when they have none, for the hierarchy (the file isn't touched).
 */
export async function buildSceneFile(scene: Phaser.Scene, mod: SceneModule): Promise<void> {
  if (typeof mod.create !== "function") throw new Error("the scene file doesn't export create");
  mod.preload?.(scene);
  if (scene.load.list.size > 0) {
    await new Promise<void>((resolve) => {
      scene.load.once("complete", () => resolve());
      scene.load.start();
    });
  }
  nameObjects(mod.create(scene));
}

function nameObjects(made: unknown): void {
  if (!made || typeof made !== "object") return;
  for (const [name, go] of Object.entries(made as Record<string, unknown>)) {
    const o = go as { name?: unknown; setName?: unknown } | null;
    if (o && typeof o.setName === "function" && !o.name) o.name = name;
  }
}
