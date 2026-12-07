/**
 * Retention marks (doc 22): the game says where a new player got to (`step`) and how each level
 * went (`level(id).start()/.fail()/.done()`); sessions, pure play time and runtime errors are
 * recorded without any call. In dev the events go to Mosim over the live link (`forwardRetention`),
 * where they become the game's own funnel. Playtest builds record too and hand events to whatever
 * the game offers (`onEvents`, or the target's `collect` URL); Mosim reads them back through the
 * game's `retention.events` adapter (doc 22, real players). Production records nothing.
 *
 * Dev and playtest builds also keep quit strips (`onStrip`): the last 30 s before a session ended
 * without the player moving on.
 *
 * `driver(id, …)` tells bots what they can do in a level (bot runs, doc 22 R4). It is dev only and
 * the Vite plugin strips it from production builds.
 */
import type { JsonObject } from "./json";
import type { IssueDetail } from "./runtime";
import { type QuitStrip, StripRecorder } from "./strip";

export type { QuitStrip, StripFrame, StripInput, StripMark } from "./strip";

export type RetentionKind = "step" | "level";

/** A step or level id: a literal union once the game includes `.mosim/types/mosim-ids.d.ts`. */
export type RetentionId<K extends RetentionKind> = MosimIds extends {
  [P in K]: infer U extends string;
}
  ? U
  : string;

/** One thing that happened, as it is stored (`.mosim/local/retention/plays/<player>.jsonl`). */
export interface RetentionEvent {
  /** Unix ms. */
  t: number;
  type: "session" | "play" | "step" | "level" | "error" | "long-frame";
  session: string;
  /** Pure play time of this session so far, in ms. */
  playMs: number;
  id?: string;
  outcome?: "start" | "fail" | "done";
  message?: string;
  ms?: number;
  /** Config presets in use when the session started (`{ difficulty: "easy" }`). */
  presets?: Record<string, string>;
  /** Split-test variants this player is in (`{ "jump-height": "floaty" }`). */
  variants?: Record<string, string>;
}

/** An action a bot can take in a level; `best` is the hint it follows when not making a mistake. */
export interface DriverAction {
  id: string;
  best?: number | boolean;
}

/**
 * What bots can do in one level. `state()` says when it's over; any other fields it returns (a
 * position, a score) let bots notice a dead end: nothing they do changes them for a while.
 */
export interface Driver {
  actions: () => DriverAction[];
  act: (id: string) => void;
  state: () => { done?: boolean; failed?: boolean; [key: string]: unknown };
}

export interface LevelMarks {
  start(): void;
  fail(): void;
  done(): void;
}

export type RetentionSink = (player: string, events: RetentionEvent[]) => void;
export type StripSink = (player: string, strip: QuitStrip) => void;

/** Where the player id and reached steps live between page loads. */
export interface RetentionStore {
  get(key: string): string | null;
  set(key: string, value: string): void;
  remove(key: string): void;
}

const PLAYER_KEY = "mosim.retention.player";
const STEPS_KEY = "mosim.retention.steps";
/** A frame longer than this is a long frame. */
export const LONG_FRAME_MS = 200;

function memoryStore(): RetentionStore {
  const m = new Map<string, string>();
  return {
    get: (k) => m.get(k) ?? null,
    set: (k, v) => void m.set(k, v),
    remove: (k) => void m.delete(k),
  };
}

function browserStore(): RetentionStore {
  if (typeof window === "undefined") return memoryStore();
  try {
    const ls = window.localStorage;
    if (!ls) return memoryStore();
    return {
      get: (k) => ls.getItem(k),
      set: (k, v) => ls.setItem(k, v),
      remove: (k) => ls.removeItem(k),
    };
  } catch {
    return memoryStore();
  }
}

function randomId(): string {
  const bytes = new Uint8Array(8);
  globalThis.crypto?.getRandomValues?.(bytes);
  if (bytes.every((b) => b === 0)) for (let i = 0; i < 8; i++) bytes[i] = Math.random() * 256;
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface RetentionOptions {
  /** Records only when true (dev with a link). */
  record: boolean;
  /** The step and level ids the files define, for dev warnings. */
  ids: () => { steps: Set<string>; levels: Set<string> };
  warn: (message: string, detail?: IssueDetail) => void;
  presets?: () => Record<string, string>;
  /** Split-test variants assigned to this player, recorded with each session. */
  variants?: () => Record<string, string>;
  /** Keep quit strips (dev with a link, playtest builds). */
  strips?: boolean;
  store?: RetentionStore;
  now?: () => number;
  clock?: () => number;
}

export class Retention {
  private readonly store: RetentionStore;
  private readonly now: () => number;
  private readonly clock: () => number;
  private player = "";
  private reached = new Set<string>();
  private readonly session = randomId();
  private sinks = new Set<RetentionSink>();
  private queue: RetentionEvent[] = [];
  private started = false;
  /** Pure play time before the current running stretch. */
  private playedMs = 0;
  /** `clock()` when play last resumed; null while paused (hidden tab, an ad, loading). */
  private runningSince: number | null = null;
  private holds = 0;
  private hidden = false;
  private readonly drivers = new Map<string, Driver>();
  private readonly recorder: StripRecorder | undefined;
  private stripSinks = new Set<StripSink>();
  private pendingStrip: QuitStrip | undefined;

  constructor(private readonly options: RetentionOptions) {
    this.store = options.store ?? browserStore();
    this.now = options.now ?? (() => Date.now());
    this.clock = options.clock ?? (() => globalThis.performance?.now() ?? Date.now());
    this.recorder = options.record && options.strips ? new StripRecorder(this.now) : undefined;
    this.loadPlayer();
  }

  private loadPlayer(): void {
    let id = this.store.get(PLAYER_KEY);
    if (!id || !/^[a-z0-9-]{1,64}$/.test(id)) {
      id = randomId();
      this.store.set(PLAYER_KEY, id);
    }
    this.player = id;
    try {
      const steps = JSON.parse(this.store.get(STEPS_KEY) ?? "[]") as unknown;
      this.reached = new Set(
        Array.isArray(steps) ? steps.filter((s) => typeof s === "string") : [],
      );
    } catch {
      this.reached = new Set();
    }
  }

  /** Whether events are recorded (dev, a game Mosim plays). */
  get recording(): boolean {
    return this.options.record;
  }

  /** The id the plays are stored under. */
  get playerId(): string {
    return this.player;
  }

  /** A new player marks a step: once per player, later calls are ignored. */
  step(id: RetentionId<"step">): void {
    this.check("steps", id);
    if (this.reached.has(id)) return;
    this.reached.add(id);
    this.store.set(STEPS_KEY, JSON.stringify([...this.reached]));
    this.emit({ type: "step", id });
  }

  /** `level("forest-1").start()`, `.fail()`, `.done()`. */
  level(id: RetentionId<"level">): LevelMarks {
    this.check("levels", id);
    const mark = (outcome: "start" | "fail" | "done") => () =>
      this.emit({ type: "level", id, outcome });
    return { start: mark("start"), fail: mark("fail"), done: mark("done") };
  }

  /** What bots can do in a level (dev and bot runs only; stripped from production builds). */
  driver(id: RetentionId<"level">, driver: Driver): void {
    if (!this.options.record) return;
    this.drivers.set(id, driver);
  }

  /** Whether quit strips are kept (dev with a link, playtest builds). */
  get strips(): boolean {
    return this.recorder !== undefined;
  }

  /** Offers the game's canvas right after it rendered; a strip keeps one every 0.5 s. */
  stripFrame(canvas: unknown): void {
    this.recorder?.frame(canvas);
  }

  /** A press or key for the strip (`x`, `y` as 0–1 of the page). */
  stripInput(input: Parameters<StripRecorder["input"]>[0]): void {
    this.recorder?.input(input);
  }

  /**
   * The session ends now (the page hid): a strip is kept when the player didn't move on in the
   * last 30 s. Strips go to `onStrip` sinks.
   */
  endSession(): void {
    if (!this.recorder || !this.started) return;
    const strip = this.recorder.take(this.session, this.playMs());
    if (!strip) return;
    if (this.stripSinks.size === 0) {
      this.pendingStrip = strip;
      return;
    }
    for (const sink of this.stripSinks) sink(this.player, strip);
  }

  /** Receives quit strips (the live link in dev, the game's own upload in playtest builds). */
  onStrip(sink: StripSink): () => void {
    this.stripSinks.add(sink);
    if (this.pendingStrip) {
      sink(this.player, this.pendingStrip);
      this.pendingStrip = undefined;
    }
    return () => this.stripSinks.delete(sink);
  }

  /** The drivers registered so far, by level id. */
  driverFor(id: string): Driver | undefined {
    return this.drivers.get(id);
  }

  /** Pauses play time while an ad or a loading screen shows: `hold(true)` … `hold(false)`. */
  hold(on: boolean): void {
    this.holds = Math.max(0, this.holds + (on ? 1 : -1));
    this.sync();
  }

  /** The page was hidden or shown (a hidden tab isn't play time). */
  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.sync();
    if (hidden) this.emit({ type: "play" });
  }

  /** Forgets this browser's player: the next page load plays as a new player. */
  newPlayer(): void {
    this.store.remove(PLAYER_KEY);
    this.store.remove(STEPS_KEY);
    this.loadPlayer();
  }

  /** A runtime error (recorded automatically by the link). */
  error(message: string): void {
    this.emit({ type: "error", message: message.slice(0, 300) });
  }

  /** A frame that took `ms` (only long ones are recorded). */
  frame(ms: number): void {
    if (ms >= LONG_FRAME_MS) this.emit({ type: "long-frame", ms: Math.round(ms) });
  }

  /** A heartbeat with the session's play time so far. */
  tick(): void {
    if (this.started) this.emit({ type: "play" });
  }

  /** Receives events (the live link); what happened before it subscribed comes first. */
  onEvents(sink: RetentionSink): () => void {
    this.sinks.add(sink);
    if (this.queue.length > 0) sink(this.player, this.queue.splice(0));
    return () => this.sinks.delete(sink);
  }

  /** Pure play time of this session so far, in ms. */
  playMs(): number {
    const running = this.runningSince === null ? 0 : this.clock() - this.runningSince;
    return Math.round(this.playedMs + running);
  }

  private sync(): void {
    const shouldRun = this.started && this.holds === 0 && !this.hidden;
    if (shouldRun && this.runningSince === null) this.runningSince = this.clock();
    if (!shouldRun && this.runningSince !== null) {
      this.playedMs += this.clock() - this.runningSince;
      this.runningSince = null;
    }
  }

  private check(list: "steps" | "levels", id: string): void {
    const ids = this.options.ids();
    // Only warn once the game has the file, so marks can come before the list.
    if (ids[list].size === 0 || ids[list].has(id)) return;
    const kind = list === "steps" ? "step" : "level";
    this.options.warn(
      `${kind} "${id}" isn't in .mosim/content/retention/${list}.json (add it there, with words)`,
      { code: "retention.missing", ref: `${kind}:${id}`, file: `retention/${list}.json` },
    );
  }

  private emit(event: Omit<RetentionEvent, "t" | "session" | "playMs">): void {
    if (!this.options.record) return;
    if (!this.started) {
      this.started = true;
      this.sync();
      const presets = this.options.presets?.() ?? {};
      const variants = this.options.variants?.() ?? {};
      this.push({
        type: "session",
        ...(Object.keys(presets).length > 0 ? { presets } : {}),
        ...(Object.keys(variants).length > 0 ? { variants } : {}),
      });
    }
    if ((event.type === "step" || event.type === "level") && event.id)
      this.recorder?.mark({
        type: event.type,
        id: event.id,
        ...(event.outcome ? { outcome: event.outcome } : {}),
      });
    this.push(event);
  }

  private push(event: Omit<RetentionEvent, "t" | "session" | "playMs">): void {
    const full: RetentionEvent = {
      ...event,
      t: this.now(),
      session: this.session,
      playMs: this.playMs(),
    };
    if (this.sinks.size === 0) {
      if (this.queue.length < 1000) this.queue.push(full);
      return;
    }
    for (const sink of this.sinks) sink(this.player, [full]);
  }

  /** Starts the session now (the link calls this once the game runs). */
  begin(): void {
    if (!this.options.record || this.started) return;
    this.emit({ type: "play" });
  }
}

/** The ids a retention list file defines (`steps.json` → its step ids). */
export function retentionIds(file: unknown, list: "steps" | "levels"): Set<string> {
  const rows = (file as JsonObject | undefined)?.[list];
  const out = new Set<string>();
  if (Array.isArray(rows))
    for (const r of rows) {
      const id = (r as JsonObject | null)?.id;
      if (typeof id === "string") out.add(id);
    }
  return out;
}
