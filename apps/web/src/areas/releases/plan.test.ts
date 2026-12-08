import { describe, expect, it } from "vitest";
import type { Board } from "@/generated/Board";
import type { BoardItem } from "@/generated/BoardItem";
import {
  BRIDGE,
  boardLayout,
  bridgeState,
  hasDoc,
  itemSize,
  MOCKUP_CSP,
  marksSvg,
  mockupDoc,
  resized,
} from "./plan";

const board = (items: BoardItem[], extra: Partial<Board> = {}): Board => ({
  dir: ".mosim/releases/v0-5/plan",
  items,
  changed: [],
  removed: [],
  planned: false,
  issues: [],
  ...extra,
});
const note = (id: string, at?: [number, number]): BoardItem => ({
  id,
  type: "note",
  text: id,
  ...(at ? { at } : {}),
});

describe("boardLayout", () => {
  it("sits above the flow and grows upward", () => {
    const empty = boardLayout(board([]), 1000);
    expect(empty.y + empty.h).toBe(-BRIDGE);
    const placed = boardLayout(board([note("a", [0, -2000])]), 1000);
    expect(placed.y).toBeLessThan(empty.y);
  });

  it("puts new items above the highest placed one", () => {
    const l = boardLayout(board([note("old", [100, -400]), note("new")]), 1000);
    const old = l.items.find((p) => p.item.id === "old");
    const fresh = l.items.find((p) => p.item.id === "new");
    expect(old?.y).toBe(-400);
    expect((fresh?.y ?? 0) + (fresh?.h ?? 0)).toBeLessThan(-400);
  });

  it("doesn't draw arrows as boxes", () => {
    const l = boardLayout(
      board([note("a"), note("b"), { id: "ab", type: "arrow", from: "a", to: "b" }]),
      800,
    );
    expect(l.items.map((p) => p.item.id)).toEqual(["a", "b"]);
  });
});

describe("bridgeState", () => {
  const base = { hasTasks: false, canPlan: true, agentOpen: false };
  it("offers to make tasks before there are any", () => {
    expect(bridgeState({ ...base, board: board([note("a")]) })).toEqual({ kind: "make" });
  });
  it("says the plan changed once tasks exist", () => {
    const b = board([note("a")], { planned: true, changed: ["a"], removed: ["x"] });
    expect(bridgeState({ ...base, hasTasks: true, canPlan: false, board: b })).toEqual({
      kind: "stale",
      count: 2,
    });
  });
  it("says the agent is on it while it works", () => {
    expect(bridgeState({ ...base, agentOpen: true, board: board([note("a")]) }).kind).toBe("agent");
  });
  it("stays quiet when tasks match the board", () => {
    const b = board([note("a")], { planned: true });
    expect(bridgeState({ ...base, hasTasks: true, canPlan: false, board: b }).kind).toBe("quiet");
  });
});

describe("mockupDoc", () => {
  it("puts the CSP before anything in the file", () => {
    const doc = mockupDoc("<!DOCTYPE html><script>alert(1)</script>");
    expect(doc.startsWith("<!DOCTYPE html><meta")).toBe(true);
    expect(doc.indexOf(MOCKUP_CSP)).toBeLessThan(doc.indexOf("<script>"));
  });
});

describe("marksSvg", () => {
  it("paints boxes and arrows in their ink, with room for the arrow's head", () => {
    const { svg, box } = marksSvg([
      { kind: "box", from: [0, 0], to: [100, 50], ink: "warn", width: 2 },
      { kind: "arrow", from: [0, 100], to: [100, 100], ink: "fg", width: 2 },
    ]);
    expect(svg).toContain('stroke="var(--warn)"');
    expect(svg).toContain('stroke="currentColor"');
    expect(box[0]).toBeLessThan(0);
    expect(box[1] + box[3]).toBeGreaterThan(100);
  });
});

describe("hasDoc", () => {
  it("is true once a goal, a feature or notes are written", () => {
    expect(hasDoc({ goal: " ", features: [], notes: "" })).toBe(false);
    expect(hasDoc({ goal: "Bosses", features: [], notes: "" })).toBe(true);
    expect(hasDoc({ goal: "", features: [{}], notes: "" })).toBe(true);
  });
});

describe("resizing an item", () => {
  it("keeps a picture's shape and lets a note take any size", () => {
    const pic: BoardItem = { id: "p", type: "image", size: [200, 100] };
    expect(resized(pic, [200, 100], [100, 0]).size).toEqual([300, 150]);
    const note: BoardItem = { id: "n", type: "note", text: "hi" };
    expect(resized(note, [180, 120], [20, -200]).size).toEqual([200, 32]);
  });

  it("scales a mockup without changing its screen size", () => {
    const m: BoardItem = { id: "m", type: "mockup", size: [390, 844] };
    const out = resized(m, [220, 504], [220, 0]);
    expect(out.scale).toBe(2);
    expect(out.size).toEqual([390, 844]);
  });
});

describe("storyboards and compares", () => {
  const panels = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `p${i}` }));
  it("are sized as the engine sizes them (board::views)", () => {
    // A portrait phone: pictures 139×300, panels at their narrowest (the engine's test).
    expect(itemSize({ id: "s", type: "storyboard", panels: panels(3) })).toEqual([656, 556]);
    // A wide screen: pictures as wide as their box.
    expect(itemSize({ id: "s", type: "storyboard", panels: panels(2), size: [1280, 720] })[0]).toBe(
      2 * 16 + 2 * 260 + 12,
    );
    // A compare without pictures has no room for them.
    expect(
      itemSize({ id: "c", type: "compare", options: [{ title: "A" }, { title: "B" }] }),
    ).toEqual([2 * 16 + 2 * 240 + 12, 44 + 150 + 16]);
    // With scores: the map and table under the options, at least wide enough for both.
    expect(
      itemSize({
        id: "c",
        type: "compare",
        options: [{ title: "A" }, { title: "B" }],
        measures: [{ name: "Cost" }],
      }),
    ).toEqual([2 * 16 + 600, 44 + 150 + 12 + 320 + 16]);
  });
});
