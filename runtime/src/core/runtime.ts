/**
 * The engine-free part of a running Mosim game: the content bundle, catalog, sound events,
 * moment lookup, dev warnings, and hot reload. Each adapter (Phaser, Three, DOM) wraps one.
 */
import { SoundEvents } from "./audio";
import { Catalog } from "./catalog";
import { Config, Probes } from "./config";
import type { Content } from "./content";
import { classify } from "./content";
import { Economy } from "./economy";
import { didYouMean, momentIds } from "./ids";
import type { Json, JsonObject } from "./json";
import type { LinkMode } from "./link";
import { readMode } from "./link";
import { assignVariants, forwardPlaytest, runningTests, watchPage } from "./playtest";
import { Retention, retentionIds } from "./retention";
import { expandStates } from "./states";
import { ContentStore } from "./store";
import { played } from "./take";
import { trace } from "./trace";

export type {
  ChangeListener,
  IssueDetail,
  IssueListener,
  RuntimeIssue,
} from "./store";

export interface RuntimeOptions {
  /** Dev builds warn about missing refs; production stays quiet. */
  dev?: boolean;
  /** Defaults to the page URL's `?mosim=` query. */
  mode?: LinkMode;
}

/** A moment's parts: its feel sequence and whether a sound event exists for it. */
export interface MomentParts {
  feel?: JsonObject;
  sound: boolean;
}

export class MosimRuntime extends ContentStore {
  readonly catalog: Catalog;
  readonly economy: Economy;
  /** Tunable values by id (doc 18): `config.use("player")`. */
  readonly config: Config;
  /** Scenarios and watches for Mosim's Configs tab (dev only; no-ops otherwise). */
  readonly probes: Probes;
  /** Steps and levels the game marks (doc 22); recorded in dev while Mosim plays the game. */
  readonly retention: Retention;
  readonly sounds: SoundEvents;
  declare readonly mode: LinkMode;
  /** Settles once `?scenario=` has run (at once without one), for the Scene view's `edit`. */
  readonly ready: Promise<void> = Promise.resolve();
  /** Split-test variants this player is in (doc 22), by test id. */
  variants: Record<string, string> = {};

  constructor(content: Content, options: RuntimeOptions = {}) {
    super(content, {
      ...(options.dev !== undefined ? { dev: options.dev } : {}),
      mode:
        options.mode ??
        (typeof location === "undefined" ? { mode: "off" } : readMode(location.search)),
      tag: "mosim",
    });
    this.catalog = new Catalog(
      () => this.content.catalog,
      (m) => this.warn(m),
    );
    this.economy = new Economy(
      () => this.content.economy,
      () => this.content.curves,
      (m, detail) => this.warn(m, detail),
    );
    this.config = new Config(
      () => this.content.configs,
      (m, detail) => this.warn(m, detail),
    );
    this.probes = new Probes(this.dev);
    if (this.dev && this.mode.mode === "game" && this.mode.scenario) {
      this.ready = jumpWhenRegistered(this.probes, this.mode.scenario, this.mode.inputs);
    }
    const playing = this.mode.mode === "game" || this.mode.mode === "off";
    const devPlay = this.dev && this.mode.mode === "game" && this.mode.link !== undefined;
    const bot = this.dev && this.mode.bot === true;
    const playtest = !this.dev && playing && content.playtest !== undefined;
    this.retention = new Retention({
      // A game Mosim plays in dev, a bot run, or a playtest build (never stage modes or production).
      record: devPlay || bot || playtest,
      // Quit strips: dev plays and playtest builds, never bots or production.
      strips: devPlay || playtest,
      variants: () => this.variants,
      ids: () => ({
        steps: retentionIds(this.content.retention.steps, "steps"),
        levels: retentionIds(this.content.retention.levels, "levels"),
      }),
      warn: (m, detail) => this.warn(m, detail),
      presets: () => this.config.activePresets(),
    });
    this.applySplitTests();
    if (playtest && typeof window !== "undefined") {
      const collect = content.playtest?.collect;
      if (collect) forwardPlaytest(this.retention, collect);
      else watchPage(this.retention, () => {});
    }
    if (bot && typeof window !== "undefined") {
      void import("./bot").then((m) => m.installBot(this));
    }
    this.sounds = new SoundEvents(
      () => this.content.audio.events,
      () => this.content.audio.buses,
    );
    // Replays read the issues straight from the page (no link there).
    if (this.dev) {
      (globalThis as Record<string, unknown>).__mosimIssues = () => this.issues();
    }
    // The Vite plugin forwards content file changes as a `mosim:reload` window event.
    if (this.dev && typeof window !== "undefined") {
      window.addEventListener("mosim:reload", (e) => {
        const files = (e as CustomEvent<{ files?: Record<string, Json | null> }>).detail?.files;
        if (!files) return;
        this.resetIssues();
        this.reload(files);
      });
    }
  }

  /**
   * Puts this player in a variant of each running split test (`ops/split-tests.json`, doc 22) by
   * a stable hash and applies that config preset (`base` is the file's own values). Every build
   * does this, so a test reaches real players; the variants go with each retention session.
   */
  private applySplitTests(): void {
    const tests = runningTests(this.content.ops["split-tests"]);
    if (tests.length === 0) return;
    this.variants = assignVariants(this.retention.playerId, tests);
    for (const t of tests) {
      const v = this.variants[t.id];
      if (v && v !== "base") this.config.preset(t.config as never, v);
    }
  }

  moment(id: string): MomentParts {
    if (this.dev) {
      trace.moment(id);
      played.note("moment", id);
    }
    const feel = this.content.feel[id] ?? this.feelForMoment(id);
    const sound = this.sounds.has(id);
    if (!feel && !sound) {
      this.warn(`moment "${id}" has no feel or sound${didYouMean(id, momentIds(this.content))}`, {
        code: "moment.empty",
        ref: `moment:${id}`,
      });
    }
    return feel ? { feel, sound } : { sound };
  }

  private feelForMoment(id: string): JsonObject | undefined {
    return Object.values(this.content.feel).find((f) => f.moment === id);
  }

  /** A layout's sample states with `@repeat` expanded, keyed by state name. */
  states(id: string): JsonObject {
    return expandStates(this.content.states[id]);
  }

  protected override applied(changed: string[]): void {
    const slots = changed.map((rel) => classify(rel));
    const kinds = new Set(slots.map((slot) => slot?.kind));
    if (kinds.has("catalog")) this.catalog.reload();
    if (kinds.has("economy") || kinds.has("curve")) this.economy.reload();
    const configs = slots.flatMap((slot) => (slot?.kind === "config" ? [slot.id] : []));
    if (configs.length > 0) this.config.reload(configs);
  }
}

/**
 * `?mosim=game&scenario=<id>` (a Before shot, doc 28): jumps to the Scenario as soon as the game
 * registers it, after the frame that registered it. Settles once the Scenario's run has.
 */
function jumpWhenRegistered(
  probes: Probes,
  id: string,
  inputs: Record<string, unknown> | undefined,
): Promise<void> {
  return new Promise((resolve) => {
    let done = false;
    const off = probes.onScenarios((list) => {
      if (done || !list.some((s) => s.id === id)) return;
      done = true;
      setTimeout(() => {
        off();
        void probes.run(id, inputs).then((ran) => {
          if (!ran) console.warn(`[mosim] no scenario "${id}"`);
          resolve();
        });
      }, 0);
    });
  });
}
