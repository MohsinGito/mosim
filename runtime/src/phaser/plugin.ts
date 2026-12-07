/**
 * The Phaser plugins. `mosim.plugin(content)` goes in the game config's global plugins; it
 * installs a scene plugin so every scene gets `this.mosim` (ui, actor, scene, moment, sound,
 * music, catalog, economy, config, retention, scenario, watch). With `?mosim=layout|actor|scene` it boots a stage scene instead of the game,
 * and in dev it connects the live link to Mosim.
 */
import Phaser from "phaser";
import type { ScenarioOptions, WatchOptions } from "../core/config";
import type { Content } from "../core/content";
import { affects } from "../core/content";
import type { ContentId } from "../core/ids";
import type { JsonObject } from "../core/json";
import type { RuntimeOptions } from "../core/runtime";
import { MosimRuntime } from "../core/runtime";
import { Assets } from "./assets";
import { traceBehaviors } from "./behavior";
import { CLIP_EVENT, useCharacters } from "./characters";
import type { MomentCtx } from "./feel";
import { FeelPlayer } from "./feel";
import { pointToCanvas } from "./pick";
import { buildSceneFile, sceneFile } from "./sceneFiles";
import { watchSites } from "./sites";
import { SoundPlayer } from "./sound";
import type { LayoutHandle } from "./ui";
import { UiLayer } from "./ui";
import type { ActorObject, ApplyLevel, SceneHandle, WorldCtx } from "./world";
import { ApplyLog, buildActor, loadScene, reconcileTree, strongest } from "./world";

/** One batch of content changes as the game applied it (doc 25 Part E). */
export interface Applied {
  level: ApplyLevel;
  files: string[];
  count: number;
}

export const GLOBAL_KEY = "mosim";
export const SCENE_KEY = "mosimScene";
export const STAGE_KEY = "__mosim_stage";

const games = new WeakMap<Phaser.Game, MosimGame>();

function sheetHashes(content: Content): Record<string, string> {
  return Object.fromEntries(Object.entries(content.sheets.sheets).map(([k, v]) => [k, v.hash]));
}

/** One per game: the runtime, shared assets and sound, and the scene plugins. */
export class MosimGame extends Phaser.Plugins.BasePlugin {
  runtime!: MosimRuntime;
  assets!: Assets;
  sound!: SoundPlayer;
  readonly scenes = new Set<MosimScene>();
  /** Called once per batch of content changes, after every scene applied it (the dev link). */
  onApplied?: (applied: Applied) => void;
  private pending: Applied | undefined;

  /** The Phaser game this plugin belongs to. */
  get phaserGame(): Phaser.Game {
    return this.game;
  }

  static of(game: Phaser.Game): MosimGame | undefined {
    return games.get(game);
  }

  override init(data?: { content: Content; options?: RuntimeOptions }): void {
    if (!data?.content)
      throw new Error("mosim.plugin(content) needs the content from virtual:mosim");
    useCharacters();
    this.runtime = new MosimRuntime(data.content, data.options);
    this.assets = new Assets(
      () => this.runtime.content,
      (m, d) => this.runtime.warn(m, d),
    );
    this.sound = new SoundPlayer(() => this.activeScene(), this.runtime, this.assets);
    // Registered before any scene's listener, so every batch gets one report.
    this.runtime.onChange((files) => this.noteApplied(files, "now", 0));
    if (import.meta.env.DEV) {
      // A sheet repacked while the game runs: swap the loaded one for the new pages.
      let hashes = sheetHashes(this.runtime.content);
      this.runtime.onChange((files) => {
        if (!files.includes("sheets.json")) return;
        const next = sheetHashes(this.runtime.content);
        const changed = Object.keys(next).filter(
          (k) => hashes[k] !== undefined && hashes[k] !== next[k],
        );
        hashes = next;
        if (changed.length > 0)
          void import("./reloadAssets").then((m) => m.reloadSheets(this, changed));
      });
    }
    games.set(this.game, this);
    this.pluginManager.installScenePlugin(SCENE_KEY, MosimScene as never, "mosim");
  }

  override start(): void {
    const { mode } = this.runtime.mode;
    if (mode === "layout" || mode === "actor" || mode === "scene") {
      // Replace the game's scenes with a stage showing one piece of content (doc 04, modes).
      this.game.events.once(Phaser.Core.Events.READY, () => {
        for (const s of this.game.scene.getScenes(false)) this.game.scene.stop(s.sys.settings.key);
        this.game.scene.add(STAGE_KEY, StageScene, true);
      });
    }
    if (this.runtime.retention.strips) {
      // Quit strips read the canvas right after Phaser renders (the WebGL buffer is still there).
      this.game.events.on(Phaser.Core.Events.POST_RENDER, () =>
        this.runtime.retention.stripFrame(this.game.canvas),
      );
    }
    if (import.meta.env.DEV) {
      // For the console and Mosim's own tooling: `__mosim.runtime`, `__mosim.scenes`.
      (globalThis as { __mosim?: MosimGame }).__mosim = this;
    }
    if (import.meta.env.DEV && this.runtime.mode.link) {
      void import("./devlink").then((m) => m.connect(this));
    }
  }

  /** Adds to the current batch's report; it goes out once the batch is applied everywhere. */
  noteApplied(files: readonly string[], level: ApplyLevel, count: number): void {
    if (this.pending) {
      const p = this.pending;
      p.level = strongest(p.level, level);
      p.count += count;
      for (const f of files) if (!p.files.includes(f)) p.files.push(f);
      return;
    }
    this.pending = { level, files: [...files], count };
    queueMicrotask(() => {
      const p = this.pending;
      this.pending = undefined;
      if (p) this.onApplied?.(p);
    });
  }

  /** The topmost running scene, for sounds and moments that come from outside a scene. */
  activeScene(): Phaser.Scene {
    const active = this.game.scene.getScenes(true);
    return (active[0] ?? this.game.scene.getScenes(false)[0]) as Phaser.Scene;
  }
}

/** `this.mosim` in a scene. */
export class MosimScene {
  readonly game: MosimGame;
  ui!: UiLayer;
  private feel!: FeelPlayer;
  private loaded: SceneHandle[] = [];
  /** Actors built with `actor()`, kept current when their files change (weakly: the game owns them). */
  private actors = new Set<ActorObject>();

  constructor(readonly phaserScene: Phaser.Scene) {
    const g = MosimGame.of(phaserScene.sys.game);
    if (!g) throw new Error("add mosim.plugin(content) to the game config's global plugins");
    this.game = g;
    if (import.meta.env.DEV && g.runtime.mode.link) {
      watchSites(phaserScene);
      traceBehaviors(true);
    }
    phaserScene.sys.events.on(Phaser.Scenes.Events.START, this.setup, this);
    phaserScene.sys.events.once(Phaser.Scenes.Events.DESTROY, () => g.scenes.delete(this));
  }

  /** Fresh UI layer and feel player each time the scene (re)starts. */
  private setup(): void {
    const scene = this.phaserScene;
    this.ui = new UiLayer(scene, this.game.runtime, this.game.assets);
    this.feel = new FeelPlayer(
      scene,
      this.game.runtime,
      (id) => this.game.sound.play(id),
      (make) => this.ui.overlay(make),
      this.game.assets,
    );
    this.loaded = [];
    this.actors.clear();
    // Character clip events (`{ frame, moment }`) play their moment where the sprite is.
    scene.events.off(CLIP_EVENT);
    scene.events.on(
      CLIP_EVENT,
      (e: { moment?: string; sound?: string; sprite: Phaser.GameObjects.GameObject }) => {
        if (e.moment) this.moment(e.moment as ContentId<"moment">, { at: e.sprite });
        else if (e.sound) this.sound(e.sound);
      },
    );
    this.game.scenes.add(this);
    // Content edits (hot reload, Scene view, undo) update world nodes in place.
    const off = this.game.runtime.onChange((files) => {
      const changed = new Set(files.filter((f) => affects(f, "world")));
      if (changed.size === 0) return;
      const log = new ApplyLog();
      const ctx = { ...this.worldCtx(), log };
      for (const h of this.loaded) h.reconcile(ctx, changed);
      for (const p of [...this.actors]) {
        if (!p.active) {
          this.actors.delete(p);
          continue;
        }
        reconcileTree(ctx, p, changed);
      }
      this.game.noteApplied([...changed], log.level, log.count);
      // An object the game holds had to become another kind: only a restart builds it.
      if (log.level === "restart") scene.scene.restart();
    });
    scene.sys.events.once(Phaser.Scenes.Events.SHUTDOWN, () => {
      off();
      this.game.scenes.delete(this);
      this.loaded = [];
      this.actors.clear();
    });
  }

  get runtime(): MosimRuntime {
    return this.game.runtime;
  }

  get catalog() {
    return this.game.runtime.catalog;
  }

  /** Economy and progression data by id (doc 17). */
  get economy() {
    return this.game.runtime.economy;
  }

  /** Tunable values by id (doc 18): `this.mosim.config.use("player").jump.height`. */
  get config() {
    return this.game.runtime.config;
  }

  /** Steps and levels for Retention (doc 22): `this.mosim.retention.step("first-kill")`. */
  get retention() {
    return this.game.runtime.retention;
  }

  /** A situation Mosim's "Show me" can jump to (dev only): `scenario("boss", { name }, () => …)`. */
  scenario(id: string, options: ScenarioOptions, run: () => void): void {
    this.game.runtime.probes.scenario(id, options, run);
  }

  /** How to restart the scene for `apply: "scene"` knobs (dev only; Phaser restarts scenes itself). */
  onSceneRestart(fn: () => void): void {
    this.game.runtime.probes.onSceneRestart(fn);
  }

  /** A live number Mosim shows next to the knobs (dev only): `watch("air-time", () => t)`. */
  watch(id: string, read: () => unknown, options?: WatchOptions): void {
    this.game.runtime.probes.watch(id, read, options);
  }

  /** Scene files: `this.mosim.scene.load('forest-1', this)`. */
  get scene() {
    return {
      load: (id: ContentId<"scene">, target: Phaser.Scene = this.phaserScene): SceneHandle => {
        const plugin = target === this.phaserScene ? this : target.mosim;
        const handle = loadScene(
          { scene: target, runtime: this.runtime, assets: this.game.assets },
          id,
        );
        plugin?.loaded.push(handle);
        return handle;
      },
      loaded: (): readonly SceneHandle[] => this.loaded,
    };
  }

  /**
   * Builds `.mosim/content/actors/<id>.actor.json` in this scene at `x, y`:
   * `this.mosim.actor("hero", 200, 300)`. Returns a real Phaser object of the root's type: the
   * Image or Text itself for a one-part actor, a Container when it has several parts. Everything
   * after this is plain Phaser; edits to the actor file update it in place.
   * `actor(id, props)` and `actor(id, x, y, props)` both work.
   */
  actor(
    id: ContentId<"actor">,
    x?: number | JsonObject,
    y?: number,
    props: JsonObject = {},
  ): ActorObject {
    const given = typeof x === "object" ? x : props;
    const at: [number, number] = typeof x === "number" ? [x, y ?? 0] : [0, 0];
    const c = buildActor(this.worldCtx(), id, given, at);
    this.actors.add(c);
    c.once("destroy", () => this.actors.delete(c));
    return c;
  }

  /** Actors built with `actor()` that are still alive. */
  builtActors(): ActorObject[] {
    return [...this.actors].filter((p) => p.active);
  }

  worldCtx(): WorldCtx {
    return { scene: this.phaserScene, runtime: this.runtime, assets: this.game.assets };
  }

  /** Plays the feel and sound bound to a moment. No-op (warning in dev) when it has neither. */
  moment(id: ContentId<"moment">, ctx: MomentCtx = {}): void {
    const parts = this.runtime.moment(id);
    if (parts.feel) this.feel.play(parts.feel, ctx);
    if (parts.sound) this.game.sound.play(id);
  }

  sound(id: string): void {
    this.game.sound.play(id);
  }

  music(id: string | null): void {
    if (id === null) this.game.sound.stopMusic();
    else this.game.sound.playMusic(id);
  }

  /** Bus volume (settings sliders): `this.mosim.volume('music', 0.5)`. */
  volume(bus: string, level: number): void {
    this.runtime.sounds.setBusVolume(bus, level);
  }
}

/** Shows one layout, actor or scene file for Mosim (UI tab, Scene view, lint). */
export class StageScene extends Phaser.Scene {
  handle?: LayoutHandle;

  constructor() {
    super(STAGE_KEY);
  }

  create(): void {
    const g = MosimGame.of(this.game);
    if (!g) return;
    this.cameras.main.setBackgroundColor("#1b1d24");
    const boot = g.runtime.content.boot?.editorBoot;
    if (!boot) {
      this.build(g);
      return;
    }
    // The game's `mosim.boot.ts` loads fonts and atlases first (no login, no menus).
    void Promise.resolve(boot({ engine: "phaser", game: this.game, mode: g.runtime.mode.mode }))
      .catch((err: unknown) =>
        g.runtime.warn(
          `mosim.boot.ts editorBoot failed: ${err instanceof Error ? err.message : String(err)}`,
          { code: "boot.failed" },
        ),
      )
      .then(() => this.build(g));
  }

  private build(g: MosimGame): void {
    const m = this.mosim;
    const { mode, id, scene, state, frame } = g.runtime.mode;
    if (mode === "layout" && id) {
      if (frame) this.stageScreen(frame, g.runtime.mode.safe);
      const states = g.runtime.states(id);
      const data = (states[state ?? "default"] ?? states.default ?? {}) as JsonObject;
      this.handle = m.ui.open(id as ContentId<"layout">, data);
    } else if (mode === "actor" && id) {
      // The actor sits at its own position inside a centred stage, so edits to its root
      // transform show as they will in a scene.
      const stage = this.add.container(0, 0).setData("mosim:stage", true);
      stage.add(m.actor(id as ContentId<"actor">));
      // On the device's screen (Scene view), the middle of the game's view; else the canvas's.
      const { design } = g.runtime.content;
      const place = () =>
        frame
          ? stage.setPosition(design.width / 2, design.height / 2)
          : stage.setPosition(this.scale.width / 2, this.scale.height / 2);
      place();
      if (!frame) this.scale.on("resize", place);
    } else if (mode === "scene" && scene) {
      // A scene file in the game's code (doc 29) runs on its own; else a content scene.
      const file = sceneFile(scene);
      if (file) {
        void file()
          .then((mod) => buildSceneFile(this, mod))
          .catch((err: unknown) =>
            g.runtime.warn(
              `scene file ${scene}: ${err instanceof Error ? err.message : String(err)}`,
              { code: "scene.failed" },
            ),
          )
          .then(() => this.built());
        return;
      }
      m.scene.load(scene as ContentId<"scene">);
    }
    this.built();
  }

  private built(): void {
    if (MosimGame.of(this.game)?.runtime.mode.mode === "scene") {
      // Scene view starts paused; the editor (doc 05) drives it from here.
      this.time.paused = true;
      this.tweens.pauseAll();
    }
    // Thumbnail captures shoot once the stage is built and its files have loaded.
    (globalThis as { __mosimStage?: string }).__mosimStage = "built";
  }

  /** The device screen `frame=w,h` asks for, on the stage at the world origin. */
  private screen: [number, number] | undefined;

  /**
   * Puts the screen on the stage like an actor (Scene view): the device's area in the world,
   * framed by the camera, and the UI following the camera as it pans and zooms.
   */
  private stageScreen([w, h]: [number, number], safe?: [number, number, number, number]): void {
    this.screen = [w, h];
    // The editor outlines the screen, as it does in a scene; here only the safe area shows.
    const gfx = this.add.graphics().setDepth(-1e8).setData("mosim:editor", true);
    if (safe) {
      const [t, r, b, l] = safe;
      gfx.fillStyle(0xff5050, 0.08);
      gfx.fillRect(0, 0, w, t).fillRect(0, h - b, w, b);
      gfx.fillRect(0, t, l, h - t - b).fillRect(w - r, t, r, h - t - b);
    }
    const cam = this.cameras.main;
    cam.setZoom(Math.min(cam.width / (w * 1.1), cam.height / (h * 1.1), 2));
    cam.centerOn(w / 2, h / 2);
    this.update();
  }

  override update(): void {
    if (!this.screen) return;
    const cam = this.cameras.main;
    const p = pointToCanvas(cam, 0, 0);
    const [w, h] = this.screen;
    this.mosim.ui.stageView({ w, h, x: p.x, y: p.y, zoom: cam.zoom });
  }
}
