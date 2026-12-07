/**
 * `mosim.create(content, { renderer, scene, camera, uiRoot })`: Mosim content in a Three.js game.
 * The same API shape as the Phaser adapter: `ui.open/close`, `actor`, `scene.load`, `moment`,
 * `sound`, `music`, `volume`, `catalog`, `economy`, `config`, `retention`, `scenario`, `watch`, plus `update(dt)` /
 * `run()` for the clock.
 */
import type { Camera, Object3D, Scene } from "three";
import type { ScenarioOptions, WatchOptions } from "../core/config";
import type { Content } from "../core/content";
import { affects } from "../core/content";
import type { JsonObject } from "../core/json";
import type { RuntimeOptions } from "../core/runtime";
import { MosimRuntime } from "../core/runtime";
import { coverOf, DomUi, layerIn } from "../dom/ui";
import { Assets } from "./assets";
import { useCharacters } from "./characters";
import type { MomentCtx } from "./feel";
import { FeelPlayer } from "./feel";
import { Loop } from "./loop";
import { SoundPlayer } from "./sound";
import { Stage } from "./stage";
import type { RendererLike } from "./util";
import type { SceneHandle, WorldCtx } from "./world";
import { buildActor, data, fillActor, loadScene } from "./world";

export type { RendererLike } from "./util";

export interface ThreeOptions extends RuntimeOptions {
  renderer?: RendererLike;
  scene: Scene;
  camera: Camera;
  /** An element covering the canvas for the DOM UI. Created over the canvas when omitted. */
  uiRoot?: HTMLElement;
  /** Pixels per world unit, for px-authored values (image sizes, feel offsets). Default 100. */
  unit?: number;
}

export type RebuildListener = () => void;

export class MosimThree {
  readonly runtime: MosimRuntime;
  readonly loop = new Loop();
  readonly assets: Assets;
  readonly sounds: SoundPlayer;
  readonly world: WorldCtx;
  readonly feel: FeelPlayer;
  /** Set in `?mosim=layout|actor|scene`: what Mosim's stage shows instead of the game. */
  readonly stage: Stage | undefined;
  private uiRoot_: HTMLElement | undefined;
  private layers: { game?: HTMLElement; stage?: HTMLElement; fx?: HTMLElement } = {};
  private ui_: DomUi | undefined;
  private stageUi_: DomUi | undefined;
  private loaded: SceneHandle[] = [];
  private actors = new Set<WeakRef<Object3D>>();
  private rebuildListeners = new Set<RebuildListener>();
  private quiet = 0;

  constructor(
    content: Content | MosimRuntime,
    readonly options: ThreeOptions,
  ) {
    this.runtime = content instanceof MosimRuntime ? content : new MosimRuntime(content, options);
    useCharacters();
    this.assets = new Assets(
      () => this.runtime.content,
      (m, d) => this.runtime.warn(m, d),
    );
    this.sounds = new SoundPlayer(this.runtime);
    this.world = {
      runtime: this.runtime,
      assets: this.assets,
      loop: this.loop,
      unit: options.unit ?? 100,
      moment: (id, at) => this.moment(id, { at }),
    };
    this.feel = new FeelPlayer(this.world, {
      camera: () => this.view.camera,
      canvas: () => this.options.renderer?.domElement,
      overlay: () => this.layer("fx"),
      world: () => this.view.scene,
      sound: (id) => this.sounds.play(id),
    });
    this.runtime.onChange((changed) => this.onContentChange(changed));
    const { mode } = this.runtime.mode;
    if (mode === "layout" || mode === "actor" || mode === "scene") {
      const game = this.layer("game");
      if (game) game.style.display = "none";
      const stage = new Stage(this, options.renderer);
      this.stage = stage;
      // The game's `mosim.boot.ts` prepares fonts and models first (doc 04).
      const boot = this.runtime.content.boot?.editorBoot;
      if (boot) {
        void Promise.resolve(boot({ engine: "three", game: this, mode }))
          .catch((err: unknown) =>
            this.runtime.warn(
              `mosim.boot.ts editorBoot failed: ${err instanceof Error ? err.message : String(err)}`,
              { code: "boot.failed" },
            ),
          )
          .then(() => stage.show());
      } else stage.show();
    } else {
      this.loop.start();
    }
    if (import.meta.env.DEV) {
      (globalThis as { __mosim?: MosimThree }).__mosim = this;
    }
    if (import.meta.env.DEV && this.runtime.mode.link) {
      void import("./devlink").then((m) => m.connect(this));
    }
  }

  /** The element the DOM UI and screen effects live in. */
  get uiRoot(): HTMLElement | undefined {
    if (this.uiRoot_ || typeof document === "undefined") return this.uiRoot_;
    this.uiRoot_ = this.options.uiRoot ?? coverOf(this.options.renderer?.domElement);
    return this.uiRoot_;
  }

  private layer(which: "game" | "stage" | "fx"): HTMLElement | undefined {
    const root = this.uiRoot;
    if (!root) return undefined;
    let el = this.layers[which];
    if (!el) {
      el = layerIn(root, { game: 0, stage: 1, fx: 2 }[which]);
      this.layers[which] = el;
    }
    return el;
  }

  /** The game's DOM UI layer: `m.ui.open('hud', state)` → handle with on/set/replace/get/close. */
  get ui(): DomUi {
    if (!this.ui_) this.ui_ = new DomUi(this.runtime, this.layer("game") as HTMLElement);
    return this.ui_;
  }

  /** The UI that is on screen: the stage's in stage modes, else the game's. */
  get shownUi(): DomUi {
    if (!this.stage) return this.ui;
    if (!this.stageUi_) this.stageUi_ = new DomUi(this.runtime, this.layer("stage") as HTMLElement);
    return this.stageUi_;
  }

  /** What is drawn: the stage's scene and camera in stage modes, else the game's. */
  get view(): { scene: Scene; camera: Camera } {
    return this.stage
      ? { scene: this.stage.scene, camera: this.stage.camera }
      : { scene: this.options.scene, camera: this.options.camera };
  }

  get catalog() {
    return this.runtime.catalog;
  }

  /** Economy and progression data by id (doc 17). */
  get economy() {
    return this.runtime.economy;
  }

  /** Tunable values by id (doc 18): `game.config.use("player").jump.height`. */
  get config() {
    return this.runtime.config;
  }

  /** Steps and levels for Retention (doc 22): `game.retention.step("first-kill")`. */
  get retention() {
    return this.runtime.retention;
  }

  /** A situation Mosim's "Show me" can jump to (dev only): `scenario("boss", { name }, () => …)`. */
  scenario(id: string, options: ScenarioOptions, run: () => void): void {
    this.runtime.probes.scenario(id, options, run);
  }

  /** How to restart the scene for `apply: "scene"` knobs (dev only; Phaser restarts scenes itself). */
  onSceneRestart(fn: () => void): void {
    this.runtime.probes.onSceneRestart(fn);
  }

  /** A live number Mosim shows next to the knobs (dev only): `watch("air-time", () => t)`. */
  watch(id: string, read: () => unknown, options?: WatchOptions): void {
    this.runtime.probes.watch(id, read, options);
  }

  get mode() {
    return this.runtime.mode;
  }

  /** Scene files: `m.scene.load('arena')` builds into the game's `THREE.Scene`. */
  get scene() {
    return {
      load: (id: string, target: Scene = this.options.scene, camera?: Camera): SceneHandle => {
        const cam = camera ?? (target === this.options.scene ? this.options.camera : undefined);
        const handle = loadScene(this.world, id, target, cam);
        this.loaded.push(handle);
        return handle;
      },
      unload: (handle: SceneHandle): void => {
        handle.destroy();
        this.loaded = this.loaded.filter((h) => h !== handle);
      },
      loaded: (): readonly SceneHandle[] => this.loaded,
    };
  }

  /** Builds an actor file as an Object3D tree (add it where you like). */
  actor(id: string, props: JsonObject = {}): Object3D {
    const instance = buildActor(this.world, id, props);
    this.actors.add(new WeakRef(instance));
    return instance;
  }

  /** Plays the feel and sound bound to a moment. No-op (warning in dev) when it has neither. */
  moment(id: string, ctx: MomentCtx = {}): void {
    const parts = this.runtime.moment(id);
    if (parts.feel) this.feel.play(parts.feel, ctx);
    if (parts.sound) this.sounds.play(id);
  }

  sound(id: string): void {
    this.sounds.play(id);
  }

  music(id: string | null): void {
    if (id === null) this.sounds.stopMusic();
    else this.sounds.playMusic(id);
  }

  /** Bus volume (settings sliders): `m.volume('music', 0.5)`. */
  volume(bus: string, level: number): void {
    this.runtime.sounds.setBusVolume(bus, level);
    this.sounds.refreshMusic();
  }

  /**
   * Advances the clock by `dt` real seconds (`clock.getDelta()`) and returns the game-time delta:
   * 0 while paused or in hitstop, scaled in slowmo. Call it once per frame from your own loop, or
   * use `run()`. Until it is first called, the runtime ticks itself.
   */
  update(dt: number): number {
    if (this.loop.driver === "stage") return 0;
    this.loop.driver = "game";
    return this.loop.tick(dt);
  }

  /**
   * Runs the frame loop for you: `m.run((dt) => player.update(dt))` ticks the clock, calls `frame`
   * with the game-time delta, and renders `scene` with `camera`.
   */
  run(frame?: (dt: number) => void): () => void {
    const renderer = this.options.renderer;
    let last = 0;
    let raf = 0;
    const step = (now: number) => {
      const raw = last ? (now - last) / 1000 : 0;
      last = now;
      const dt = this.update(raw);
      frame?.(dt);
      renderer?.render(this.options.scene, this.options.camera);
      if (this.runtime.retention.strips) this.runtime.retention.stripFrame(renderer?.domElement);
    };
    if (renderer?.setAnimationLoop) renderer.setAnimationLoop(step);
    else {
      const loop = (now: number) => {
        raf = requestAnimationFrame(loop);
        step(now);
      };
      raf = requestAnimationFrame(loop);
    }
    return () => {
      renderer?.setAnimationLoop?.(null);
      if (raf) cancelAnimationFrame(raf);
    };
  }

  /** Called after hot reload rebuilt scenes or actors (the editor re-finds its selection). */
  onRebuild(fn: RebuildListener): () => void {
    this.rebuildListeners.add(fn);
    return () => this.rebuildListeners.delete(fn);
  }

  /** Runs `fn` (usually `runtime.patch`) without rebuilding: the objects already show it. */
  quietly(fn: () => void): void {
    this.quiet++;
    try {
      fn();
    } finally {
      this.quiet--;
    }
  }

  /** Rebuilds what a content change touches: the scene file itself, or any actor it uses. */
  private onContentChange(changed: string[]): void {
    if (this.quiet > 0) return;
    const actorsChanged = changed.some((f) => affects(f, "world") && !f.startsWith("scenes/"));
    let any = false;
    for (const h of this.loaded) {
      if (actorsChanged || changed.includes(h.file)) {
        h.rebuild();
        any = true;
      }
    }
    if (actorsChanged) {
      for (const ref of this.actors) {
        const o = ref.deref();
        if (!o) this.actors.delete(ref);
        else if (data(o).mosimActor) {
          fillActor(this.world, o);
          any = true;
        }
      }
    }
    if (any) for (const fn of this.rebuildListeners) fn();
  }

  destroy(): void {
    this.loop.stop();
    this.loop.clear();
    for (const h of this.loaded) h.destroy();
    this.loaded = [];
    this.ui_?.destroy();
    this.stageUi_?.destroy();
    for (const el of Object.values(this.layers)) el?.remove();
  }
}
