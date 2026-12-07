import { describe, expect, it } from "vitest";
import type { Board } from "@/generated/Board";
import type { Task } from "@/generated/Task";
import { subPlan, taskVisuals } from "./visuals";

const board = {
  dir: ".mosim/releases/v0-2/plan",
  items: [
    { id: "dialogue", type: "mockup", src: "mockups/dialogue.html", shows: "ui:dialogue" },
    { id: "idea", type: "note", text: "later" },
  ],
} as unknown as Board;
const thumbs = { dir: "thumbs", shots: { "dialogue@default.iphone-15": 1 } };
const task = (patch: Partial<Task>): Task =>
  ({ from: [], touches: [], checklist: [], status: "todo", ...patch }) as unknown as Task;
const items = [
  { text: "Dialogue screen", doneWhen: "`ui:dialogue` renders `default`", done: false },
  { text: "Lint clean", doneWhen: "`mosim check --gate` passes", done: false },
];

describe("task pictures", () => {
  it("points at the board picture, the built screen once built, and nothing when there's nothing to see", () => {
    const planned = taskVisuals(task({ checklist: items as Task["checklist"] }), board, thumbs);
    expect(planned.items.map((v) => v?.key ?? null)).toEqual(["board:dialogue", null]);
    expect(planned.top.map((v) => v.key)).toEqual(["board:dialogue"]);

    const built = taskVisuals(task({ status: "review", from: ["dialogue"] }), board, thumbs);
    expect(built.top.map((v) => v.key)).toEqual(["game:dialogue@default.iphone-15"]);

    expect(taskVisuals(task({ from: ["idea"] }), board, thumbs).top).toEqual([]);
  });
});

describe("sub-plan", () => {
  it("takes a group with what's inside it, the arrows between and the questions about them", () => {
    const plan = {
      dir: "p",
      items: [
        { id: "grp", type: "group", at: [0, 0], size: [800, 500] },
        { id: "a", type: "image", at: [40, 60], size: [200, 360] },
        { id: "b", type: "image", at: [300, 60], size: [200, 360] },
        { id: "far", type: "image", at: [2000, 60], size: [200, 360] },
        { id: "ab", type: "arrow", from: "a", to: "b" },
        { id: "bfar", type: "arrow", from: "b", to: "far" },
        { id: "q", type: "question", about: "far", at: [2000, 500] },
        { id: "qa", type: "question", about: "a", at: [900, 0] },
      ],
    } as unknown as Board;
    expect(subPlan(plan, ["grp"]).map((i) => i.id)).toEqual(["grp", "a", "b", "ab", "qa"]);
    expect(subPlan(plan, ["far", "b"]).map((i) => i.id)).toEqual(["b", "far", "bfar", "q"]);
    expect(subPlan(plan, ["gone"])).toEqual([]);
  });
});
