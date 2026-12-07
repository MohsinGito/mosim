import { describe, expect, it } from "vitest";
import { type BotHost, type BotPlan, pickAction, runBot } from "./bot";
import { assignVariants, runningTests, stableHash } from "./playtest";
import type { Driver, RetentionEvent } from "./retention";
import { StripRecorder } from "./strip";

/** A fake page: one level per scenario; `pass` decides an attempt from the actions taken. */
function host(options: { scenarios: boolean; pass: (actions: string[]) => boolean | null }) {
  let t = 0;
  const drivers = new Map<string, Driver>();
  const sinks = new Set<(e: RetentionEvent[]) => void>();
  const emit = (e: Omit<RetentionEvent, "t" | "session" | "playMs">) => {
    for (const s of sinks) s([{ ...e, t, session: "s", playMs: t }]);
  };
  const start = (id: string) => {
    const taken: string[] = [];
    let state: { done?: boolean; failed?: boolean; x: number } = { x: 0 };
    drivers.set(id, {
      actions: () => [
        { id: "left", best: 0 },
        { id: "right", best: 1 },
      ],
      act: (a) => {
        taken.push(a);
        state = { ...state, x: state.x + (a === "right" ? 1 : 0) };
        const out = options.pass(taken);
        if (out === true) {
          state = { ...state, done: true };
          emit({ type: "level", id, outcome: "done" });
        } else if (out === false) state = { ...state, failed: true };
      },
      state: () => state,
    });
    emit({ type: "level", id, outcome: "start" });
    if (id === "l1") emit({ type: "step", id: "move" });
  };
  const h: BotHost = {
    driverFor: (id) => drivers.get(id),
    hasScenario: () => options.scenarios,
    scenario: (id) => {
      start(id);
      return true;
    },
    onEvents: (fn) => {
      sinks.add(fn);
      return () => sinks.delete(fn);
    },
    onReward: () => () => {},
    onError: () => () => {},
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
  return { h, start };
}

const plan = (over: Partial<BotPlan> = {}): BotPlan => ({
  levels: ["l1", "l2"],
  mistakes: 0,
  reactionMs: 100,
  seed: 3,
  attempts: 3,
  deadEndMs: 5000,
  attemptMs: 60_000,
  waitMs: 1000,
  ...over,
});

describe("bot runs", () => {
  it("follows the best hint unless making a mistake", () => {
    const acts = [{ id: "a", best: 0 }, { id: "b", best: 2 }, { id: "c" }];
    expect(pickAction(acts, 0, () => 0.5)?.id).toBe("b");
    expect(pickAction([{ id: "x" }], 0, () => 0.1)?.id).toBe("x");
    expect(pickAction([], 0, () => 0.1)).toBeUndefined();
  });

  it("measures passes per level through scenarios, and the time to steps", async () => {
    const { h } = host({ scenarios: true, pass: (a) => (a.length >= 3 ? true : null) });
    const r = await runBot(h, plan());
    expect(r.levels.l1).toMatchObject({ attempts: 3, passes: 3, driver: true, scenario: true });
    expect(r.levels.l2?.passes).toBe(3);
    expect(r.steps.move).toBeDefined();
  });

  it("stops an attempt that never ends and says when a level isn't reached", async () => {
    const { h } = host({ scenarios: true, pass: () => null });
    const long = await runBot(h, plan({ levels: ["l1"], attempts: 1 }));
    expect(long.levels.l1).toMatchObject({ attempts: 1, timeouts: 1, passes: 0 });
    const noScenario = host({ scenarios: false, pass: () => null });
    const r = await runBot(noScenario.h, plan({ levels: ["l9"] }));
    expect(r.levels.l9).toMatchObject({ reached: false, attempts: 0 });
  });

  it("counts a state that stops changing as a dead end", async () => {
    let t = 0;
    const d: Driver = {
      actions: () => [{ id: "wait" }],
      act: () => {},
      state: () => ({ x: 1 }),
    };
    const h: BotHost = {
      driverFor: () => d,
      hasScenario: () => true,
      scenario: () => true,
      onEvents: () => () => {},
      onReward: () => () => {},
      onError: () => () => {},
      now: () => t,
      sleep: async (ms) => {
        t += ms;
      },
    };
    const r = await runBot(h, plan({ levels: ["l1"], attempts: 2 }));
    expect(r.levels.l1).toMatchObject({ attempts: 2, deadEnds: 2, passes: 0 });
  });
});

describe("split tests and strips", () => {
  it("puts a player in the same variant every time", () => {
    const tests = runningTests({
      tests: [
        { id: "jump", config: "player", variants: ["base", "floaty"] },
        { id: "old", config: "player", variants: ["a", "b"], status: "stopped" },
      ],
    });
    expect(tests.map((t) => t.id)).toEqual(["jump"]);
    const a = assignVariants("p1", tests);
    expect(assignVariants("p1", tests)).toEqual(a);
    expect(["base", "floaty"]).toContain(a.jump);
    expect(stableHash("x")).toBe(stableHash("x"));
  });

  it("keeps a strip only when the player didn't move on", () => {
    let t = 0;
    const rec = new StripRecorder(
      () => t,
      () => "data:image/jpeg;base64,x",
    );
    for (let i = 0; i < 100; i++) {
      t += 500;
      rec.frame({});
    }
    rec.mark({ type: "level", id: "l2", outcome: "start" });
    rec.input({ kind: "down", x: 0.5, y: 0.5 });
    const strip = rec.take("s", 1000);
    expect(strip?.at).toBe("level:l2");
    // Only the last 30 s are kept.
    expect(strip?.frames.length).toBeLessThanOrEqual(61);
    rec.mark({ type: "level", id: "l2", outcome: "done" });
    expect(rec.take("s", 1000)).toBeUndefined();
  });
});
