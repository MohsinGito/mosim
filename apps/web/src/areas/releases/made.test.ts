import { describe, expect, it } from "vitest";
import type { Board } from "@/generated/Board";
import type { ItemSummary } from "@/generated/ItemSummary";
import type { Scenario } from "@/generated/Scenario";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import { taskMade } from "./made";

const task = (touches: string[]) => ({ id: "fights", touches }) as unknown as Task;
const item = (ref: string, extra: Partial<ItemSummary> = {}) =>
  ({ ref, title: null, states: [], ...extra }) as unknown as ItemSummary;
const scenario = (id: string, path: string, group?: string) =>
  ({ id, path, group }) as unknown as Scenario;
const session = (taskId: string, touched: string[]) =>
  ({ task: taskId, touched }) as unknown as SessionRecord;

describe("taskMade", () => {
  it("shows a screen's plan picture and drawn states in its own order", () => {
    const board = {
      dir: ".mosim/releases/v0-3/plan",
      items: [{ id: "a", type: "mockup", src: "items/a.html", shows: "ui:fight@boss" }],
    } as unknown as Board;
    const made = taskMade(task(["ui:fight"]), {
      content: [item("ui:fight", { states: ["default", "boss"], see: "fight.round" })],
      scenarios: [],
      sessions: [],
      board,
      thumbs: {
        dir: "thumbs",
        shots: {
          "fight@boss.se": 1,
          "fight@default.se": 1,
          "fight@default.pro": 1,
          "shop@x.se": 1,
        },
      },
    });
    expect(made.screens).toEqual([
      {
        ref: "ui:fight",
        title: "fight",
        plan: {
          key: "board:a",
          title: "ui:fight",
          from: "board",
          path: ".mosim/releases/v0-3/plan/items/a.html",
          item: board.items[0],
        },
        states: [
          { state: "default", path: "thumbs/fight@default.pro.png" },
          { state: "boss", path: "thumbs/fight@boss.se.png" },
        ],
        see: "fight.round",
      },
    ]);
  });

  it("groups the Scenarios the task wrote or names by kind, with the sounds it made", () => {
    const made = taskMade(task(["moment:fight.hit", "ui:shop", "scenario:cart.full"]), {
      content: [item("moment:fight.hit"), item("ui:shop")],
      scenarios: [
        scenario("fight.round", "s/fight.scenario.ts", "gameplay"),
        scenario("cart.full", "s/cart.scenario.ts"),
        scenario("other", "s/other.scenario.ts"),
      ],
      sessions: [
        session("fights", ["s/fight.scenario.ts", "assets/hit.mp3", ".mosim/art/a/x.png"]),
        session("x", ["s/other.scenario.ts"]),
      ],
      board: undefined,
      thumbs: undefined,
    });
    expect(made.screens).toEqual([]);
    expect(made.scenarios.map((g) => [g.kind, g.items.map((s) => s.id)])).toEqual([
      ["screens", ["cart.full"]],
      ["gameplay", ["fight.round"]],
    ]);
    expect(made.sounds).toEqual(["assets/hit.mp3"]);
    expect(made.images).toEqual([]);
  });
});
