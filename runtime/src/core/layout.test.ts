import { describe, expect, it } from "vitest";
import { computeLayout, fitText, placeRect, resolveBinding, uiScale } from "./layout";

const parent = { x: 0, y: 0, w: 720, h: 1280 };

describe("placeRect", () => {
  it("places anchored, pivoted and stretched rects", () => {
    expect(placeRect({ anchor: "center", size: [200, 100] }, parent)).toEqual({
      x: 260,
      y: 590,
      w: 200,
      h: 100,
    });
    expect(
      placeRect({ anchor: "top-right", pivot: [1, 0], offset: [-20, 20], size: [96, 96] }, parent),
    ).toEqual({
      x: 604,
      y: 20,
      w: 96,
      h: 96,
    });
    expect(
      placeRect({ anchor: "stretch-x-top", inset: [32, 112, 0, 112], size: [0, 72] }, parent),
    ).toEqual({
      x: 112,
      y: 0,
      w: 496,
      h: 72,
    });
    expect(placeRect({ anchor: "stretch", inset: [10, 20, 30, 40] }, parent)).toEqual({
      x: 40,
      y: 10,
      w: 660,
      h: 1240,
    });
  });

  it("clamps to min and max sizes around the pivot", () => {
    const r = placeRect({ anchor: "center", size: [640, 1200], maxSize: [640, 1040] }, parent);
    expect(r.h).toBe(1040);
    expect(r.y).toBe(120);
  });
});

describe("computeLayout", () => {
  it("binds state, expands components and repeats stacks", () => {
    const nodes = computeLayout({
      root: {
        name: "Shop",
        type: "group",
        rect: { anchor: "stretch", safe: true },
        children: [
          {
            name: "Title",
            type: "text",
            style: "title",
            text: "@title",
            rect: { anchor: "top", size: [400, 60] },
          },
          {
            name: "Items",
            type: "stack",
            dir: "column",
            gap: 1,
            rect: { anchor: "stretch" },
            repeat: { each: "@items", actor: "kit/row" },
          },
          {
            name: "Buy",
            actor: "kit/row",
            props: { label: "@price" },
            rect: { anchor: "bottom", size: [280, 96] },
          },
        ],
      },
      state: { title: "Shop", price: "$4.99", items: [{ label: "a" }, { label: "b" }] },
      tokens: { text: { title: { size: 44, min: 32 } }, space: [0, 4, 8] },
      components: {
        row: {
          props: { label: { default: "OK" } },
          root: {
            name: "Row",
            type: "slice",
            rect: { size: [600, 80] },
            children: [{ name: "Label", type: "text", text: "@label" }],
          },
        },
      },
      screen: { w: 720, h: 1280 },
      safe: [40, 0, 20, 0],
      scale: 1,
    });
    const title = nodes.find((n) => n.trail === "Shop/Title");
    expect(title?.text).toBe("Shop");
    expect(title?.rect.y).toBe(40);
    const labels = nodes.filter((n) => n.name === "Label").map((n) => n.text);
    expect(labels).toEqual(["a", "b", "$4.99"]);
    const rows = nodes.filter((n) => n.name.startsWith("Items["));
    expect(rows[1]?.rect.y).toBe((rows[0]?.rect.y ?? 0) + 80 + 4);
  });

  it("resolves bindings through props", () => {
    expect(resolveBinding("@label", { price: "$1" }, { label: "@price" })).toBe("$1");
    expect(resolveBinding("@items.0.n", { items: [{ n: 3 }] }, {})).toBe(3);
    expect(resolveBinding("plain", {}, {})).toBe("plain");
  });
});

const base = {
  state: {},
  tokens: { space: [0, 4, 8] },
  components: {},
  screen: { w: 720, h: 1280 },
};
const item = (name: string, size: [number, number]) => ({ name, type: "shape", rect: { size } });

describe("stacks", () => {
  it("justifies a column with space between", () => {
    const nodes = computeLayout({
      ...base,
      root: {
        name: "S",
        type: "stack",
        justify: "between",
        align: "center",
        rect: { anchor: "top-left", size: [200, 300] },
        children: [item("a", [100, 50]), item("b", [100, 50]), item("c", [100, 50])],
      },
    });
    const ys = nodes.filter((n) => n.depth === 1).map((n) => n.rect.y);
    expect(ys).toEqual([0, 125, 250]);
    expect(nodes.find((n) => n.name === "a")?.rect.x).toBe(50);
  });

  it("wraps rows and fills grids", () => {
    const row = computeLayout({
      ...base,
      root: {
        name: "R",
        type: "stack",
        dir: "row",
        wrap: true,
        gap: 10,
        align: "start",
        rect: { anchor: "top-left", size: [250, 400] },
        children: [item("a", [100, 40]), item("b", [100, 40]), item("c", [100, 60])],
      },
    });
    const c = row.find((n) => n.name === "c")?.rect;
    expect(c).toEqual({ x: 0, y: 50, w: 100, h: 60 });

    const grid = computeLayout({
      ...base,
      root: {
        name: "G",
        type: "stack",
        dir: "grid",
        cols: 2,
        gap: 2,
        rect: { anchor: "top-left", size: [208, 400] },
        children: [item("a", [0, 50]), item("b", [0, 70]), item("c", [0, 50])],
      },
    });
    expect(grid.find((n) => n.name === "c")?.rect).toEqual({ x: 0, y: 78, w: 100, h: 50 });
  });

  it("keeps hidden items in the tree without taking room", () => {
    const nodes = computeLayout({
      ...base,
      state: { show: false },
      root: {
        name: "S",
        type: "stack",
        rect: { anchor: "top-left", size: [100, 300] },
        children: [{ ...item("a", [100, 50]), visible: "@show" }, item("b", [100, 50])],
      },
    });
    expect(nodes.find((n) => n.name === "b")?.rect.y).toBe(0);
    expect(nodes.find((n) => n.name === "a")?.visible).toBe(false);
  });
});

describe("rects", () => {
  it("keeps an aspect ratio", () => {
    const r = placeRect({ anchor: "stretch-x-top", aspect: 2 }, { x: 0, y: 0, w: 400, h: 800 });
    expect(r).toEqual({ x: 0, y: 0, w: 400, h: 200 });
  });

  it("scales the UI like Unity's canvas scaler", () => {
    const design = { width: 720, height: 1280, match: 0.5 };
    expect(uiScale(design, 720, 1280)).toBe(1);
    expect(uiScale({ ...design, match: 0 }, 360, 1280)).toBe(0.5);
    expect(uiScale({ ...design, match: 1 }, 360, 640)).toBe(0.5);
  });

  it("gives kit instances the component's size and its own anchor", () => {
    const nodes = computeLayout({
      ...base,
      components: {
        btn: { root: { name: "B", type: "slice", rect: { anchor: "center", size: [280, 96] } } },
      },
      root: {
        name: "R",
        children: [{ name: "Buy", actor: "kit/btn", rect: { anchor: "bottom", offset: [0, -48] } }],
      },
    });
    expect(nodes.find((n) => n.name === "Buy")?.rect).toEqual({ x: 220, y: 1136, w: 280, h: 96 });
  });

  it("makes trails unique", () => {
    const nodes = computeLayout({
      ...base,
      root: { name: "R", children: [item("a", [1, 1]), item("a", [1, 1])] },
    });
    expect(nodes.map((n) => n.trail)).toEqual(["R", "R/a", "R/a~2"]);
  });
});

describe("fitText", () => {
  const glyph = (size: number) => size * 0.55;

  it("shrinks to fit, then stops at the floor", () => {
    const text = "Legendary Bundle"; // 16 chars
    const fit = fitText({
      text,
      box: { w: 16 * glyph(30), h: 100 },
      size: 40,
      floor: 20,
      fit: "shrink",
    });
    expect(fit.overflow).toBe(false);
    expect(fit.size).toBeLessThanOrEqual(30);
    expect(fit.size).toBeGreaterThan(28);
    const tight = fitText({ text, box: { w: 50, h: 30 }, size: 40, floor: 20, fit: "shrink" });
    expect(tight.size).toBe(20);
    expect(tight.overflow).toBe(true);
  });

  it("wraps and cuts with an ellipsis", () => {
    const wrapped = fitText({
      text: "one two three four",
      box: { w: 9 * glyph(10), h: 100 },
      size: 10,
      floor: 10,
      overflow: "wrap",
    });
    expect(wrapped.lines).toEqual(["one two", "three", "four"]);
    const cut = fitText({
      text: "a very long label",
      box: { w: 8 * glyph(10), h: 12 },
      size: 10,
      floor: 10,
      overflow: "ellipsis",
    });
    expect(cut.truncated).toBe(true);
    expect(cut.lines).toHaveLength(1);
    expect(cut.lines[0]?.endsWith("…")).toBe(true);
    expect([...(cut.lines[0] ?? "")].length).toBeLessThanOrEqual(8);
  });
});

describe("pointers", () => {
  it("points each node at its place in its file", () => {
    const nodes = computeLayout({
      ...base,
      components: { btn: { root: { name: "B", children: [{ name: "L", type: "text" }] } } },
      root: {
        name: "R",
        children: [
          { name: "Buy", actor: "kit/btn" },
          { name: "S", type: "stack", repeat: { each: "@xs", actor: "kit/btn" } },
        ],
      },
      state: { xs: [{}] },
    });
    const at = (trail: string) => nodes.find((n) => n.trail === trail);
    expect(at("R")?.pointer).toBe("/root");
    expect(at("R/Buy")?.pointer).toBe("/root/children/0");
    expect(at("R/Buy/B/L")).toMatchObject({ pointer: "/root/children/0", component: "btn" });
    expect(at("R/S/S[0]")?.pointer).toBeUndefined();
  });
});

describe("lintLayout", () => {
  it("reports stacks whose items don't fit", async () => {
    const { lintLayout } = await import("./lint");
    const nodes = computeLayout({
      ...base,
      root: {
        name: "S",
        type: "stack",
        rect: { anchor: "top-left", size: [100, 100] },
        children: [item("a", [100, 60]), item("b", [100, 60])],
      },
    });
    expect(nodes[0]?.overflowBy).toBe(20);
    expect(lintLayout(nodes, base.screen).map((i) => i.code)).toEqual(["stack.overflow"]);
  });
});
