import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { bundleRetention, RETENTION_BUNDLE } from "../../scripts/build-lint";
import { analyze, compare, fingerprint, summaryLines } from "./analyze";
import { measure } from "./funnel";
import { counts, simulate } from "./model";
import { share } from "./stats";
import type { PlayerTrace, RetentionInput } from "./types";

const files = (difficulty2 = 0.6): RetentionInput["files"] => ({
  steps: [
    { id: "move", says: "Moves the hero", level: "forest-1" },
    { id: "first-kill", says: "Beats the first enemy", level: "forest-2" },
  ],
  levels: [
    { id: "forest-1", name: "Forest 1", difficulty: 0.2, minutes: 2 },
    { id: "forest-2", name: "Forest 2", difficulty: difficulty2, minutes: 3 },
    { id: "forest-3", name: "Forest 3", difficulty: 0.5, minutes: 3 },
    { id: "forest-4", name: "Forest 4", difficulty: 0.5, minutes: 3 },
  ],
  sets: [{ id: "launch", mix: { impatient: 0.5, grinder: 0.5 } }],
  players: [
    { id: "impatient", name: "Impatient", skill: 0.3, patience: 2, sessionMinutes: 6 },
    { id: "grinder", name: "Grinder", skill: 0.6, patience: 6, sessionMinutes: 30 },
  ],
});

function trace(player: string, steps: string[], levels: Record<string, [number, number]>) {
  const t: PlayerTrace = {
    player,
    first: 0,
    last: 0,
    days: [0],
    sessions: 1,
    play_ms: 0,
    steps,
    level_order: Object.keys(levels),
    levels: {},
    errors: 0,
    long_frames: 0,
  };
  for (const [id, [fails, dones]] of Object.entries(levels))
    t.levels[id] = {
      starts: fails + dones,
      fails,
      dones,
      attempt_ms: 120_000 * (fails + dones),
      timed: fails + dones,
    };
  return t;
}

describe("retention core", () => {
  it("measures the funnel from traces, with ranges", () => {
    const traces = [
      trace("a", ["move", "first-kill"], { "forest-1": [0, 1], "forest-2": [1, 1] }),
      trace("b", ["move"], { "forest-1": [2, 1] }),
      trace("c", [], {}),
    ];
    const m = measure({ files: files(), traces }, 0);
    expect(m.players).toBe(3);
    expect(m.steps.map((s) => [s.id, s.reached, s.lost])).toEqual([
      ["move", 2, 1],
      ["first-kill", 1, 1],
    ]);
    const f1 = m.rates.find((r) => r.id === "forest-1");
    expect(f1?.attempts).toBe(4);
    expect(f1?.pass.value).toBeCloseTo(0.5);
    expect(f1?.minutes).toBeCloseTo(2);
    // Three players can't tell anything.
    expect(f1?.pass.wide).toBe(true);
    expect(m.days).toEqual([]);
  });

  it("gives Wilson ranges and calls wide ones out", () => {
    const s = share(40, 100);
    expect(s.lo).toBeCloseTo(0.309, 2);
    expect(s.hi).toBeCloseTo(0.498, 2);
    expect(s.wide).toBe(false);
    expect(share(1, 3).wide).toBe(true);
    expect(counts([{ share: 0.4 }, { share: 0.5 }, { share: 0.1 }], 7)).toEqual([3, 3, 1]);
  });

  it("simulates the same way twice and labels guesses as a what-if without leaks", () => {
    const input = { files: files(), traces: [] };
    const a = analyze(input, { now: 0, runs: 40 });
    const b = analyze(input, { now: 0, runs: 40 });
    expect(a.sim?.all.reach).toEqual(b.sim?.all.reach);
    expect(a.label.kind).toBe("what-if");
    expect(a.leaks).toEqual([]);
    expect(a.sim?.types.map((t) => t.id)).toEqual(["impatient", "grinder"]);
    // Grinders get further than Impatient players.
    const [imp, grind] = a.sim?.types ?? [];
    expect((grind?.furthest ?? 0) >= (imp?.furthest ?? 0)).toBe(true);
    expect(a.sim?.all.days[0]?.mid).toBe(1);
  });

  it("an easier level lets types get further, and a rerun is unchanged", () => {
    const hard = analyze({ files: files(0.9), traces: [] }, { now: 0, runs: 60 });
    const easy = analyze({ files: files(0.1), traces: [] }, { now: 0, runs: 60 });
    const lines = compare(fingerprint(hard), fingerprint(easy));
    expect(lines.some((l) => /reach .* instead of Forest 2/.test(l))).toBe(true);
    // A smaller change still shows, as the level whose reach moved most.
    const eased = analyze({ files: files(0.4), traces: [] }, { now: 0, runs: 60 });
    const small = compare(
      fingerprint(analyze({ files: files(0.6), traces: [] }, { now: 0, runs: 60 })),
      fingerprint(eased),
    );
    expect(small.length).toBeGreaterThan(0);
    expect(small).not.toEqual(["Every player type gets as far as before"]);
    // Same furthest level, different reach: said as the level that moved most.
    const reachOnly = compare(
      {
        key: "a",
        label: "what-if",
        furthest: { t: { index: 1, place: "B", name: "Casual" } },
        reach: { t: [100, 60, 20] },
        places: ["A", "B", "C"],
      },
      {
        key: "b",
        label: "what-if",
        furthest: { t: { index: 1, place: "B", name: "Casual" } },
        reach: { t: [100, 62, 31] },
        places: ["A", "B", "C"],
      },
    );
    expect(reachOnly).toEqual(["31% of Casual players reach C (was 20%)"]);
    expect(summaryLines(easy, fingerprint(easy))).toEqual(["unchanged since last run"]);
    const out = summaryLines(easy, fingerprint(hard));
    expect(out.length).toBeLessThanOrEqual(5);
    expect(out.at(-1)).toMatch(/^Label: what-if with your numbers/);
  });

  it("measured pass rates replace guesses and then leaks show", () => {
    const traces: PlayerTrace[] = [];
    for (let i = 0; i < 120; i++)
      traces.push(
        trace(`p${i}`, ["move"], {
          "forest-1": [1, 1],
          "forest-2": [i % 4 === 0 ? 2 : 3, 1],
          "forest-3": [1, 1],
          "forest-4": [1, 1],
        }),
      );
    for (let i = 0; i < 60; i++) traces.push(trace(`q${i}`, [], {}));
    const a = analyze({ files: files(), traces }, { now: 0, runs: 40 });
    expect(a.label).toEqual({ kind: "real", players: 180 });
    expect(a.leaks[0]?.source).toBe("real");
    // Ranked by players lost: nobody beat the first enemy, then 60 never moved.
    expect(a.leaks.slice(0, 2).map((l) => [l.id, l.lost])).toEqual([
      ["first-kill", 120],
      ["move", 60],
    ]);
    expect(a.leaks.some((l) => l.source === "simulated")).toBe(true);
  });

  it("says what is missing instead of simulating", () => {
    const a = analyze({ files: { ...files(), players: [] }, traces: [] }, { now: 0, runs: 5 });
    expect(a.sim).toBeNull();
    expect(a.simMissing).toBe("No player types yet");
    const s = simulate({
      levels: [],
      steps: [],
      mix: [],
      runs: 1,
      cohort: 1,
      days: 1,
      seed: 1,
    });
    expect(s.types).toEqual([]);
  });

  it("the bundled tool is current", async () => {
    // Stale? Run `npm run build:lint -w @mosim/runtime`.
    expect(readFileSync(RETENTION_BUNDLE, "utf8")).toBe(await bundleRetention());
  }, 60_000);
});
