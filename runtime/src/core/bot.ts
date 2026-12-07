/**
 * Bot runs (doc 22): a scripted bot plays the real game in Mosim's headless runner, as one player
 * type (its `mistakes` and `reactionMs`), through the game's scenarios and drivers. It only measures:
 * attempts and passes per level, minutes per attempt, dead ends (nothing it does changes the
 * driver's state for a while), attempts that never end, time to each step and to the first reward,
 * errors. A level with no driver is reported as such, never guessed.
 *
 * Loaded only in dev with `?mosim=game&mosimBot=1`; the runner calls `__mosimBot.start(plan)` and
 * polls `__mosimBot.result()`. Not an LLM: bots are numbers, like player types.
 */
import { rng } from "../retention/stats";
import type { Driver, DriverAction, RetentionEvent } from "./retention";
import type { MosimRuntime } from "./runtime";

export interface BotPlan {
  /** Level ids in play order. */
  levels: string[];
  /** Chance an action is a random one instead of the driver's `best`. */
  mistakes: number;
  /** Time between actions, ms (jittered ±20%). */
  reactionMs: number;
  seed: number;
  /** Attempts per level (a pass without a scenario moves on with the game). */
  attempts: number;
  /** Nothing in the driver's state changed for this long: a dead end. */
  deadEndMs: number;
  /** An attempt longer than this never ended. */
  attemptMs: number;
  /** How long to wait for a level to start or its driver to appear. */
  waitMs: number;
}

export const BOT_DEFAULTS: Omit<BotPlan, "levels" | "seed"> = {
  mistakes: 0.1,
  reactionMs: 300,
  attempts: 3,
  deadEndMs: 15_000,
  attemptMs: 180_000,
  waitMs: 10_000,
};

export interface BotLevelResult {
  /** Attempts that started. */
  attempts: number;
  passes: number;
  fails: number;
  deadEnds: number;
  /** Attempts still going after `attemptMs`. */
  timeouts: number;
  /** Time of the attempts that passed or failed, ms. */
  attemptMs: number;
  timed: number;
  /** The bot got the level running (a scenario or the game's own flow). */
  reached: boolean;
  /** The level registered a driver. */
  driver: boolean;
  /** The game has a scenario with the level's id. */
  scenario: boolean;
}

export interface BotResult {
  levels: Record<string, BotLevelResult>;
  /** Ms from the start of the run to each step reached. */
  steps: Record<string, number>;
  /** Ms to the first reward the game asked the economy for. */
  firstRewardMs?: number;
  errors: string[];
  ms: number;
}

/** What the bot needs from the page (a fake in tests). */
export interface BotHost {
  driverFor(level: string): Driver | undefined;
  hasScenario(id: string): boolean;
  scenario(id: string): boolean;
  onEvents(fn: (events: RetentionEvent[]) => void): () => void;
  onReward(fn: () => void): () => void;
  onError(fn: (message: string) => void): () => void;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** The action to take: the best hint unless this one is a mistake. */
export function pickAction(
  actions: DriverAction[],
  mistakes: number,
  r: () => number,
): DriverAction | undefined {
  if (actions.length === 0) return undefined;
  const random = () => actions[Math.floor(r() * actions.length)] as DriverAction;
  if (r() < mistakes) return random();
  const score = (a: DriverAction) =>
    typeof a.best === "number" ? a.best : a.best === true ? 1 : a.best === false ? 0 : null;
  const scored = actions.filter((a) => score(a) !== null);
  if (scored.length === 0) return random();
  const top = Math.max(...scored.map((a) => score(a) as number));
  const best = scored.filter((a) => score(a) === top);
  return best[Math.floor(r() * best.length)];
}

/** The driver's state without `done`/`failed`: what changes while the bot gets somewhere. */
function progressKey(state: Record<string, unknown>): string | null {
  const { done: _d, failed: _f, ...rest } = state;
  if (Object.keys(rest).length === 0) return null;
  try {
    return JSON.stringify(rest);
  } catch {
    return null;
  }
}

function safeState(d: Driver): Record<string, unknown> {
  try {
    return d.state() ?? {};
  } catch {
    return {};
  }
}

const fresh = (d: Driver | undefined) => {
  if (!d) return false;
  const s = safeState(d);
  return !s.done && !s.failed;
};

/** Plays the plan and returns what it measured. */
export async function runBot(host: BotHost, plan: BotPlan): Promise<BotResult> {
  const r = rng(plan.seed);
  const t0 = host.now();
  const result: BotResult = { levels: {}, steps: {}, errors: [], ms: 0 };
  let current: string | null = null;
  /** Outcome marks since the attempt began, for the level being played. */
  let marks: { id: string; outcome: string }[] = [];
  let starts = 0;
  const offEvents = host.onEvents((events) => {
    for (const e of events) {
      if (e.type === "step" && e.id && result.steps[e.id] === undefined)
        result.steps[e.id] = host.now() - t0;
      if (e.type === "level" && e.id && e.outcome) {
        if (e.outcome === "start") {
          current = e.id;
          starts++;
        }
        marks.push({ id: e.id, outcome: e.outcome });
      }
    }
  });
  const offReward = host.onReward(() => {
    if (result.firstRewardMs === undefined) result.firstRewardMs = host.now() - t0;
  });
  const offError = host.onError((m) => {
    if (result.errors.length < 20) result.errors.push(m.slice(0, 300));
  });

  const waitFor = async (ok: () => boolean): Promise<boolean> => {
    const until = host.now() + plan.waitMs;
    while (!ok()) {
      if (host.now() >= until) return false;
      await host.sleep(100);
    }
    return true;
  };

  try {
    for (const level of plan.levels) {
      const scenario = host.hasScenario(level);
      const lr: BotLevelResult = {
        attempts: 0,
        passes: 0,
        fails: 0,
        deadEnds: 0,
        timeouts: 0,
        attemptMs: 0,
        timed: 0,
        reached: false,
        driver: false,
        scenario,
      };
      result.levels[level] = lr;
      if (scenario) host.scenario(level);
      lr.reached = await waitFor(() => current === level || fresh(host.driverFor(level)));
      if (!lr.reached) continue;
      for (let a = 0; a < plan.attempts; a++) {
        const startsBefore = starts;
        const ready = await waitFor(
          () => fresh(host.driverFor(level)) || (starts > startsBefore && current === level),
        );
        const driver = host.driverFor(level);
        if (!ready || !driver || !fresh(driver)) break;
        lr.driver = true;
        lr.attempts++;
        marks = [];
        const began = host.now();
        let key = progressKey(safeState(driver));
        let changed = began;
        let outcome: "pass" | "fail" | "dead" | "timeout";
        for (;;) {
          const live = host.driverFor(level) ?? driver;
          const s = safeState(live);
          const marked = marks.filter((m) => m.id === level);
          if (s.done || marked.some((m) => m.outcome === "done")) {
            outcome = "pass";
            break;
          }
          if (s.failed || marked.some((m) => m.outcome === "fail")) {
            outcome = "fail";
            break;
          }
          const now = host.now();
          if (now - began > plan.attemptMs) {
            outcome = "timeout";
            break;
          }
          const k = progressKey(s);
          if (k !== key) {
            key = k;
            changed = now;
          } else if (k !== null && now - changed > plan.deadEndMs) {
            outcome = "dead";
            break;
          }
          let actions: DriverAction[] = [];
          try {
            actions = live.actions();
          } catch {
            actions = [];
          }
          const action = pickAction(actions, plan.mistakes, r);
          if (action) {
            try {
              live.act(action.id);
            } catch (err) {
              if (result.errors.length < 20) result.errors.push(String(err).slice(0, 300));
            }
          }
          const jitter = 0.8 + 0.4 * r();
          await host.sleep(Math.max(16, plan.reactionMs * jitter));
        }
        const took = host.now() - began;
        if (outcome === "pass") lr.passes++;
        else if (outcome === "fail") lr.fails++;
        else if (outcome === "dead") lr.deadEnds++;
        else lr.timeouts++;
        if (outcome === "pass" || outcome === "fail") {
          lr.attemptMs += took;
          lr.timed++;
        }
        const more = a + 1 < plan.attempts;
        if (!more) break;
        if (scenario) {
          host.scenario(level);
          continue;
        }
        // Without a scenario the game's own flow decides: a pass moves on, a fail restarts it.
        if (outcome !== "fail") break;
      }
    }
  } finally {
    offEvents();
    offReward();
    offError();
  }
  result.ms = host.now() - t0;
  return result;
}

/** The page's bot, for the headless runner: `__mosimBot.start(plan)`, then poll `result()`. */
export function installBot(runtime: MosimRuntime): void {
  let done: BotResult | { error: string } | null = null;
  let started = false;
  const host: BotHost = {
    driverFor: (id) => runtime.retention.driverFor(id),
    hasScenario: (id) => runtime.probes.scenarioList().some((w) => w.id === id),
    scenario: (id) => runtime.probes.jump(id),
    onEvents: (fn) => runtime.retention.onEvents((_, events) => fn(events)),
    onReward: (fn) => runtime.economy.onReward(() => fn()),
    onError: (fn) => {
      const h = (e: ErrorEvent) => fn(e.message);
      window.addEventListener("error", h);
      return () => window.removeEventListener("error", h);
    },
    now: () => performance.now(),
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  };
  (globalThis as Record<string, unknown>).__mosimBot = {
    start(plan: Partial<BotPlan> & { levels: string[] }) {
      if (started) return "started";
      started = true;
      runtime.retention.begin();
      void runBot(host, { ...BOT_DEFAULTS, seed: 1, ...plan })
        .then((r) => {
          done = r;
        })
        .catch((err: unknown) => {
          done = { error: err instanceof Error ? err.message : String(err) };
        });
      return "started";
    },
    result: () => done,
  };
}
