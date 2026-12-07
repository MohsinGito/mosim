/**
 * Scenario files (doc 29): `.mosim/scenarios/<group>/<id>.scenario.ts`, kept in Mosim's folder
 * (not the game's code) and found by name the way Storybook finds `*.stories.ts`. Only the dev
 * link imports them, so the game's builds never contain them. Shortcuts several Scenarios use sit
 * beside them (`.mosim/scenarios/shared/`) and import the game's code by relative path.
 *
 * ```ts
 * // .mosim/scenarios/fights/boss.scenario.ts
 * import { startLevel } from "../shared/start";
 * export const name = "Boss fight, full health";
 * export async function run(game: Phaser.Game, mosim: ScenarioKit) {
 *   await startLevel(game, "Boss", { hp: 100 });
 *   await mosim.settled(); // resolves once the fight has finished coming in
 * }
 * ```
 *
 * `run`'s second argument is the toolkit (`kit.ts`): waits by frames and state, taps and keys.
 *
 * A file can also hold chapters: one jump point per moment, like the cases of a test file. Each
 * sets up right before its moment and plays it, and is a Scenario of its own, `<id>.<chapter>`:
 *
 * ```ts
 * export const chapters = {
 *   "final-slam": { name: "The Tyrant's final slam", run: async (game, mosim) => { … } },
 * };
 * ```
 *
 * `inputs` are what the user sets before it starts (Play shows them as boxes); `run` gets them
 * as its third argument, each the user's value or its `default`. `events` are buttons the user
 * fires while it runs ("Drop a loot box"): each runs in the game as the action `<id>:<key>`.
 *
 * ```ts
 * export const inputs = { hp: { type: "number", default: 100 } };
 * export async function run(game, mosim, { hp }) { … }
 * export const events = {
 *   "loot-drop": { name: "Drop a loot box", run: (game, inputs, mosim) => dropLoot(game) },
 * };
 * ```
 *
 * In a Three.js game `run` gets `{ renderer, scene, camera, game }`: what the game draws with,
 * and `game` is whatever its code put on `window.game` for dev (`undefined` when it didn't).
 */
import type { Probes } from "../core/config";
import { TRACE_TAIL_MS, trace } from "../core/trace";
import { type ScenarioKit, Superseded } from "./kit";

/** What the user fills in: `number`, `text`, `toggle` or `choice` (with `options`). */
export interface ScenarioInput {
  type: "number" | "text" | "toggle" | "choice";
  label?: string;
  default?: number | string | boolean;
  options?: string[];
}

export type Inputs = Record<string, unknown>;

export interface ScenarioChapter {
  /** What Mosim calls it; its key when absent. */
  name?: string;
  /** Sets up right before the moment and plays it. May return a promise. */
  run: (game: never, mosim: ScenarioKit, inputs: Inputs) => unknown;
}

export interface ScenarioEvent {
  /** What its button says; its key when absent. */
  name?: string;
  inputs?: Record<string, ScenarioInput>;
  /** Makes it happen in the running game. What it returns shows under the button. */
  run: (game: never, inputs: Inputs, mosim: ScenarioKit) => unknown;
}

export interface ScenarioModule {
  /** Puts the game in the situation. May return a promise. */
  run?: (game: never, mosim: ScenarioKit, inputs: Inputs) => unknown;
  /** What Mosim calls it; the file name when absent. */
  name?: string;
  /** What the user can set before it starts (its chapters too). */
  inputs?: Record<string, ScenarioInput>;
  /** Jump points to its moments, by key: each is the Scenario `<id>.<key>`. */
  chapters?: Record<string, ScenarioChapter>;
  /** Buttons the user fires while it runs, by key: each is the action `<id>:<key>`. */
  events?: Record<string, ScenarioEvent>;
}

/** Each input's `default`, then what the user set. */
function withDefaults(spec: Record<string, ScenarioInput> | undefined, given: Inputs = {}): Inputs {
  const out: Inputs = {};
  for (const [key, input] of Object.entries(spec ?? {}))
    if (input && "default" in input) out[key] = input.default;
  return { ...out, ...given };
}

/** Chapter keys Mosim can use in an id (and a file name). */
const CHAPTER_KEY = /^[A-Za-z0-9_-]+$/;

export type ScenarioFiles = Record<string, () => Promise<ScenarioModule>>;

/** `boss` for `/.mosim/scenarios/fights/boss.scenario.ts`. */
export function scenarioId(path: string): string | undefined {
  const m = /([^/]+)\.scenario\.(?:ts|tsx|js|mjs)$/.exec(path);
  return m?.[1] || undefined;
}

/** Runs a Scenario; settles once its `run` has (a promise it returns is waited for). */
export type RunScenario = (id: string, inputs?: Inputs) => Promise<void> | undefined;

/**
 * Registers every Scenario file with the game's probes at once (so a jump never waits on a
 * name), each loading its module when it runs. Names arrive as the modules load. Returns how
 * to run one and wait for it (the play check waits; "Show me" doesn't).
 */
export function registerScenarios(
  probes: Probes,
  files: ScenarioFiles,
  /** What `run` gets: the `Phaser.Game`, or a Three game's `{ renderer, scene, camera, game }`. */
  game: unknown,
  /** A fresh toolkit for each run (its `happened` counts from when it's made). */
  kit: () => ScenarioKit,
): RunScenario {
  const runners = new Map<string, (inputs?: Inputs) => Promise<void>>();
  const modules = new Map<string, () => Promise<ScenarioModule>>();
  // What it uses is noted from its start until a little after `run` settles (doc 29).
  const traced = (id: string, label: string, body: () => Promise<unknown>) => {
    const run = trace.begin(id);
    return body()
      .then(() => {
        setTimeout(() => trace.end(run), TRACE_TAIL_MS);
      })
      .catch((err) => {
        trace.end(run);
        if (err instanceof Superseded) return;
        console.error(`[mosim] scenario "${label}" failed`, err);
      });
  };
  const addChapters = (id: string, m: ScenarioModule) => {
    for (const [key, ch] of Object.entries(m.chapters ?? {})) {
      if (!CHAPTER_KEY.test(key) || typeof ch?.run !== "function") continue;
      const cid = `${id}.${key}`;
      const go = (inputs?: Inputs) =>
        traced(cid, cid, async () => ch.run(game as never, kit(), withDefaults(m.inputs, inputs)));
      runners.set(cid, go);
      probes.scenario(cid, { name: ch.name || key }, go);
    }
    for (const [key, ev] of Object.entries(m.events ?? {})) {
      if (!CHAPTER_KEY.test(key) || typeof ev?.run !== "function") continue;
      probes.action(`${id}:${key}`, (inputs) =>
        ev.run(game as never, withDefaults(ev.inputs, inputs), kit()),
      );
    }
  };
  for (const [path, load] of Object.entries(files)) {
    const id = scenarioId(path);
    if (!id) continue;
    modules.set(id, load);
    const start = (inputs?: Inputs) =>
      traced(id, path, async () => {
        const m = await load();
        if (typeof m.run !== "function") throw new Error(`${path} doesn't export run`);
        await m.run(game as never, kit(), withDefaults(m.inputs, inputs));
      });
    runners.set(id, start);
    const run = (inputs?: Inputs) => start(inputs);
    probes.scenario(id, { name: id }, run);
    void load()
      .then((m) => {
        if (typeof m.name === "string" && m.name) probes.scenario(id, { name: m.name }, run);
        addChapters(id, m);
      })
      .catch(() => {
        // The link check reports a file that doesn't load; running it logs the error.
      });
  }
  // A chapter asked for before its file loaded: load the file, then run it.
  const later = (id: string, inputs?: Inputs): Promise<void> | undefined => {
    const file = [...modules.keys()].find((f) => id.startsWith(`${f}.`));
    const load = file ? modules.get(file) : undefined;
    if (!file || !load) return undefined;
    return load().then(async (m) => {
      addChapters(file, m);
      await runners.get(id)?.(inputs);
    });
  };
  return (id, inputs) => runners.get(id)?.(inputs) ?? later(id, inputs);
}
