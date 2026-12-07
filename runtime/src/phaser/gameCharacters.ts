/**
 * A game's rigged characters as its own files (doc 29): each `<id>.rig.json` Mosim made from the
 * character's sources, wherever the game keeps it. The file name is the id. Files load the first
 * time they're asked for, so a game with many characters only downloads the ones a scene uses.
 */
import type Phaser from "phaser";
import { asShippedRig } from "../core/rig/live";
import type { ShippedRig } from "../core/rig/shipped";
import { RigSprite } from "./rig";

/** The character id a rig file's path names (`/src/characters/wren.rig.json` → `wren`). */
export function rigFileId(path: string): string | undefined {
  return /([^/]+)\.rig\.json$/.exec(path)?.[1];
}

export class GameCharacters {
  private readonly files = new Map<string, () => Promise<unknown>>();
  private readonly loaded = new Map<string, ShippedRig>();
  private readonly loading = new Map<string, Promise<void>>();

  constructor(files: Record<string, () => Promise<unknown>>) {
    for (const [path, load] of Object.entries(files)) {
      const id = rigFileId(path);
      if (!id) continue;
      if (this.files.has(id))
        console.warn(`[characters] two files are named ${id}.rig.json; using ${path}`);
      this.files.set(id, load);
    }
  }

  /** Every character the game has a file for. */
  ids(): string[] {
    return [...this.files.keys()].sort();
  }

  /** Whether a character is loaded and ready for `add`. */
  ready(id: string): boolean {
    return this.loaded.has(id);
  }

  /** Loads these characters' files (the ones already loaded, or loading, aren't fetched again). */
  async load(ids: readonly string[]): Promise<void> {
    await Promise.all(ids.map((id) => this.loadOne(id)));
  }

  private loadOne(id: string): Promise<void> {
    if (this.loaded.has(id)) return Promise.resolve();
    const pending = this.loading.get(id);
    if (pending) return pending;
    const load = this.files.get(id);
    if (!load)
      return Promise.reject(new Error(`no character "${id}" (no ${id}.rig.json in the game)`));
    const done = load()
      .then((raw) => {
        const file = asShippedRig(raw);
        if (!file)
          throw new Error(`${id}.rig.json isn't a rig Mosim made (bake it again in Mosim)`);
        this.loaded.set(id, file);
      })
      .finally(() => this.loading.delete(id));
    this.loading.set(id, done);
    return done;
  }

  /**
   * Adds a loaded character to `scene` with its feet at `x`, `y`, playing `idle` when it has one.
   * `play`, `queue` and `wear` drive it; it is a Phaser container.
   */
  add(scene: Phaser.Scene, id: string, x = 0, y = 0): RigSprite {
    const file = this.loaded.get(id);
    if (!file)
      throw new Error(
        `character "${id}" isn't loaded yet (await characters.load(["${id}"]) first)`,
      );
    const rig = new RigSprite(scene, id, file);
    rig.setPosition(x, y);
    rig.play("idle");
    scene.add.existing(rig);
    return rig;
  }

  /** Lets go of characters no scene shows any more. */
  unload(ids: readonly string[]): void {
    for (const id of ids) this.loaded.delete(id);
  }
}
