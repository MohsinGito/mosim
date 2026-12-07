import { describe, expect, it } from "vitest";
import type { BoardItem } from "@/generated/BoardItem";
import * as H from "@/lib/history";
import { smoothPath } from "../plan";
import {
  facing,
  fitItem,
  type Handle,
  resizeBox,
  routeArrows,
  scaleBoxes,
  shownBoxes,
  wheelPixels,
  wheelZoom,
} from "./geometry";
import { applyPatch, diffItems, outsideChanges, pinLoose, withPinned } from "./sync";

const note = (id: string, extra: Partial<BoardItem> = {}): BoardItem => ({
  id,
  type: "note",
  text: id,
  ...extra,
});

describe("resizeBox", () => {
  const b = { x: 0, y: 0, w: 100, h: 50 };
  it("keeps the opposite side put for every handle", () => {
    const cases: [Handle, [number, number], { x: number; y: number; w: number; h: number }][] = [
      ["e", [20, 0], { x: 0, y: 0, w: 120, h: 50 }],
      ["w", [20, 0], { x: 20, y: 0, w: 80, h: 50 }],
      ["s", [0, 10], { x: 0, y: 0, w: 100, h: 60 }],
      ["n", [0, 10], { x: 0, y: 10, w: 100, h: 40 }],
      ["se", [10, 10], { x: 0, y: 0, w: 110, h: 60 }],
      ["nw", [10, 10], { x: 10, y: 10, w: 90, h: 40 }],
      ["ne", [10, -10], { x: 0, y: -10, w: 110, h: 60 }],
      ["sw", [-10, 10], { x: -10, y: 0, w: 110, h: 60 }],
    ];
    for (const [h, d, want] of cases) expect(resizeBox(b, h, d, false)).toEqual(want);
  });
  it("keeps the shape when asked, and never goes inside out", () => {
    const r = resizeBox(b, "se", [100, 0], true);
    expect(r.w / r.h).toBeCloseTo(2);
    expect(r.w).toBe(200);
    const side = resizeBox(b, "s", [0, 50], true);
    expect(side).toEqual({ x: -50, y: 0, w: 200, h: 100 });
    const tiny = resizeBox(b, "se", [-500, -500], false);
    expect(tiny.w).toBeGreaterThan(0);
    expect(tiny.h).toBeGreaterThan(0);
  });
  it("fits an item to its new box (a mockup by its scale)", () => {
    expect(fitItem(note("a"), { x: 1.4, y: 2.6, w: 200.2, h: 99.7 })).toMatchObject({
      at: [1, 3],
      size: [200, 100],
    });
    const m = fitItem({ id: "m", type: "mockup" }, { x: 0, y: 0, w: 440, h: 900 });
    expect(m.scale).toBe(2);
    expect(m.size).toBeUndefined();
  });
  it("scales several items around the box they share", () => {
    const items = [
      { item: note("a"), x: 0, y: 0, w: 50, h: 50 },
      { item: note("b"), x: 50, y: 50, w: 50, h: 50 },
    ];
    const out = scaleBoxes(items, { x: 0, y: 0, w: 100, h: 100 }, { x: 0, y: 0, w: 200, h: 200 });
    expect(out.get("b")).toEqual({ x: 100, y: 100, w: 100, h: 100 });
  });
});

describe("arrows", () => {
  it("leave from the sides that face each other", () => {
    expect(facing({ x: 0, y: 0, w: 10, h: 10 }, { x: 100, y: 0, w: 10, h: 10 })).toEqual([
      "right",
      "left",
    ]);
    expect(facing({ x: 0, y: 0, w: 10, h: 10 }, { x: 0, y: 100, w: 10, h: 10 })).toEqual([
      "bottom",
      "top",
    ]);
  });
  it("spread along a side they share instead of overlapping", () => {
    const boxes: Record<string, { x: number; y: number; w: number; h: number }> = {
      a: { x: 0, y: 0, w: 100, h: 100 },
      b: { x: 300, y: -100, w: 100, h: 100 },
      c: { x: 300, y: 200, w: 100, h: 100 },
    };
    const arrows: BoardItem[] = [
      { id: "ab", type: "arrow", from: "a", to: "b" },
      { id: "ac", type: "arrow", from: "a", to: "c" },
    ];
    const routes = routeArrows(arrows, (id) => boxes[id]);
    const start = (id: string) => routes.get(id)?.samples[0];
    expect(start("ab")?.[0]).toBe(100);
    expect(start("ac")?.[0]).toBe(100);
    // The one going up leaves higher than the one going down.
    expect(start("ab")?.[1]).toBeLessThan(start("ac")?.[1] ?? 0);
  });
});

describe("drawing and wheel", () => {
  it("draws a smooth line through the pen's points", () => {
    const d = smoothPath([
      [0, 0],
      [10, 0],
      [10, 10],
      [20, 10],
    ]);
    expect(d.startsWith("M0 0 Q")).toBe(true);
    expect(d.endsWith("L20 10")).toBe(true);
  });
  it("reads lines and pages as pixels, and caps a wheel notch's zoom", () => {
    expect(wheelPixels({ deltaX: 0, deltaY: 3, deltaMode: 1 }, 800)).toEqual([0, 48]);
    expect(wheelPixels({ deltaX: 0, deltaY: 1, deltaMode: 2 }, 800)).toEqual([0, 800]);
    expect(wheelZoom(1000)).toBeCloseTo(wheelZoom(40));
    expect(wheelZoom(-2)).toBeGreaterThan(1);
  });
});

describe("board sync", () => {
  it("sends writes, moves for a new place only, and deletes", () => {
    const a = note("a", { at: [0, 0] });
    const b = note("b");
    const ops = diffItems(
      [a, b, note("c")],
      [{ ...a, at: [5, 5] }, { ...b, text: "changed" }, note("d")],
    );
    expect(ops).toEqual([
      { kind: "move", id: "a", at: [5, 5] },
      { kind: "write", item: { ...b, text: "changed" } },
      { kind: "write", item: note("d") },
      { kind: "delete", id: "c" },
    ]);
  });

  it("takes what someone else changed into every state, so undo only undoes the user", () => {
    const start = [note("a", { at: [0, 0] })];
    let h = H.initial(start);
    // The user moves the note.
    h = H.record(h, [note("a", { at: [50, 50] })]);
    // The agent changes its words and adds a note; the files have the user's move too.
    const last = new Map(start.map((i) => [i.id, i]));
    const files = [note("a", { at: [50, 50], text: "agent words" }), note("z")];
    const patch = outsideChanges(files, h.present, last, () => false);
    h = H.rebase(h, (s) => applyPatch(s, patch));
    expect(h.present).toEqual(files);
    // Undo takes back only the move: the agent's words and note stay.
    expect(H.undo(h).present).toEqual([note("a", { at: [0, 0], text: "agent words" }), note("z")]);
  });

  it("never puts an item the user added back into the states before they added it", () => {
    let h = H.initial<BoardItem[]>([]);
    h = H.record(h, [note("mine")]);
    // Its first read back says a little more than the user wrote.
    const files = [note("mine", { by: "user" })];
    const patch = outsideChanges(files, h.present, new Map(), () => false);
    h = H.rebase(h, (s) => applyPatch(s, patch));
    expect(H.undo(h).present).toEqual([]);
  });

  it("leaves items with the user's changes on their way alone", () => {
    const present = [note("a", { text: "mine" })];
    const files = [note("a", { text: "old" })];
    expect(outsideChanges(files, present, new Map(), (id) => id === "a").size).toBe(0);
  });

  it("a late read never takes back where the user put an item", () => {
    const old = note("a", { at: [0, 0] });
    const present = [note("a", { at: [300, 200] })];
    expect(outsideChanges([old], present, new Map([["a", old]]), () => false).size).toBe(0);
  });

  it("a late read never takes off an item the user just added", () => {
    expect(outsideChanges([], [note("new")], new Map(), () => false).size).toBe(0);
  });

  it("the files win when the user's change failed to save", () => {
    const old = note("a", { at: [0, 0] });
    const present = [note("a", { at: [300, 200] })];
    const patch = outsideChanges(
      [old],
      present,
      new Map([["a", old]]),
      () => false,
      () => true,
    );
    expect(applyPatch(present, patch)).toEqual([old]);
  });

  it("moving one item keeps the unplaced ones where they're shown", () => {
    const before = [note("a"), note("b")];
    const after = [note("a", { at: [500, 500] }), note("b")];
    const shown = new Map<string, [number, number]>([
      ["a", [0, -200]],
      ["b", [210, -200]],
    ]);
    expect(pinLoose(before, after, shown)).toEqual([
      note("a", { at: [500, 500] }),
      note("b", { at: [210, -200] }),
    ]);
    // A change that places nothing leaves them loose.
    const edit = [note("a", { text: "x" }), note("b")];
    expect(pinLoose(before, edit, shown)).toBe(edit);
  });

  it("deletes take what's pinned to an item along", () => {
    const items: BoardItem[] = [
      note("a"),
      note("b"),
      { id: "ab", type: "arrow", from: "a", to: "b" },
      { id: "q", type: "question", about: "a" },
    ];
    expect([...withPinned(items, ["a"])].sort()).toEqual(["a", "ab", "q"]);
  });
});

describe("shown boxes", () => {
  const placed = (type: BoardItem["type"]) => ({
    item: { id: "a", type, size: [260, 190] } as BoardItem,
    x: 0,
    y: 0,
    w: 260,
    h: 190,
  });
  it("hugs words as drawn, bigger or smaller than their size", () => {
    expect(shownBoxes([placed("note")], null, { a: [260, 120] })[0]?.h).toBe(120);
    expect(shownBoxes([placed("question")], null, { a: [260, 120] })[0]?.h).toBe(120);
    expect(shownBoxes([placed("question")], null, { a: [260, 240] })[0]?.h).toBe(240);
  });
});
