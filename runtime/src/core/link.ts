/**
 * The live link (doc 04, dev only): a small JSON WebSocket between the running game and Mosim.
 * Mosim opens the game's dev URL with `?mosim=<mode>&mosimLink=<ws url with token>`; the runtime
 * reads the mode, connects, and streams its tree, rects, logs and perf. Production builds never
 * include this module (the Vite plugin strips it).
 */

import type { Probes, ScenarioInfo, WatchValue } from "./config";
import { WATCH_HZ } from "./config";
import type { Json } from "./json";
import type { Rect } from "./layout";
import type { PatchOp } from "./patch";
import { RETENTION_FLUSH_MS, watchPage } from "./playtest";
import type { CodeMap } from "./props";
import type { RecordSettings } from "./recorder";
import type { QuitStrip, Retention, RetentionEvent } from "./retention";
import type { IssueListener, RuntimeIssue } from "./runtime";
import { Recorder, replay, seedMath, type Take } from "./take";
import { type ScenarioTrace, trace } from "./trace";

export type Mode = "off" | "game" | "scene" | "actor" | "layout";

export interface LinkMode {
  mode: Mode;
  /** `scene=forest-1`. */
  scene?: string;
  /** `id=` for actor and layout modes. */
  id?: string;
  state?: string;
  device?: string;
  /** `scenario=boss` in game mode: jump to that Scenario once the game registers it (doc 28). */
  scenario?: string;
  /** `inputs=<json>` with `scenario`: what the user set for it to start with. */
  inputs?: Record<string, unknown>;
  /**
   * `edit=1` in game mode (Scene view of a Scenario): silent, and once the Scenario has run the
   * game pauses with its editor on, as with the Game view's "Edit".
   */
  edit?: boolean;
  /**
   * `frame=w,h` (CSS px): the Play device's screen, outlined on the stage canvas (which pans and
   * zooms) as what the player sees. Layout mode lays the screen out inside it instead of filling
   * the page; actor mode puts the actor in its middle.
   */
  frame?: [number, number];
  /** Emulated safe area (CSS px: top, right, bottom, left) from `safe=t,r,b,l`. */
  safe?: [number, number, number, number];
  /** The WebSocket URL to Mosim, token included. */
  link?: string;
  /** `mosimBot=1`: Mosim's headless bot plays this page (doc 22, bot runs). */
  bot?: boolean;
}

export function readMode(search: string): LinkMode {
  const q = new URLSearchParams(search);
  const raw = q.get("mosim");
  const mode: Mode =
    raw === "game" || raw === "scene" || raw === "actor" || raw === "layout" ? raw : "off";
  const out: LinkMode = { mode };
  for (const key of ["scene", "id", "state", "device", "scenario"] as const) {
    const v = q.get(key);
    if (v) out[key] = v;
  }
  const safe = q
    .get("safe")
    ?.split(",")
    .map((v) => Number(v));
  if (safe?.length === 4 && safe.every((v) => Number.isFinite(v) && v >= 0))
    out.safe = safe as [number, number, number, number];
  const frame = q
    .get("frame")
    ?.split(",")
    .map((v) => Number(v));
  if (frame?.length === 2 && frame.every((v) => Number.isFinite(v) && v > 0))
    out.frame = frame as [number, number];
  const link = q.get("mosimLink");
  if (link && /^wss?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(link)) out.link = link;
  if (mode === "game" && q.get("mosimBot") === "1") out.bot = true;
  if (mode === "game" && q.get("edit") === "1") out.edit = true;
  const inputs = q.get("inputs");
  if (out.scenario && inputs) {
    try {
      const v: unknown = JSON.parse(inputs);
      if (v && typeof v === "object" && !Array.isArray(v))
        out.inputs = v as Record<string, unknown>;
    } catch {
      // Not JSON: the Scenario starts with its defaults.
    }
  }
  return out;
}

/** Where a node came from: a content file (editable) or code (read-only, with file:line). */
export type NodeSource = { file: string; pointer: string } | { code: string };

export interface TreeNode {
  id: string;
  name: string;
  type: string;
  parent?: string;
  source: NodeSource;
  visible: boolean;
}

export interface LintIssue {
  code: string;
  node: string;
  message: string;
  severity: "error" | "warning";
}

/** Runtime → Mosim. */
export type RuntimeMessage =
  | { type: "hello"; engine: string; version: string; mode: Mode }
  | { type: "tree"; nodes: TreeNode[] }
  | { type: "select"; id: string | null }
  | { type: "rects"; rects: Record<string, Rect> }
  | { type: "lint"; issues: LintIssue[] }
  | { type: "error"; message: string; stack?: string }
  | { type: "log"; level: "log" | "info" | "warn" | "error"; message: string }
  | { type: "perf"; fps: number; ms: number; draws?: number; mem?: number }
  /** `scenario`: the Scenario the Scene view's game has settled and paused on. */
  | { type: "status"; scene?: string; layouts: string[]; paused: boolean; scenario?: string }
  /**
   * A live edit made in the canvas by the editor (doc 04, edit loop). `group` is the same for
   * every patch of one drag, so Mosim keeps one undo step per gesture.
   */
  | { type: "patch"; file: string; ops: PatchOp[]; group?: string }
  /** The editor's tool changed from a key pressed in the canvas. */
  | { type: "tool"; tool: Tool; space?: Space }
  /** A shortcut pressed in the canvas that Mosim runs (undo history lives in Mosim). */
  | { type: "command"; name: "undo" | "redo" }
  /** A problem only the running game sees (`data.missing`, `bind.unknown`, `feel.target`…). */
  | ({ type: "issue" } & RuntimeIssue)
  /** Content changed: earlier issues are dropped, the ones that remain are sent again. */
  | { type: "issue-reset" }
  /** A Scenario's picture (PNG data URL, tile size) from Scene view's open game, once settled. */
  | { type: "scenario-shot"; id: string; png: string }
  /** What a Scenario used while it ran: config values read, moments played, steps named. */
  | ({ type: "scenario-trace" } & ScenarioTrace)
  /** The situations "Show me" can jump to (doc 18), sent whenever one is registered. */
  | { type: "scenarios"; scenarios: ScenarioInfo[] }
  /** An action Mosim asked for (`action`) has run: what it said back, or why it failed. */
  | { type: "action-done"; id: string; ok: boolean; message?: string }
  /** What the player did since the take started, when Mosim asked (`take`, doc 18). */
  | { type: "take"; take: Take }
  /** Live numbers that changed since the last report, at most 4× a second (doc 18). */
  | { type: "watch"; values: Record<string, WatchValue>; units?: Record<string, string> }
  /** Dev plays for Retention (doc 22): one player's events, batched. */
  | { type: "retention"; player: string; events: RetentionEvent[] }
  /** The last seconds before a session ended without the player moving on (doc 22). */
  | { type: "retention-strip"; player: string; strip: QuitStrip }
  /** The selected code-made object's properties (doc 25), or `id: null` when none is. */
  | { type: "props"; id: string | null; info?: CodeProps }
  /**
   * A hand edit to a code-made object (doc 25 Part B), sent on drop: Mosim rewrites the literals
   * at `site`. The game already shows `after`.
   */
  | {
      type: "code-edit";
      site: string;
      /** The object dragged, so a change Mosim can't write is put back on it alone. */
      id?: string;
      changes: CodeChange[];
      group?: string;
      label?: string;
    }
  /** Content changes the game applied (doc 25 Part E), one per batch: the strongest level used. */
  | { type: "applied"; level: ApplyLevel; files: string[]; count: number }
  /** A screenshot Mosim asked for (`capture`): the canvas as a PNG data URL (Studio, doc 08). */
  | { type: "capture-shot"; name: string; png: string }
  /** One piece of a clip being recorded (`record`): base64 MP4 or WebM, in order from 0. */
  | { type: "record-piece"; name: string; seq: number; ext: "mp4" | "webm"; data: string }
  /** The clip ended: every piece has been sent. */
  | { type: "record-end"; name: string }
  /** A screenshot or clip couldn't be made. */
  | { type: "capture-failed"; name: string; error: string }
  /**
   * The game's recorder started (Studio): its tracks as WebCodecs describes them, and how many
   * seconds Mosim keeps for "Save last…". Encoded chunks follow as binary frames.
   */
  | {
      type: "rec-config";
      tracks: Array<{
        kind: "video" | "audio";
        codec: string;
        width?: number;
        height?: number;
        sampleRate?: number;
        channels?: number;
        description?: number[];
      }>;
      replaySeconds: number;
    }
  /** A clip starts with the next chunks (a key frame first). */
  | { type: "rec-clip"; name: string }
  /** The clip ends after the chunks already sent. */
  | { type: "rec-end" }
  /** The recorder stopped. */
  | { type: "rec-stop" }
  /** A marked moment at `ts` µs on the clip's clock; `auto` when the game reported it. */
  | { type: "rec-mark"; ts: number; label: string; auto: boolean }
  /** Where the hero was in the picture: `[µs, x, y]`, x and y from 0 to 1. */
  | { type: "rec-focus"; points: number[][] };

/**
 * How a change reached the running game: `now` set it on the live objects, `rebuild` rebuilt nodes
 * into their same root objects, `restart` restarted the scene, `reload` reloaded the page.
 */
export type ApplyLevel = "now" | "rebuild" | "restart" | "reload";

/** One property change to write into code. `code` is the property table's mapping. */
export interface CodeChange {
  prop: string;
  before: Json;
  after: Json;
  code: CodeMap;
}

/** What the inspector shows for a code-made object. */
export interface CodeProps {
  /** Phaser's type (`Image`). */
  type: string;
  name: string;
  /** `src/scenes/Level.ts:2:14`; unset when untraced. */
  site?: string;
  /** Occurrence at its site and how many objects the site made. */
  n: number;
  count: number;
  values: Record<string, Json>;
  /** Behaviors attached to it (doc 25 C3): class, the line that made it, current settings. */
  behaviors?: Array<{ class: string; site?: string; values: Record<string, Json> }>;
}

/** Scene view tools (doc 05): hand pans, the rest edit the selection. */
export type Tool = "hand" | "move" | "rotate" | "scale" | "rect";
/** Gizmo orientation in 3D: the object's own axes or the world's (X toggles it). */
export type Space = "local" | "world";

/** Where a moment preview plays: a canvas point or a node id from the tree. */
export type MomentAt = { x: number; y: number } | { node: string };

/** Mosim → runtime. */
export type MosimMessage =
  | { type: "select"; id: string | null }
  /** `snap` is the grid step in design (UI) or world pixels; 0 turns snapping off. */
  | { type: "tool"; tool: Tool; snap?: number; space?: Space }
  | { type: "grid"; show: boolean; size?: number }
  /** Frame the node in the editor camera (F). */
  | { type: "focus"; id: string }
  /** Add an actor (or `kit/<component>`) instance at a canvas point (drag from the browser). */
  | { type: "drop"; actor: string; x: number; y: number }
  /** Find the node under a canvas point; the runtime answers with `select` (Game view "Pick"). */
  | { type: "pick"; x: number; y: number }
  | { type: "patch"; file: string; ops: PatchOp[] }
  | { type: "reload"; files: Record<string, Json | null> }
  | { type: "play" }
  | { type: "pause" }
  | { type: "step" }
  | { type: "timescale"; scale: number }
  | { type: "state"; layout: string; state: string }
  | { type: "moment"; id: string; at?: MomentAt }
  /** Emulated device safe area in CSS px (top, right, bottom, left). */
  | { type: "safe"; insets: [number, number, number, number] }
  /** Jump to a scenario the game registered ("Show me", doc 18). */
  | { type: "scenario"; id: string; inputs?: Record<string, unknown> }
  /** Run one of the game's actions (Play › Actions) with what the user filled in. */
  | { type: "action"; id: string; inputs?: Record<string, unknown> }
  /** Scene view (`edit=1`): run another Scenario in the open game and pause once it has settled. */
  | { type: "open-scenario"; id: string }
  /** Send the take so far (doc 18, side by side). */
  | { type: "take" }
  /**
   * Play a take: jump to its scenario (waiting for the game to register it), seed the random
   * and replay its inputs. Old/new values are sent first as `patch`.
   */
  | { type: "replay"; take: Take }
  /** Restart the running scene(s), keeping the page (a knob with `apply: "scene"`, doc 18). */
  | { type: "restart-scene" }
  /** Play as a new player from the next page load (Retention, doc 22). */
  | { type: "retention-new-player" }
  /**
   * Set properties on every object made at a code site (doc 25): a hand edit made elsewhere, or
   * its undo. The code file is already written.
   */
  | {
      type: "code-set";
      site: string;
      values: Record<string, Json>;
      id?: string;
      /** The values are settings of this behavior class, made at `site`. */
      behavior?: string | null;
    }
  /** Edit mode in the Game view: pause and let the editor select and drag code-made objects. */
  | { type: "edit"; on: boolean }
  /** Many files changed at once (a branch switch): reload the page. */
  | { type: "reload-page" }
  /** Take a screenshot of the game for Studio, saved as `name` (doc 08). */
  | { type: "capture"; name: string }
  /**
   * Record a clip of the game for Studio, saved as `name`; paused while its tab isn't showing.
   * `mark` marks a moment (`label`); `replay` starts or stops keeping the last seconds.
   */
  | {
      type: "record";
      action: "start" | "pause" | "resume" | "stop" | "mark" | "replay";
      name: string;
      settings?: Partial<RecordSettings>;
      label?: string;
    }
  /** Asset files changed on disk: reload them in place under the same keys. */
  | {
      type: "asset";
      files: Array<{ kind: "image" | "audio" | "model"; path: string }>;
    };

type Handler<T extends MosimMessage["type"]> = (msg: Extract<MosimMessage, { type: T }>) => void;

/**
 * Set by every `Link`, and a string that survives minification: Mosim's gate fails a production
 * build whose JS contains it (the link must be stripped from production builds).
 */
export const LINK_MARKER = "__mosim_live_link__";

export class Link {
  private ws: WebSocket | null = null;
  private queue: string[] = [];
  private handlers = new Map<string, Set<(msg: MosimMessage) => void>>();
  private retry = 0;
  private closed = false;
  private pendingRects: Record<string, Rect> | null = null;

  constructor(private readonly url: string) {
    (globalThis as Record<string, unknown>)[LINK_MARKER] = true;
    this.connect();
  }

  private connect(): void {
    if (this.closed) return;
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      for (const m of this.queue.splice(0)) ws.send(m);
    };
    ws.onmessage = (e) => {
      let msg: MosimMessage;
      try {
        msg = JSON.parse(String(e.data)) as MosimMessage;
      } catch {
        return;
      }
      for (const h of this.handlers.get(msg.type) ?? []) h(msg);
    };
    ws.onclose = () => {
      this.ws = null;
      if (this.closed) return;
      // Mosim restarts or the project reopens: reconnect with backoff (max 5 s).
      const delay = Math.min(5000, 250 * 2 ** this.retry++);
      setTimeout(() => this.connect(), delay);
    };
  }

  /** A binary frame (an encoded video or sound chunk for Studio); dropped while not connected. */
  sendBinary(bytes: Uint8Array<ArrayBuffer>): void {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(bytes);
  }

  /** Bytes queued on the socket but not sent yet. */
  get buffered(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  send(msg: RuntimeMessage): void {
    const text = JSON.stringify(msg);
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(text);
    else if (this.queue.length < 500) this.queue.push(text);
  }

  /** Rects are batched to one message per frame, and only sent when something changed. */
  sendRects(rects: Record<string, Rect>): void {
    const first = this.pendingRects === null;
    this.pendingRects = { ...(this.pendingRects ?? {}), ...rects };
    if (first) {
      requestAnimationFrame(() => {
        const r = this.pendingRects;
        this.pendingRects = null;
        if (r && Object.keys(r).length > 0) this.send({ type: "rects", rects: r });
      });
    }
  }

  on<T extends MosimMessage["type"]>(type: T, handler: Handler<T>): () => void {
    let set = this.handlers.get(type);
    if (!set) {
      set = new Set();
      this.handlers.set(type, set);
    }
    const h = handler as (msg: MosimMessage) => void;
    set.add(h);
    return () => set.delete(h);
  }

  close(): void {
    this.closed = true;
    this.ws?.close();
  }
}

/** Forwards console output and uncaught errors to Mosim's Game view console. */
export function captureConsole(link: Link): () => void {
  const levels = ["log", "info", "warn", "error"] as const;
  const original = levels.map((l) => console[l]);
  const format = (args: unknown[]) =>
    args
      .map((a) => {
        if (typeof a === "string") return a;
        if (a instanceof Error) return a.stack ?? a.message;
        try {
          return JSON.stringify(a);
        } catch {
          return String(a);
        }
      })
      .join(" ")
      .slice(0, 4000);
  levels.forEach((level, i) => {
    const orig = original[i] as (...args: unknown[]) => void;
    console[level] = (...args: unknown[]) => {
      orig.apply(console, args);
      link.send({ type: "log", level, message: format(args) });
    };
  });
  const onError = (e: ErrorEvent) => {
    link.send({
      type: "error",
      message: e.message,
      ...(e.error instanceof Error && e.error.stack ? { stack: e.error.stack } : {}),
    });
  };
  const onRejection = (e: PromiseRejectionEvent) => {
    const r = e.reason;
    link.send({
      type: "error",
      message: r instanceof Error ? r.message : String(r),
      ...(r instanceof Error && r.stack ? { stack: r.stack } : {}),
    });
  };
  window.addEventListener("error", onError);
  window.addEventListener("unhandledrejection", onRejection);
  return () => {
    levels.forEach((level, i) => {
      console[level] = original[i] as (typeof console)[typeof level];
    });
    window.removeEventListener("error", onError);
    window.removeEventListener("unhandledrejection", onRejection);
  };
}

/** Longest a Scenario may take in the open game before it opens in a fresh page instead. */
const SWITCH_MS = 8000;

/** Sends the runtime's issues to Mosim: the ones so far, then each new one and every reset. */
export function forwardIssues(
  link: Link,
  runtime: { onIssue(fn: IssueListener): () => void },
): () => void {
  return runtime.onIssue((issue) =>
    link.send(issue ? { type: "issue", ...issue } : { type: "issue-reset" }),
  );
}

/**
 * Reports the game's scenarios and watches to Mosim (doc 18) and runs a scenario when asked. Watches are
 * read 4× a second and only the ones that changed are sent.
 */
export function forwardProbes(
  link: Link,
  probes: Probes,
  /** Seeds the engine's own random too (Phaser's `Math.RND`); `Math.random` always is. */
  seedEngine: (seed: number) => void = () => {},
  /** After a scenario Mosim asked for has run: this open game sends its picture (doc 29). */
  pictureScenario: (id: string) => void = () => {},
): () => void {
  const offScenarios = probes.onScenarios((scenarios) =>
    link.send({ type: "scenarios", scenarios }),
  );
  const offAction = link.on("action", (m) => {
    void probes
      .runAction(m.id, m.inputs ?? {})
      .then((r) => link.send({ type: "action-done", id: m.id, ...r }));
  });
  const offTrace = trace.onTrace((t) => link.send({ type: "scenario-trace", ...t }));
  // Takes (side by side): a take starts at the page load and at every scenario Mosim jumps to.
  let unseed: (() => void) | undefined;
  const seed = (n: number) => {
    unseed?.();
    unseed = seedMath(n);
    seedEngine(n);
  };
  const recorder = new Recorder(undefined, seed);
  const offInput = typeof window === "undefined" ? () => {} : recorder.attach();
  recorder.start(null);
  let stopReplay: (() => void) | undefined;
  // The Scenario this page opened on (`?scenario=`, a fresh start): the runtime runs it itself.
  let openedOn =
    typeof location === "undefined" ? null : new URLSearchParams(location.search).get("scenario");
  let picks = 0;
  const off = link.on("scenario", (m) => {
    const pick = ++picks;
    stopReplay?.();
    recorder.start(m.id);
    const fresh = m.id === openedOn;
    openedOn = null;
    if (fresh) return;
    // A game that just connected may not have registered its scenarios yet: wait (5 s at most).
    // Only the newest pick runs. One that fails or hangs in this game (where it is now may not
    // let it run) opens in a fresh page instead of leaving the game stuck where it was.
    const waitFrom = performance.now();
    const wait = async () => {
      if (pick !== picks) return;
      if (!probes.scenarioList().some((s) => s.id === m.id)) {
        if (performance.now() - waitFrom > 5000) console.warn(`[mosim] no scenario "${m.id}"`);
        else setTimeout(() => void wait(), 50);
        return;
      }
      const ran = await Promise.race([
        probes.run(m.id, m.inputs),
        new Promise<false>((r) => setTimeout(() => r(false), SWITCH_MS)),
      ]);
      if (pick !== picks) return;
      if (ran) pictureScenario(m.id);
      else if (typeof location !== "undefined") {
        const url = new URL(location.href);
        url.searchParams.set("scenario", m.id);
        if (m.inputs) url.searchParams.set("inputs", JSON.stringify(m.inputs));
        else url.searchParams.delete("inputs");
        location.replace(url);
      }
    };
    void wait();
  });
  const offTake = link.on("take", () => link.send({ type: "take", take: recorder.current() }));
  const offReplay = link.on("replay", (m) => {
    stopReplay?.();
    const { take } = m;
    const go = () => {
      seed(take.seed);
      if (take.scenario && !probes.jump(take.scenario))
        console.warn(`[mosim] no scenario "${take.scenario}"`);
      stopReplay = replay(take);
    };
    // The game registers its scenarios once its scene is up: wait for it (5 s at most).
    const waitFrom = performance.now();
    const wait = () => {
      const ready = !take.scenario || probes.scenarioList().some((w) => w.id === take.scenario);
      if (ready || performance.now() - waitFrom > 5000) go();
      else setTimeout(wait, 50);
    };
    wait();
  });
  const last = new Map<string, WatchValue>();
  const sentUnit = new Set<string>();
  const timer = setInterval(() => {
    const { values, units } = probes.readWatches();
    const changed: Record<string, WatchValue> = {};
    const newUnits: Record<string, string> = {};
    for (const [id, v] of Object.entries(values)) {
      if (last.has(id) && last.get(id) === v) continue;
      last.set(id, v);
      changed[id] = v;
      const unit = units[id];
      if (unit && !sentUnit.has(id)) {
        sentUnit.add(id);
        newUnits[id] = unit;
      }
    }
    if (Object.keys(changed).length > 0)
      link.send({
        type: "watch",
        values: changed,
        ...(Object.keys(newUnits).length > 0 ? { units: newUnits } : {}),
      });
  }, 1000 / WATCH_HZ);
  return () => {
    offScenarios();
    offAction();
    offTrace();
    off();
    offTake();
    offReplay();
    offInput();
    stopReplay?.();
    unseed?.();
    clearInterval(timer);
  };
}

/**
 * Sends the game's retention events to Mosim (doc 22, dev plays): marks, errors, long frames and a
 * play-time heartbeat; the page hiding ends the session (maybe keeping a quit strip) and flushes.
 */
export function forwardRetention(link: Link, retention: Retention): () => void {
  let pending: RetentionEvent[] = [];
  let player = retention.playerId;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const flush = () => {
    timer = null;
    if (pending.length === 0) return;
    link.send({ type: "retention", player, events: pending });
    pending = [];
  };
  const offEvents = retention.onEvents((p, events) => {
    if (p !== player) flush();
    player = p;
    pending.push(...events);
    if (timer === null) timer = setTimeout(flush, RETENTION_FLUSH_MS);
  });
  const offStrip = retention.onStrip((p, strip) =>
    link.send({ type: "retention-strip", player: p, strip }),
  );
  const offNew = link.on("retention-new-player", () => retention.newPlayer());
  const offPage = watchPage(retention, flush);
  return () => {
    flush();
    offEvents();
    offStrip();
    offNew();
    offPage();
  };
}
