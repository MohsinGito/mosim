import { describe, expect, it } from "vitest";
import type { PicDoc } from "@/generated/PicDoc";
import { apply, corners, invert, layerMatrix, paintLayer, preview, transformOps } from "./doc";
import { alphaBounds, blobHash, keyBackground, outline, regionAt } from "./engine/pixels";
import { filterDef, filtersFx, pictureFilters } from "./filters";

const doc = (): PicDoc => ({
  version: 1,
  width: 200,
  height: 100,
  smooth: true,
  unsaved: false,
  boards: [],
  langs: [],
  layers: [
    {
      id: "l1",
      name: "a",
      source: { kind: "picture", src: "a.png" },
      width: 200,
      height: 100,
      transform: { x: 100, y: 50, scaleX: 1, scaleY: 1, rotate: 0, flipX: false, flipY: false },
      hidden: false,
      locked: false,
      opacity: 1,
      blend: "normal",
      filters: [],
      variants: [],
    },
  ],
});

/** `w` × `h` RGBA pixels, all `c`. */
const pixels = (w: number, h: number, c: [number, number, number, number]) => {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) data.set(c, i * 4);
  return { width: w, height: h, data };
};

const close = (a: number[], b: number[]) => {
  for (const [i, v] of a.entries()) expect(v).toBeCloseTo(b[i] as number, 6);
};

describe("layer places", () => {
  it("map layer pixels to the canvas and back", () => {
    const l = doc().layers[0];
    if (!l) throw new Error("no layer");
    l.transform = { ...l.transform, rotate: 90, scaleX: 2, flipX: true };
    const m = layerMatrix(l);
    // The layer's centre stays where it is put.
    close(apply(m, [100, 50]), [100, 50]);
    const back = apply(invert(m), apply(m, [12, 34]));
    close(back, [12, 34]);
    // Turned a quarter: the box is 100 wide and 400 tall.
    const cs = corners(l);
    const xs = cs.map((c) => c[0]);
    const ys = cs.map((c) => c[1]);
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(100);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(400);
  });

  it("previews sets and leaves other ops to the engine", () => {
    const d = doc();
    const moved = preview(d, [{ op: "set", layer: "l1", path: "transform.x", value: 5 }]);
    expect(moved?.layers[0]?.transform.x).toBe(5);
    expect(d.layers[0]?.transform.x).toBe(100);
    expect(preview(d, [{ op: "turn", by: 90 }])).toBeNull();
    const l = d.layers[0];
    if (!l) throw new Error("no layer");
    expect(transformOps(l, { ...l.transform, y: 9 })).toEqual([
      { op: "set", layer: "l1", path: "transform.y", value: 9 },
    ]);
    expect(paintLayer(d).id).toBe("l2");
  });
});

describe("pixels", () => {
  it("clears a flat background from the edges only", () => {
    const img = pixels(5, 5, [0, 255, 0, 255]);
    // A green dot inside a red ring stays.
    for (let y = 1; y < 4; y++)
      for (let x = 1; x < 4; x++) img.data.set([255, 0, 0, 255], (y * 5 + x) * 4);
    img.data.set([0, 255, 0, 255], (2 * 5 + 2) * 4);
    keyBackground(img, 30);
    expect(img.data[3]).toBe(0);
    expect(img.data[(2 * 5 + 2) * 4 + 3]).toBe(255);
    expect(img.data[(1 * 5 + 1) * 4 + 3]).toBe(255);
  });

  it("picks regions by color, joined or anywhere", () => {
    const img = pixels(4, 1, [10, 10, 10, 255]);
    img.data.set([200, 0, 0, 255], 4);
    const joined = regionAt(img, 0, 0, 5, true);
    expect([...joined]).toEqual([255, 0, 0, 0]);
    const any = regionAt(img, 0, 0, 5, false);
    expect([...any]).toEqual([255, 0, 255, 255]);
  });

  it("finds what's drawn and the selection's outline", () => {
    const img = pixels(5, 5, [0, 0, 0, 0]);
    for (let y = 1; y < 4; y++) for (let x = 1; x < 4; x++) img.data[(y * 5 + x) * 4 + 3] = 255;
    expect(alphaBounds(img)).toEqual({ x: 1, y: 1, w: 3, h: 3 });
    expect(alphaBounds(pixels(2, 2, [0, 0, 0, 0]))).toBeNull();
    const edge = outline(img);
    expect(edge[(2 * 5 + 2) * 4 + 3]).toBe(0);
    expect(edge[(1 * 5 + 1) * 4 + 3]).toBe(255);
  });

  it("names blobs as the engine does", async () => {
    const bytes = new TextEncoder().encode("tile");
    // `printf tile | shasum -a 256`, first 24 hex digits (the engine's `hash_of`).
    expect(await blobHash(bytes.buffer as ArrayBuffer)).toBe("8b668b8994aa845107399994");
  });
});

describe("filters", () => {
  it("every filter has both shader languages and known settings", () => {
    for (const { def } of pictureFilters()) {
      for (const stage of [def.uv, def.sample, def.color]) {
        if (stage) expect(stage.every((code) => code.length > 0)).toBe(true);
      }
      expect(def.params.length).toBeLessThanOrEqual(12);
    }
  });

  it("draws only filters that are on, with defaults filled in", () => {
    const fx = filtersFx([
      { id: "f1", filter: "levels", params: { gamma: 2 }, off: false },
      { id: "f2", filter: "blur", params: {}, off: true },
      { id: "f3", filter: "nope", params: {}, off: false },
    ]);
    expect(fx.map((f) => f.def.id)).toEqual(["levels"]);
    expect(fx[0]?.values).toEqual([0, 255, 2, 0, 255]);
    expect(filterDef("brightness")?.name).toBe("Brightness & contrast");
  });
});
