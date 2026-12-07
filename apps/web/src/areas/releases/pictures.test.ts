import { describe, expect, it } from "vitest";
import type { ArtRequest } from "@/generated/ArtRequest";
import type { ChecklistItem } from "@/generated/ChecklistItem";
import { agentOnTask, taskPictures } from "./pictures";

const item = (text: string, doneWhen: string): ChecklistItem => ({ text, done: false, doneWhen });
const art = (id: string, images: string[]): ArtRequest => ({
  id,
  path: `.mosim/art/${id}/request.md`,
  title: id,
  prompt: "",
  size: [720, 1280],
  slot: { for: null, node: null, under: null, meaning: null },
  version: 1,
  status: "done",
  folder: "",
  target: null,
  created: null,
  references: [],
  versions: [{ version: 1, images: images.map((i) => `.mosim/art/${id}/results/v1/${i}`) }],
  modified: 0,
});

describe("taskPictures", () => {
  const checklist = [
    item("[art] Story screens", "`art:mockups/v0-2` has `dialogue.png`, `unlocked.png`"),
    item("[art] First HUD", "`art:mockups/v0-2` has `hud.png`"),
  ];

  it("matches each picture to the item naming its file", () => {
    const out = taskPictures(checklist, [art("mockups/v0-2", ["hud.png", "dialogue.png"])]);
    expect(out.map((p) => [p.name, p.n, p.complete])).toEqual([
      ["hud.png", 2, true],
      ["dialogue.png", 1, false],
    ]);
  });

  it("shows nothing before anything is drawn", () => {
    expect(taskPictures(checklist, [])).toEqual([]);
  });

  it("keeps each file's newest picture when a redraw has only some", () => {
    const req = art("mockups/v0-2", ["hud.png"]);
    req.versions = [
      { version: 2, images: [".mosim/art/mockups/v0-2/results/v2/hud.png"] },
      {
        version: 1,
        images: [
          ".mosim/art/mockups/v0-2/results/v1/hud.png",
          ".mosim/art/mockups/v0-2/results/v1/dialogue.png",
        ],
      },
    ];
    expect(taskPictures(checklist, [req]).map((p) => p.image)).toEqual([
      ".mosim/art/mockups/v0-2/results/v2/hud.png",
      ".mosim/art/mockups/v0-2/results/v1/dialogue.png",
    ]);
  });
});

describe("agentOnTask", () => {
  const checklist = [item("[art] HUD", "`art:mockups/v0-2` has `hud.png`")];
  const s = (o: Partial<Parameters<typeof agentOnTask>[2][number]>) => ({
    id: "x",
    task: null,
    forTask: null,
    spawnedBy: null,
    item: null,
    status: "running" as const,
    ...o,
  });

  it("counts the art agent started by the task's waiting session", () => {
    const build = s({ id: "b", task: "pre", status: "waiting" });
    expect(agentOnTask("pre", checklist, [build, s({ id: "c", spawnedBy: "b" })])).toBe(true);
    expect(agentOnTask("pre", checklist, [build])).toBe(false);
  });

  it("ignores the task's own running session", () => {
    expect(agentOnTask("pre", checklist, [s({ id: "b", task: "pre" })])).toBe(false);
  });

  it("counts a drawing of an art request the checklist names", () => {
    expect(agentOnTask("pre", checklist, [s({ item: "mockups/v0-2" })])).toBe(true);
    expect(agentOnTask("pre", checklist, [s({ item: "mockups/v0-2", status: "done" })])).toBe(
      false,
    );
  });
});
