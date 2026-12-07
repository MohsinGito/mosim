import { describe, expect, it } from "vitest";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import {
  allVersions,
  autoPin,
  fileProblems,
  layout,
  layoutLayer,
  MAIN_VIEW,
  merge,
  outside,
  patchSet,
  route,
  versionCount,
  versionName,
} from "./design";
import { preview, textLayer } from "./doc";
import { fitText, wrap } from "./engine/draw";

const base = (id: string, x: number, y: number, w: number, h: number): PicLayer => ({
  id,
  name: id,
  source: { kind: "adjust" },
  width: w,
  height: h,
  transform: { x, y, scaleX: 1, scaleY: 1, rotate: 0, flipX: false, flipY: false },
  hidden: false,
  locked: false,
  opacity: 1,
  blend: "normal",
  filters: [],
  variants: [],
});

const designOf = (layers: PicLayer[]): PicDoc => ({
  version: 1,
  width: 1000,
  height: 1000,
  smooth: true,
  unsaved: false,
  layers,
  format: "image-ad",
  boards: [{ id: "wide", name: "Wide", width: 2000, height: 500, patches: {} }],
  langs: [],
});

describe("laying a design out on another size", () => {
  it("keeps a layer to its edge at the design's scale, and covers with a background", () => {
    const head = base("head", 500, 100, 800, 100);
    expect(autoPin(head, 1000, 1000)).toEqual({ x: "center", y: "start", scale: "fit" });
    const out = layoutLayer(head, 1000, 1000, 2000, 500);
    // Fit: half size (500 / 1000); kept 100 × 0.5 from the top, centred across.
    expect(out.transform).toMatchObject({ x: 1000, y: 50, scaleX: 0.5, scaleY: 0.5 });

    const corner = base("logo", 900, 900, 100, 100);
    expect(autoPin(corner, 1000, 1000)).toMatchObject({ x: "end", y: "end" });
    const c = layoutLayer(corner, 1000, 1000, 2000, 500);
    expect(c.transform.x).toBeCloseTo(2000 - 100 * 0.5);
    expect(c.transform.y).toBeCloseTo(500 - 100 * 0.5);

    const bg = base("bg", 500, 500, 1000, 1000);
    expect(autoPin(bg, 1000, 1000).scale).toBe("fill");
    const b = layoutLayer(bg, 1000, 1000, 2000, 500);
    expect(b.transform).toMatchObject({ x: 1000, y: 250, scaleX: 2, scaleY: 2 });

    const kept = { ...head, pin: { x: "start", y: "end", scale: "keep" } as const };
    expect(layoutLayer(kept, 1000, 1000, 2000, 500).transform).toMatchObject({
      x: 250,
      scaleX: 1,
    });
  });

  it("shows a size's own changes over its layout", () => {
    const doc = designOf([base("head", 500, 100, 800, 100)]);
    const wide = layout(doc, { ...MAIN_VIEW, board: "wide" });
    expect([wide.width, wide.height]).toEqual([2000, 500]);
    const moved = route([{ op: "set", layer: "head", path: "transform.y", value: 300 }], doc, {
      ...MAIN_VIEW,
      board: "wide",
    });
    expect(moved).toEqual([
      {
        op: "setBoard",
        board: "wide",
        path: "patches.head",
        value: { transform: { ...wide.layers[0]?.transform, y: 300 } },
      },
    ]);
    const after = preview(doc, moved) as PicDoc;
    expect(layout(after, { ...MAIN_VIEW, board: "wide" }).layers[0]?.transform.y).toBe(300);
    // The main canvas doesn't change.
    expect(layout(after, MAIN_VIEW).layers[0]?.transform.y).toBe(100);
  });
});

describe("versions and languages", () => {
  const withText = () => {
    const doc = designOf([]);
    const t = textLayer(doc, "Hop sky-high!");
    t.variants = [{ id: "v2", name: "Clouds", patch: { source: { text: "Reach the clouds" } } }];
    return { ...doc, layers: [t], langs: ["en", "es"] };
  };

  it("merges patches and counts every mix", () => {
    expect(merge({ a: 1, b: { c: 2, d: 3 } }, { b: { c: 9, d: null } })).toEqual({
      a: 1,
      b: { c: 9 },
    });
    const doc = withText();
    expect(versionCount(doc)).toBe(4);
    const all = allVersions(doc);
    expect(all).toHaveLength(4);
    expect(all.map((v) => versionName(doc, v))).toEqual(["v1-en", "v2-en", "v1-es", "v2-es"]);
  });

  it("sends words to the picked version and the shown language", () => {
    const doc = withText();
    const id = doc.layers[0]?.id as string;
    const picked = { ...MAIN_VIEW, picks: { [id]: "v2" } };
    const shown = layout(doc, picked);
    expect(shown.layers[0]?.source).toMatchObject({ text: "Reach the clouds" });

    const ops = route([{ op: "set", layer: id, path: "source.text", value: "Fly!" }], doc, picked);
    expect(ops).toEqual([
      {
        op: "set",
        layer: id,
        path: "variants",
        value: [{ id: "v2", name: "Clouds", patch: { source: { text: "Fly!" } } }],
      },
    ]);

    const es = { ...MAIN_VIEW, lang: "es" };
    const words = route([{ op: "set", layer: id, path: "source.text", value: "¡Salta!" }], doc, es);
    expect(words).toEqual([
      { op: "set", layer: id, path: "source.texts", value: { es: "¡Salta!" } },
    ]);
    const after = preview(doc, words) as PicDoc;
    expect(layout(after, es).layers[0]?.source).toMatchObject({ text: "¡Salta!" });
    expect(layout(after, MAIN_VIEW).layers[0]?.source).toMatchObject({ text: "Hop sky-high!" });
  });

  it("keeps lists whole in a patch", () => {
    const whole = { filters: [{ id: "f1", params: { radius: 2 } }] };
    expect(patchSet({}, whole, "filters.0.params.radius", 5)).toEqual({
      filters: [{ id: "f1", params: { radius: 5 } }],
    });
  });
});

describe("checks", () => {
  it("measures files against a size's rules", () => {
    const rule = { width: 300, height: 250, types: ["png", "jpg"], maxBytes: 150 * 1024 };
    expect(fileProblems(rule, { width: 300, height: 250, type: "png", bytes: 1000 })).toEqual([]);
    const bad = fileProblems(rule, { width: 300, height: 251, type: "webp", bytes: 200 * 1024 });
    expect(bad).toHaveLength(3);
  });

  it("finds words past the edge", () => {
    const doc = designOf([]);
    const t = textLayer(doc);
    t.transform.x = 990;
    expect(outside({ ...doc, layers: [t] })).toEqual([t.name]);
  });
});

describe("words in a box", () => {
  const measureAt = (size: number) => (t: string) => t.length * size * 0.5;
  it("wraps by width and shrinks to fit", () => {
    expect(wrap(measureAt(10), "one two three", 30)).toEqual(["one", "two", "three"]);
    expect(wrap(measureAt(10), "one two three", 40)).toEqual(["one two", "three"]);
    const fit = fitText(
      measureAt,
      { text: "a long headline", size: 100, lineHeight: 1, fit: true },
      300,
      100,
    );
    expect(fit.size).toBeLessThan(100);
    expect(fit.lines.length * fit.size).toBeLessThanOrEqual(100.5);
    const set = fitText(
      measureAt,
      { text: "a long headline", size: 100, lineHeight: 1, fit: false },
      300,
      100,
    );
    expect(set.size).toBe(100);
  });
});
