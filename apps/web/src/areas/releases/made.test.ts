import { describe, expect, it } from "vitest";
import type { Scenario } from "@/generated/Scenario";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import { taskMade } from "./made";

const task = (touches: string[]) => ({ id: "fights", touches }) as unknown as Task;
const scenario = (id: string, path: string) => ({ id, path }) as unknown as Scenario;
const session = (taskId: string, touched: string[]) =>
  ({ task: taskId, touched }) as unknown as SessionRecord;

describe("taskMade", () => {
  it("lists the Scenarios the task wrote or names, and the sounds it made", () => {
    const made = taskMade(task(["ui:shop", "scenario:cart.full"]), {
      scenarios: [
        scenario("fight.round", "s/fight.scenario.ts"),
        scenario("cart.full", "s/cart.scenario.ts"),
        scenario("other", "s/other.scenario.ts"),
      ],
      sessions: [
        session("fights", ["s/fight.scenario.ts", "assets/hit.mp3", "assets/bg.png"]),
        session("x", ["s/other.scenario.ts", "assets/other.mp3"]),
      ],
    });
    expect(made.scenarios.map((s) => s.id)).toEqual(["fight.round", "cart.full"]);
    expect(made.sounds).toEqual(["assets/hit.mp3"]);
  });
});
