/**
 * The content loader for Three.js (doc 30): builds the game's own content files into real
 * objects. Actors become `Object3D` trees, screens become DOM over the canvas, feel plays on the
 * camera, the canvas and the objects. Logic stays in the game's code; these files hold what a
 * person tweaks by hand. In dev an editor can replace a file while the game runs (`FILE_EVENT`)
 * and what was built from it updates in place, so references the game holds stay valid.
 */
import type { Camera, Object3D, Scene } from "three";
import type { Config, ConfigId } from "../core/config";
import { affects, contentFromFiles, fileOf } from "../core/content";
import { didYouMean } from "../core/ids";
import type { Json, JsonObject } from "../core/json";
import { BUILT_EVENT, ContentStore, FILE_EVENT } from "../core/store";
import { tuningFor } from "../core/tuning";
import type { DomLayout } from "../dom/ui";
import { coverOf, DomUi, layerIn } from "../dom/ui";
import { Assets } from "./assets";
import type { At } from "./feel";
import { FeelPlayer } from "./feel";
import { Loop } from "./loop";
import type { RendererLike } from "./util";
import type { WorldCtx } from "./world";
import { buildActor, fillActor } from "./world";

type Kind = "layout" | "actor" | "feel";
const WORD: Record<Kind, string> = { layout: "screen", actor: "actor", feel: "feel" };

/** What the game draws with: screens sit over the renderer's canvas, feel acts on these. */
export interface View {
  renderer: RendererLike;
  scene: Scene;
  camera: Camera;
  /** An element covering the canvas for screens. Made over the canvas when omitted. */
  uiRoot?: HTMLElement;
  /** Pixels per world unit, for sizes given in pixels (images, feel offsets). Default 100. */
  unit?: number;
  /** Plays a sound a feel names. Sound stays the game's own; without this, such layers are silent. */
  sound?: (key: string) => void;
}

export class ContentLoader {
  readonly store: ContentStore;
  /** The clock feel runs on: hit-stop and slow motion scale it (see `update`). */
  readonly loop = new Loop();
  private readonly world: WorldCtx;
  private view: View | undefined;
  private ui: DomUi | undefined;
  private player: FeelPlayer | undefined;
  private fx: HTMLElement | undefined;
  private actors = new Set<WeakRef<Object3D>>();
  private readonly tuning: Config;

  /** `files`: the content files by path from the game's root (an eager `import.meta.glob`). */
  constructor(files: Record<string, unknown>) {
    this.store = new ContentStore(contentFromFiles(files as Record<string, Json>));
    this.tuning = tuningFor(this.store);
    const assets = new Assets(
      () => this.store.content,
      (m, d) => this.store.warn(m, d),
    );
    this.world = { runtime: this.store, assets, loop: this.loop, unit: 100 };
    // A file replaced while the game runs: actors built from it are filled again in place.
    this.store.onChange((changed) => {
      if (!changed.some((f) => affects(f, "world"))) return;
      for (const ref of this.actors) {
        const o = ref.deref();
        if (o) fillActor(this.world, o);
        else this.actors.delete(ref);
      }
    });
    if (this.store.dev && typeof window !== "undefined") {
      window.addEventListener(FILE_EVENT, (e) => {
        const d = (e as CustomEvent<{ file?: string; json?: Json | null }>).detail;
        if (d?.file) this.store.reload({ [d.file]: d.json ?? null });
      });
    }
    this.loop.start();
  }

  /** Tells the loader what the game draws with. Call it once, before `screen` or `feel`. */
  attach(view: View): this {
    this.view = view;
    this.world.unit = view.unit ?? 100;
    return this;
  }

  /** `theme.json`: colours, fonts, text styles and slices. The game's code may read it too. */
  get theme(): JsonObject {
    return this.store.content.tokens;
  }

  /**
   * `<id>.tuning.json`'s `values` as a live object: the same object all run, updated in place
   * when the file changes (a slider in Mosim, a save), so code that reads it at the time of use
   * always sees the current number.
   */
  config<T extends JsonObject = JsonObject>(id: string): T {
    return this.tuning.use(id as ConfigId) as unknown as T;
  }

  /** Calls `fn` after a tuning file changes: re-read values copied at boot (a pool size). */
  onConfigChange(fn: (id: string) => void): () => void {
    return this.tuning.onChange(fn);
  }

  /**
   * Opens `<id>.screen.json` over the canvas. `data` fills its `@bindings`; the handle's
   * `on(bind, fn)` hears taps, `set(data)` updates it in place, `close()` removes it.
   */
  screen(id: string, data: JsonObject = {}): DomLayout {
    this.need("layout", id);
    return this.dom().open(id, data);
  }

  /**
   * Builds `<id>.actor.json` as an `Object3D` (add it to the scene and place it like any other).
   * `props` fill the values the file declares.
   */
  actor(id: string, props: JsonObject = {}): Object3D {
    this.need("actor", id);
    const object = buildActor(this.world, id, props);
    this.actors.add(new WeakRef(object));
    this.built("actor", id, object);
    return object;
  }

  /**
   * Plays `<id>.feel.json` on `target` (an object, an element, or a point). `values` fill
   * `@bindings` in its layers (`{ amount: 25 }` for a number that reads `@amount`).
   */
  feel(id: string, target?: At, values: Record<string, unknown> = {}): void {
    const feel = this.need("feel", id);
    this.feelPlayer().play(feel, { ...values, ...(target ? { at: target } : {}) });
    this.built("feel", id, target);
  }

  /**
   * Optional, once per frame with the real seconds since the last one: returns the game-time
   * delta (0 during hit-stop, less in slow motion) for the game to move things by. Without it
   * the loader keeps its own time and hit-stop only pauses what feel itself animates.
   */
  update(dt: number): number {
    this.loop.driver = "game";
    return this.loop.tick(dt);
  }

  private attached(): View {
    if (this.view) return this.view;
    throw new Error("content.attach({ renderer, scene, camera }) comes before screen() and feel()");
  }

  private root(): HTMLElement {
    const view = this.attached();
    view.uiRoot ??= coverOf(view.renderer.domElement);
    return view.uiRoot;
  }

  private dom(): DomUi {
    if (this.ui) return this.ui;
    this.ui = new DomUi(this.store, layerIn(this.root(), 0));
    // Each layout pass is announced, so an editor's hierarchy and outlines follow the screen.
    if (this.store.dev) this.ui.onLayout = (h) => this.built("layout", h.id, h);
    return this.ui;
  }

  private feelPlayer(): FeelPlayer {
    if (this.player) return this.player;
    const view = this.attached();
    this.player = new FeelPlayer(this.world, {
      camera: () => view.camera,
      canvas: () => view.renderer.domElement,
      overlay: () => {
        this.fx ??= layerIn(this.root(), 2);
        return this.fx;
      },
      world: () => view.scene,
      sound: (key) => {
        if (view.sound) view.sound(key);
        else this.store.warn(`a feel plays sound "${key}", but attach() was given no sound`);
      },
    });
    return this.player;
  }

  /** The file's JSON, or an error that names the closest id. */
  private need(kind: Kind, id: string): JsonObject {
    const { content } = this.store;
    const table =
      kind === "layout" ? content.layouts : kind === "actor" ? content.actors : content.feel;
    const json = table[id];
    if (json) return json;
    throw new Error(
      `no ${WORD[kind]} "${id}" (the game has no ${id}.${WORD[kind]}.json)${didYouMean(id, Object.keys(table))}`,
    );
  }

  private built(kind: Kind, id: string, object: unknown): void {
    if (!this.store.dev || typeof window === "undefined") return;
    const file = fileOf(this.store.content, kind, id);
    window.dispatchEvent(new CustomEvent(BUILT_EVENT, { detail: { kind, id, file, object } }));
  }
}
