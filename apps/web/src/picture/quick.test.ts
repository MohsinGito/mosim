import { describe, expect, it } from "vitest";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicOp } from "@/generated/PicOp";
import { paintLayer, preview } from "./doc";
import { NO_LOOK, QUICK_LAYER, quickLayer, quickLook, quickLookOps, withLook } from "./quick";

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

const apply = (d: PicDoc, ops: PicOp[]): PicDoc => {
  const out = preview(d, ops);
  if (!out) throw new Error("ops not previewable");
  return out;
};

describe("quick look", () => {
  it("reads no look from a plain picture and adds nothing for none", () => {
    expect(quickLook(doc())).toEqual(NO_LOOK);
    expect(quickLookOps(doc(), NO_LOOK)).toEqual([]);
  });

  it("round-trips a look through its adjustment layer", () => {
    const look = { brightness: 0.1, contrast: -0.2, saturation: 0.5, warmth: -0.7 };
    const add = quickLookOps(doc(), look);
    expect(add).toHaveLength(1);
    expect(add[0]?.op).toBe("addLayer");
    const d = withLook(doc(), look);
    expect(quickLayer(d)?.name).toBe(QUICK_LAYER);
    expect(quickLook(d)).toEqual(look);
    // A second change sets the same layer's filters.
    const ops = quickLookOps(d, NO_LOOK);
    expect(ops).toEqual([{ op: "set", layer: quickLayer(d)?.id, path: "filters", value: [] }]);
    expect(quickLook(apply(d, ops))).toEqual(NO_LOOK);
  });

  it("goes over the pictures and under drawing", () => {
    const base = doc();
    const p = paintLayer(base);
    const d = { ...base, layers: [...base.layers, p] };
    const after = withLook(d, { ...NO_LOOK, saturation: -1 });
    expect(after.layers.map((l) => l.name)).toEqual(["a", QUICK_LAYER, p.name]);
  });
});
