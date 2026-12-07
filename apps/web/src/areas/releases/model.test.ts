import { describe, expect, it } from "vitest";
import type { Feature } from "@/generated/Feature";
import type { Release } from "@/generated/Release";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import {
  buildOrder,
  byFeature,
  flowLayout,
  keySelection,
  needsYou,
  nextStep,
  openSession,
  parseSelection,
  selectionKey,
  selectionParams,
  shipVersion,
  waitingFor,
  whatsNew,
} from "./model";

const task = (id: string, patch: Partial<Task> = {}): Task =>
  ({
    id,
    title: id,
    kind: "feature",
    release: "v0-3",
    feature: null,
    after: [],
    status: "todo",
    sessions: [],
    needsYou: false,
    blocked: [],
    ...patch,
  }) as unknown as Task;

const feature = (id: string, patch: Partial<Feature> = {}): Feature => ({
  id,
  title: id,
  why: "",
  docs: [],
  board: [],
  status: "todo",
  tasks: 0,
  done: 0,
  comments: [],
  ...patch,
});

const session = (id: string, patch: Partial<SessionRecord> = {}): SessionRecord =>
  ({
    id,
    section: "release",
    job: "build",
    status: "running",
    started: 1,
    task: null,
    item: null,
    ...patch,
  }) as unknown as SessionRecord;

describe("releases", () => {
  it("reads and writes the selected node", () => {
    expect(parseSelection({})).toBeNull();
    expect(parseSelection({ task: "a", node: "ship" })).toEqual({ kind: "task", id: "a" });
    expect(parseSelection({ node: "release" })).toEqual({ kind: "release" });
    expect(parseSelection({ node: "f:daily" })).toEqual({ kind: "feature", id: "daily" });
    expect(parseSelection({ node: "f:" })).toEqual({ kind: "feature", id: null });
    expect(selectionParams({ kind: "feature", id: "daily" })).toEqual({
      task: undefined,
      node: "f:daily",
    });
    expect(selectionParams({ kind: "task", id: "a" })).toEqual({ task: "a", node: undefined });
    for (const sel of [
      { kind: "release" },
      { kind: "ship" },
      { kind: "feature", id: "daily" },
      { kind: "feature", id: null },
      { kind: "task", id: "a" },
    ] as const)
      expect(keySelection(selectionKey(sel))).toEqual(sel);
  });

  it("offers the release's next step", () => {
    const r = (status: Release["status"], tasks: Task[] = []) =>
      ({ status, tasks }) as unknown as Release;
    expect(nextStep(r("planned"))).toBe("plan");
    expect(nextStep(r("planning", [task("a")]))).toBe("build");
    expect(nextStep(r("building"))).toBe("run");
    expect(nextStep(r("shipping"))).toBe("ship");
    expect(nextStep(r("shipped"))).toBeNull();
  });

  it("lays the release out as a flow", () => {
    const release = {
      features: [feature("daily"), feature("streak")],
      tasks: [
        task("a", { feature: "daily", status: "done" }),
        task("b", { feature: "daily", status: "building", after: ["a"] }),
        task("c", { feature: "streak", after: ["b"] }),
        task("loose"),
      ],
    } as unknown as Release;
    const { nodes, edges } = flowLayout(release, { canAdd: true });
    expect(nodes.map((n) => n.key)).toEqual([
      "release",
      "f:daily",
      "t:a",
      "t:b",
      "f:streak",
      "t:c",
      "f:",
      "t:loose",
      "add",
      "ship",
    ]);
    const edge = (key: string) => edges.find((e) => e.key === key)?.state;
    expect(edge("f:daily>t:a")).toBe("done");
    expect(edge("f:daily>t:b")).toBe("live");
    expect(edge("release>f:daily")).toBe("live");
    expect(edge("after:a>b")).toBe("done");
    expect(edge("after:b>c")).toBe("wait");
    expect(edge("t:b>ship")).toBe("idle");
    expect(edge("t:c>ship")).toBe("idle");
    // Features sit side by side in one row; tasks stack under theirs without overlapping.
    const at = (key: string) => nodes.find((n) => n.key === key);
    const [daily, streak] = [at("f:daily"), at("f:streak")];
    expect(daily?.y).toBe(streak?.y);
    expect(streak?.x).toBeGreaterThanOrEqual((daily?.x ?? 0) + (daily?.w ?? 0));
    const [a, b] = [at("t:a"), at("t:b")];
    expect(b?.y).toBeGreaterThanOrEqual((a?.y ?? 0) + (a?.h ?? 0));
    expect(at("ship")?.y).toBeGreaterThan(b?.y ?? 0);
  });

  it("joins an empty release straight to ship", () => {
    const empty = { features: [], tasks: [] } as unknown as Release;
    expect(flowLayout(empty, { canAdd: false }).edges.map((e) => e.key)).toEqual(["release>ship"]);
    expect(flowLayout(empty, { canAdd: true }).edges.map((e) => e.key)).toEqual(["release>add"]);
  });

  it("knows what a task waits for", () => {
    const all = [
      task("save", { status: "review" }),
      task("calendar", { status: "building" }),
      task("streaks", { after: ["save", "calendar", "gone"] }),
    ];
    expect(waitingFor(all[2] as Task, all)).toEqual(["calendar"]);
  });

  it("groups tasks under features, loose ones last", () => {
    const groups = byFeature({
      features: [feature("daily"), feature("push")],
      tasks: [task("a", { feature: "daily" }), task("b"), task("c", { feature: "nope" })],
    });
    expect(groups.map((g) => [g.feature?.id ?? null, g.tasks.map((t) => t.id)])).toEqual([
      ["daily", ["a"]],
      ["push", []],
      [null, ["b", "c"]],
    ]);
    // Read in build order: the feature whose task builds first leads, its tasks in build order.
    const ordered = byFeature({
      features: [feature("combat"), feature("growth")],
      tasks: [
        task("fight", { feature: "combat", after: ["save"] }),
        task("level", { feature: "growth", after: ["fight"] }),
        task("save", { feature: "growth" }),
      ],
    });
    expect(ordered.map((g) => [g.feature?.id, g.tasks.map((t) => t.id)])).toEqual([
      ["growth", ["save", "level"]],
      ["combat", ["fight"]],
    ]);
  });

  it("orders the build as the queue runs it", () => {
    const tasks = [
      task("art", { after: ["arts", "hotel"] }),
      task("engine", { after: ["save"] }),
      task("arts", { after: ["engine"] }),
      task("hotel", { after: ["save"] }),
      task("save", { status: "building" }),
      task("old", { status: "done" }),
      task("loop", { after: ["loop2"] }),
      task("loop2", { after: ["loop"] }),
    ];
    expect(buildOrder(tasks).map((t) => t.id)).toEqual([
      "old",
      "save",
      "engine",
      "arts",
      "hotel",
      "art",
      "loop",
      "loop2",
    ]);
  });

  it("finds open sessions", () => {
    const sessions = [
      session("1", { task: "a" }),
      session("2", { task: "b", status: "done" }),
      session("3", { task: "z" }),
      session("4", { job: "plan", item: "v0-3", status: "waiting", started: 5 }),
    ];
    expect(openSession(sessions, "release", "plan", "v0-3")?.id).toBe("4");
    expect(openSession(sessions, "release", "plan", "v0-4")).toBeUndefined();
    expect(needsYou(task("a", { sessions: ["4"], status: "building" }), sessions)).toBe(true);
    expect(needsYou(task("a", { sessions: ["1"], status: "building" }), sessions)).toBe(false);
    expect(
      needsYou(task("a", { sessions: ["4"], status: "building", step: "stopped" }), sessions),
    ).toBe(false);
    // Accepted: its session reopened idle when its terminal was viewed, but nothing was asked.
    expect(needsYou(task("a", { sessions: ["4"], status: "done" }), sessions)).toBe(false);
    expect(needsYou(task("a", { sessions: ["4"], status: "review" }), sessions)).toBe(false);
  });

  it("drafts what's new and the ship version", () => {
    const release = {
      features: [feature("a", { title: "Daily calendar", status: "done" }), feature("b")],
      tasks: [],
    } as unknown as Release;
    expect(whatsNew(release)).toBe("• Daily calendar");
    const noFeatures = {
      features: [],
      tasks: [task("x", { title: "Fix shop", status: "done" }), task("y")],
    } as unknown as Release;
    expect(whatsNew(noFeatures)).toBe("• Fix shop");
    expect(shipVersion("0.3")).toBe("0.3.0");
    expect(shipVersion("1.2.1")).toBe("1.2.1");
  });
});
