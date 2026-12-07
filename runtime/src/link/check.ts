/**
 * The play check's side in the page (doc 29): Mosim's headless runner opens the game, waits for
 * `__mosimCheck.ready()`, starts a Scenario (seeded, with its take's inputs when it has one), and
 * reads `__mosimCheck.result()`: what happened, to compare with the take's. Mosim's `show` reads
 * `played()` and `frame()` too, while it steps the page's clock.
 */
import type { Probes } from "../core/config";
import { happened, type Played, played, replay, seedMath, type Take } from "../core/take";
import { type ScenarioTrace, TRACE_TAIL_MS, trace } from "../core/trace";
import type { RunScenario } from "./scenarios";

export interface CheckInput {
  scenario: string;
  /** The take to replay; none: the Scenario runs alone for `ms`. */
  take?: Take;
  ms?: number;
}

export interface CheckResult {
  happened: string[];
  /** The Scenario never registered (no such file in the running game). */
  missing?: boolean;
  /** What it read and played (Mosim links it to its knobs and moments from this). */
  trace?: ScenarioTrace;
}

/** What the game shows at one frame, read by the engine's hook (no game code needed). */
export interface FrameNumbers {
  /** Each camera drawing now: where it looks and its zoom. */
  cameras: { name: string; x: number; y: number; zoom: number }[];
  /** How fast game time runs (1 normal, near 0 in a freeze). */
  timeScale: number;
}

export interface CheckApi {
  ready(): boolean;
  start(input: CheckInput): void;
  result(): CheckResult | null;
  /** What played since `start`, with times on the page's clock. */
  played(): Played[];
  frame(): FrameNumbers | null;
}

/** How long a Scenario without a take runs, after its `run` settles, before the shot. */
export const SCENARIO_MS = 3000;
/** Time for the last frame of a take to settle before the shot. */
const SETTLE_MS = 500;

export function installCheck(
  probes: Probes,
  runScenario: RunScenario,
  /** Calls back once the game is up (its first frame is about to draw). */
  onReady: (done: () => void) => void,
  /** Seeds the engine's own random numbers, when it has them. */
  seedEngine: (seed: number) => void = () => {},
  /** Reads the cameras and time scale now. */
  frame: () => FrameNumbers | null = () => null,
) {
  let booted = false;
  let result: CheckResult | null = null;
  onReady(() => requestAnimationFrame(() => (booted = true)));
  const api: CheckApi = {
    ready: () => booted,
    start(input) {
      result = null;
      const seed = input.take?.seed ?? 1;
      seedMath(seed);
      seedEngine(seed);
      happened.reset();
      played.reset();
      let traced: ScenarioTrace | undefined;
      const off = trace.onTrace((t) => {
        if (t.id === input.scenario) traced = t;
      });
      // A file Scenario (or one of its chapters) is waited for; one the game registers itself
      // (doc 18) runs at once.
      let ran = runScenario(input.scenario);
      if (!ran) {
        if (!probes.scenarioList().some((s) => s.id === input.scenario)) {
          off();
          result = { happened: [], missing: true };
          return;
        }
        probes.jump(input.scenario);
        ran = Promise.resolve();
      }
      void ran.then(() => {
        if (input.take) replay(input.take);
        const ms = (input.take?.ms ?? input.ms ?? SCENARIO_MS) + SETTLE_MS;
        // Waits (a little) for the trace too: it closes shortly after `run` settles.
        const until = performance.now() + ms + TRACE_TAIL_MS + 500;
        const finish = () => {
          if (!traced && performance.now() < until) {
            setTimeout(finish, 100);
            return;
          }
          off();
          result = { happened: happened.list.slice(), ...(traced ? { trace: traced } : {}) };
        };
        setTimeout(finish, ms);
      });
    },
    result: () => result,
    played: () => played.list.slice(),
    frame,
  };
  (globalThis as { __mosimCheck?: CheckApi }).__mosimCheck = api;
}
