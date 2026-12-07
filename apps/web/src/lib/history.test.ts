import { describe, expect, it } from "vitest";
import {
  adopt,
  canRedo,
  canUndo,
  initial,
  LIMIT,
  preview,
  rebase,
  record,
  redo,
  settle,
  undo,
  undoKey,
} from "./history";

describe("history", () => {
  it("undoes and redoes each step, and a new step drops the undone ones", () => {
    let h = initial(0);
    h = record(h, 1);
    h = record(h, 2);
    h = undo(h);
    expect(h.present).toBe(1);
    h = undo(h);
    expect(h.present).toBe(0);
    expect(canUndo(h)).toBe(false);
    h = undo(h);
    expect(h.present).toBe(0);
    h = redo(h);
    expect(h.present).toBe(1);
    h = record(h, 5);
    expect(canRedo(h)).toBe(false);
    expect(h.past).toEqual([0, 1]);
  });

  it("makes a drag one step, and undo mid-drag goes back to before it", () => {
    let h = record(initial(0), 1);
    h = preview(h, 2);
    h = preview(h, 3);
    expect(canUndo(h)).toBe(true);
    const done = settle(h);
    expect(done.past).toEqual([0, 1]);
    expect(undo(done).present).toBe(1);
    expect(undo(h).present).toBe(1);
    expect(redo(undo(h)).present).toBe(3);
    // A step after a drag starts from where the drag started.
    expect(record(h, 4).past).toEqual([0, 1]);
  });

  it("joins quick repeats of the same change into one step", () => {
    let h = initial(0);
    h = record(h, 1, { merge: "size", now: 0 });
    h = record(h, 2, { merge: "size", now: 100 });
    h = record(h, 3, { merge: "size", now: 200 });
    expect(h.past).toEqual([0]);
    h = record(h, 4, { merge: "size", now: 5000 });
    h = record(h, 5, { merge: "color", now: 5100 });
    expect(h.past).toEqual([0, 3, 4]);
  });

  it("skips no-op steps, keeps the last steps only, and adopts outside changes", () => {
    let h = initial(0);
    expect(record(h, 0)).toEqual(h);
    for (let i = 1; i <= LIMIT + 10; i++) h = record(h, i);
    expect(h.past).toHaveLength(LIMIT);
    h = adopt(h, 999);
    expect(h.present).toBe(999);
    expect(h.past).toHaveLength(LIMIT);
  });

  it("works with null states", () => {
    let h = initial<number | null>(null);
    h = preview(h, 1);
    h = settle(h);
    expect(h.past).toEqual([null]);
    expect(undo(h).present).toBeNull();
  });

  it("rebases outside changes into every state, so undo only takes back own steps", () => {
    type Doc = { mine: number; theirs: number };
    let h = initial<Doc>({ mine: 0, theirs: 0 });
    h = record(h, { mine: 1, theirs: 0 });
    h = record(h, { mine: 2, theirs: 0 });
    h = undo(h);
    // Someone else changes `theirs` while there are steps both ways.
    h = rebase(h, (d) => ({ ...d, theirs: 9 }));
    expect(h.present).toEqual({ mine: 1, theirs: 9 });
    expect(undo(h).present).toEqual({ mine: 0, theirs: 9 });
    expect(redo(h).present).toEqual({ mine: 2, theirs: 9 });
  });

  it("reads the undo keys", () => {
    const k = (key: string, mod = {}) => ({
      key,
      metaKey: false,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      ...mod,
    });
    expect(undoKey(k("z", { metaKey: true }))).toBe("undo");
    expect(undoKey(k("Z", { ctrlKey: true, shiftKey: true }))).toBe("redo");
    expect(undoKey(k("y", { ctrlKey: true }))).toBe("redo");
    expect(undoKey(k("z"))).toBeNull();
    expect(undoKey(k("z", { metaKey: true, altKey: true }))).toBeNull();
  });
});
