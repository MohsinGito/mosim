/**
 * Configs (doc 18): the values a game is tuned by, in its own `<id>.tuning.json` files (read with
 * the content loader's `content.config("player")`) or, in a game on the runtime,
 * `.mosim/content/config/<id>.json`. The game reads them by id at the time of use:
 * `config.use("player").jump.height`. `use()` returns the same
 * object for the whole run and Mosim patches it in place when a value changes (a slider, a hot
 * reload, a preset), so code that reads at the time of use never goes stale.
 *
 * Scenarios and watches are the dev-only side: the game registers named situations Mosim can jump
 * to ("Show me") and a few live numbers Mosim shows next to the knobs. Outside dev both are
 * no-ops, so the shipped game never runs them.
 */

import { didYouMean } from "./ids";
import type { Json, JsonObject } from "./json";
import { obj } from "./json";
import type { IssueDetail } from "./store";

declare global {
  /**
   * Config id → the type of its `values`, written by the Vite plugin to
   * `.mosim/types/mosim-config.d.ts` (doc 18). Until that file is included, every config is a
   * plain JSON object.
   */
  interface MosimConfigs {}
}

/** A config id: the game's own once `mosim-config.d.ts` is included, else any string. */
export type ConfigId = [keyof MosimConfigs] extends [never] ? string : keyof MosimConfigs & string;

/** The values of one config. */
export type ConfigValues<K extends string> = K extends keyof MosimConfigs
  ? MosimConfigs[K]
  : JsonObject;

type Listener = { id: string | undefined; fn: (id: string) => void };

function clone<T extends Json>(v: T): T {
  return structuredClone(v);
}

/**
 * Makes `target` equal to `source` without replacing it: objects and arrays keep their identity
 * (so references the game holds see the change), only leaves are assigned.
 */
export function patchInPlace(target: JsonObject | Json[], source: JsonObject | Json[]): void {
  if (Array.isArray(target) && Array.isArray(source)) {
    target.length = Math.min(target.length, source.length);
    source.forEach((v, i) => {
      const t = target[i];
      if (t !== undefined && sameShape(t, v)) patchInPlace(t as JsonObject, v as JsonObject);
      else target[i] = clone(v);
    });
    return;
  }
  const t = target as JsonObject;
  const s = source as JsonObject;
  for (const k of Object.keys(t)) if (!(k in s)) delete t[k];
  for (const [k, v] of Object.entries(s)) {
    const cur = t[k];
    if (cur !== undefined && sameShape(cur, v)) patchInPlace(cur as JsonObject, v as JsonObject);
    else t[k] = clone(v);
  }
}

function sameShape(a: Json, b: Json): boolean {
  if (Array.isArray(a)) return Array.isArray(b);
  return obj(a) !== undefined && obj(b) !== undefined;
}

function at(values: Json | undefined, path: string[]): Json | undefined {
  let v = values;
  for (const seg of path) {
    if (Array.isArray(v)) v = v[Number(seg)];
    else if (v && typeof v === "object") v = v[seg];
    else return undefined;
  }
  return v;
}

function setAt(values: JsonObject, path: string[], value: Json): boolean {
  const parent = at(values, path.slice(0, -1));
  const key = path[path.length - 1];
  if (key === undefined || !parent || typeof parent !== "object") return false;
  if (Array.isArray(parent)) {
    const i = Number(key);
    if (!Number.isInteger(i) || i < 0 || i >= parent.length) return false;
    parent[i] = clone(value);
  } else {
    if (!(key in parent)) return false;
    parent[key] = clone(value);
  }
  return true;
}

export class Config {
  /** Live objects handed out by `use()`, by id. */
  private live = new Map<string, JsonObject>();
  private listeners = new Set<Listener>();
  /** Presets applied at runtime (`preset()`), re-applied when the file reloads. */
  private active = new Map<string, string>();

  constructor(
    private readonly files: () => Record<string, JsonObject>,
    private readonly warn: (message: string, detail?: IssueDetail) => void,
  ) {}

  /** The ids of every config file. */
  ids(): string[] {
    return Object.keys(this.files());
  }

  /** A config's values as a live object: the same object all run, patched in place. */
  use<K extends ConfigId>(id: K): ConfigValues<K> {
    let live = this.live.get(id);
    if (!live) {
      live = this.compute(id) ?? {};
      if (!this.files()[id]) {
        this.warn(`no config "${id}" (no ${id}.tuning.json)${didYouMean(id, this.ids())}`, {
          code: "config.missing",
          ref: `config:${id}`,
        });
      }
      this.live.set(id, live);
    }
    return live as ConfigValues<K>;
  }

  /** One value by `<id>.<path>` (`player.jump.height`), or `fallback` when it isn't there. */
  get<T extends Json>(path: string, fallback: T): T {
    const [id, ...rest] = path.split(".");
    if (!id || rest.length === 0) return fallback;
    // A path names any config, typed ids or not.
    const v = at(this.use(id as ConfigId), rest);
    if (v === undefined) {
      this.warn(`config "${path}" isn't in config ${id}; using ${String(fallback)}`, {
        code: "config.path",
        ref: `config:${path}`,
        file: `config/${id}.json`,
      });
      return fallback;
    }
    return v as T;
  }

  /**
   * Called after a config changes (a live patch, a hot reload, a preset). With an id, only for
   * that file. Use it for values copied at boot (a pool size, a tilemap).
   */
  onChange(fn: (id: string) => void): () => void;
  onChange(id: ConfigId, fn: (id: string) => void): () => void;
  onChange(a: string | ((id: string) => void), b?: (id: string) => void): () => void {
    const entry: Listener =
      typeof a === "function" ? { id: undefined, fn: a } : { id: a, fn: b ?? (() => {}) };
    this.listeners.add(entry);
    return () => this.listeners.delete(entry);
  }

  /** The presets applied at runtime, by config id (recorded with each session, doc 22). */
  activePresets(): Record<string, string> {
    return Object.fromEntries(this.active);
  }

  /** The preset names a config has. */
  presets(id: ConfigId): string[] {
    return Object.keys(obj(this.files()[id]?.presets) ?? {});
  }

  /**
   * Applies a preset in memory (a difficulty menu in the shipped game); `null` goes back to the
   * file's values. Returns false when the preset doesn't exist.
   */
  preset(id: ConfigId, name: string | null): boolean {
    if (name !== null && !obj(obj(this.files()[id]?.presets)?.[name])) {
      this.warn(`config "${id}" has no preset "${name}"`, {
        code: "config.preset",
        ref: `config:${id}`,
      });
      return false;
    }
    if (name === null) this.active.delete(id);
    else this.active.set(id, name);
    this.reload([id]);
    return true;
  }

  /** Re-reads changed files into the live objects (in place), then tells listeners. */
  reload(ids: string[] = [...this.live.keys()]): void {
    for (const id of ids) {
      const live = this.live.get(id);
      if (!live) continue;
      patchInPlace(live, this.compute(id) ?? {});
    }
    for (const id of ids) {
      for (const l of this.listeners) if (l.id === undefined || l.id === id) l.fn(id);
    }
  }

  /** The values a file gives now, with the active runtime preset on top. */
  private compute(id: string): JsonObject | undefined {
    const file = this.files()[id];
    const values = obj(file?.values);
    if (!values) return undefined;
    const out = clone(values);
    const name = this.active.get(id);
    const preset = name ? obj(obj(file?.presets)?.[name]) : undefined;
    for (const [path, v] of Object.entries(preset ?? {})) setAt(out, path.split("."), v);
    return out;
  }
}

// --- Scenarios and watches (dev) --------------------------------------------------------------------

export interface ScenarioInfo {
  id: string;
  name: string;
}

export interface ScenarioOptions {
  /** What Mosim's "Show me" calls it ("Jump over the pit"). */
  name?: string;
}

/** Runs one of the game's actions (Play › Actions) with what the user filled in. */
export type ActionRun = (inputs: Record<string, unknown>) => unknown;
/** Runs a scenario with what the user set before it starts (its defaults when absent). */
export type ScenarioRun = (inputs?: Record<string, unknown>) => unknown;

export interface WatchOptions {
  unit?: string;
}

export type WatchValue = number | string | boolean | null;

/** Most watch reports per second. */
export const WATCH_HZ = 4;

/**
 * The situations a game can jump to and the numbers it reports, for Mosim's Configs tab. Only
 * dev builds keep them; elsewhere `scenario` and `watch` do nothing.
 */
export class Probes {
  private scenarios = new Map<string, { name: string; run: ScenarioRun }>();
  private watches = new Map<string, { read: () => unknown; unit?: string }>();
  private scenarioListeners = new Set<(scenarios: ScenarioInfo[]) => void>();
  private actions = new Map<string, ActionRun>();
  private restart: (() => void) | undefined;

  constructor(readonly enabled: boolean) {}

  /** Registers a situation Mosim can jump to. Registering an id again replaces it. */
  scenario(id: string, options: ScenarioOptions, run: ScenarioRun): void {
    if (!this.enabled) return;
    this.scenarios.set(id, { name: options.name ?? id, run });
    const list = this.scenarioList();
    for (const fn of this.scenarioListeners) fn(list);
  }

  /** Registers an action Play › Actions can run in this game. Registering an id again replaces it. */
  action(id: string, run: ActionRun): void {
    if (this.enabled) this.actions.set(id, run);
  }

  /** Runs an action and waits for it: what it returned to show the user, or why it failed. */
  async runAction(
    id: string,
    inputs: Record<string, unknown>,
  ): Promise<{ ok: boolean; message?: string }> {
    const run = this.actions.get(id);
    if (!run) return { ok: false, message: `No action "${id}" in the game.` };
    try {
      const out = await run(inputs);
      return { ok: true, ...(out === undefined || out === null ? {} : { message: String(out) }) };
    } catch (err) {
      console.error(`[mosim] action "${id}" failed`, err);
      return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Reports a live number next to the knobs (read a few times a second, sent when it changes). */
  watch(id: string, read: () => unknown, options: WatchOptions = {}): void {
    if (!this.enabled) return;
    this.watches.set(id, { read, ...(options.unit ? { unit: options.unit } : {}) });
  }

  /** How the game restarts its scene for knobs marked `apply: "scene"` (Three has no scenes). */
  onSceneRestart(fn: () => void): void {
    if (this.enabled) this.restart = fn;
  }

  /** Runs the game's scene restart; false when it registered none. */
  restartScene(): boolean {
    if (!this.restart) return false;
    try {
      this.restart();
    } catch (err) {
      console.error("[mosim] scene restart failed", err);
    }
    return true;
  }

  scenarioList(): ScenarioInfo[] {
    return [...this.scenarios].map(([id, w]) => ({ id, name: w.name }));
  }

  onScenarios(fn: (scenarios: ScenarioInfo[]) => void): () => void {
    this.scenarioListeners.add(fn);
    fn(this.scenarioList());
    return () => this.scenarioListeners.delete(fn);
  }

  /** Runs a scenario with what the user set (its defaults when absent); false when there's no such scenario or it threw. */
  jump(id: string, inputs?: Record<string, unknown>): boolean {
    const w = this.scenarios.get(id);
    if (!w) return false;
    try {
      w.run(inputs);
      return true;
    } catch (err) {
      console.error(`[mosim] scenario "${id}" failed`, err);
      return false;
    }
  }

  /** Runs a scenario and waits for a promise it returns; false as with `jump`. */
  async run(id: string, inputs?: Record<string, unknown>): Promise<boolean> {
    const w = this.scenarios.get(id);
    if (!w) return false;
    try {
      await w.run(inputs);
      return true;
    } catch (err) {
      console.error(`[mosim] scenario "${id}" failed`, err);
      return false;
    }
  }

  /** Every watch's current value (numbers rounded to 3 decimals) and unit. */
  readWatches(): { values: Record<string, WatchValue>; units: Record<string, string> } {
    const values: Record<string, WatchValue> = {};
    const units: Record<string, string> = {};
    for (const [id, w] of this.watches) {
      let v: unknown;
      try {
        v = w.read();
      } catch {
        v = null;
      }
      values[id] =
        typeof v === "number"
          ? Number.isFinite(v)
            ? Math.round(v * 1000) / 1000
            : null
          : typeof v === "string" || typeof v === "boolean"
            ? v
            : null;
      if (w.unit) units[id] = w.unit;
    }
    return { values, units };
  }
}

// --- Types --------------------------------------------------------------------------------------

function typeOf(v: Json, indent: string): string {
  if (v === null) return "null";
  if (typeof v === "number") return "number";
  if (typeof v === "string") return "string";
  if (typeof v === "boolean") return "boolean";
  if (Array.isArray(v)) {
    if (v.length === 0) return "unknown[]";
    if (v.every((x) => typeof x === "number")) return "number[]";
    if (v.every((x) => typeof x === "string")) return "string[]";
    const rows = v.filter((x): x is JsonObject => obj(x) !== undefined);
    if (rows.length === v.length) return `Array<${rowType(rows, indent)}>`;
    return "unknown[]";
  }
  return objectType(v, indent);
}

function key(k: string): string {
  return /^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k);
}

function objectType(o: JsonObject, indent: string): string {
  const inner = `${indent}  `;
  const fields = Object.entries(o).map(([k, v]) => `${inner}${key(k)}: ${typeOf(v, inner)};`);
  return fields.length ? `{\n${fields.join("\n")}\n${indent}}` : "Record<string, never>";
}

/** One type for every row of a list: fields some rows lack are optional. */
function rowType(rows: JsonObject[], indent: string): string {
  const inner = `${indent}  `;
  const keys = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const fields = keys.map((k) => {
    const present = rows.filter((r) => k in r).map((r) => r[k] as Json);
    const types = [...new Set(present.map((v) => typeOf(v, inner)))];
    const optional = present.length < rows.length ? "?" : "";
    return `${inner}${key(k)}${optional}: ${types.join(" | ")};`;
  });
  return `{\n${fields.join("\n")}\n${indent}}`;
}

/**
 * `.mosim/types/mosim-config.d.ts`: each config's values as a type, so
 * `config.use("player").jump.hieght` is a type error an agent fixes for free.
 */
export function configDeclaration(configs: Record<string, JsonObject>): string {
  const entries = Object.keys(configs)
    .sort()
    .map((id) => {
      const values = obj(configs[id]?.values) ?? {};
      return `  ${JSON.stringify(id)}: ${objectType(values, "  ")};`;
    });
  return [
    "// Generated by @mosim/runtime/vite from .mosim/content/config (doc 18). Do not edit.",
    '// Add ".mosim/types" to tsconfig "include" so config values are typed.',
    "type Json = null | boolean | number | string | Json[] | { [key: string]: Json };",
    "interface MosimConfigs {",
    ...entries,
    "}",
    "",
  ].join("\n");
}

/** What production bundles keep of a config file: its values and presets, not the knob words. */
export function shippedConfig(file: Json): Json {
  const o = obj(file);
  if (!o) return file;
  const out: JsonObject = {};
  for (const k of ["id", "values", "presets"]) if (o[k] !== undefined) out[k] = o[k] as Json;
  return out;
}
