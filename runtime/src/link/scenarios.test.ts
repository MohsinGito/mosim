import { describe, expect, it } from "vitest";
import { Probes } from "../core/config";
import type { ScenarioKit } from "./kit";
import { registerScenarios, type ScenarioModule } from "./scenarios";

describe("registerScenarios", () => {
  it("starts with what the user set over the defaults, and fires its events", async () => {
    const got: unknown[] = [];
    const m: ScenarioModule = {
      inputs: { hp: { type: "number", default: 100 }, hard: { type: "toggle", default: false } },
      run: (_game, _kit, inputs) => got.push(inputs),
      events: {
        "loot-drop": {
          inputs: { count: { type: "number", default: 1 } },
          run: (_game, inputs) => `dropped ${inputs.count}`,
        },
      },
    };
    const probes = new Probes(true);
    const run = registerScenarios(
      probes,
      { "/.mosim/scenarios/boss.scenario.ts": async () => m },
      {},
      () => ({}) as ScenarioKit,
    );
    await run("boss", { hp: 30 });
    await run("boss");
    expect(got).toEqual([
      { hp: 30, hard: false },
      { hp: 100, hard: false },
    ]);
    expect(await probes.runAction("boss:loot-drop", {})).toEqual({
      ok: true,
      message: "dropped 1",
    });
    expect(await probes.runAction("boss:loot-drop", { count: 3 })).toEqual({
      ok: true,
      message: "dropped 3",
    });
  });
});
