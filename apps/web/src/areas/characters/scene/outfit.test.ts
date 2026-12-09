import { describe, expect, it } from "vitest";
import { editInOutfit, outfitView, reorder, type Scene, updatePiece } from "./scene";

const scene: Scene = {
  pieces: [
    { name: "body", image: "b.png", x: 10, y: 10 },
    { name: "hat", image: "h.png", x: 5, y: 0, outfit: "knight" },
    { name: "head", image: "e.png", x: 10, y: 0 },
  ],
  comments: [],
  outfits: [{ name: "knight", looks: { body: { image: "kb.png", x: 12, y: 10 } } }],
};

describe("outfit view", () => {
  it("leaves the outfit's own layers out of the base look", () => {
    expect(outfitView(scene, null).pieces.map((p) => p.name)).toEqual(["body", "head"]);
  });

  it("shows the outfit's looks and its own layers", () => {
    const v = outfitView(scene, "knight");
    expect(v.pieces.map((p) => p.name)).toEqual(["body", "hat", "head"]);
    expect(v.pieces[0]).toMatchObject({ image: "kb.png", x: 12 });
  });

  it("moves a layer in the outfit without moving the base", () => {
    const next = editInOutfit(scene, "knight", (s) => updatePiece(s, "head", { x: 40 }));
    expect(next.pieces.find((p) => p.name === "head")?.x).toBe(10);
    expect(next.outfits?.[0]?.looks?.head).toMatchObject({ image: "e.png", x: 40 });
  });

  it("keeps hidden outfit layers in place when the base is reordered", () => {
    const next = editInOutfit(scene, null, (s) => reorder(s, "head", 0));
    expect(next.pieces.map((p) => p.name)).toEqual(["head", "body", "hat"]);
  });

  it("gives new layers to the worn outfit", () => {
    const next = editInOutfit(scene, "knight", (s) => ({
      ...s,
      pieces: [...s.pieces, { name: "cape", image: "c.png", x: 0, y: 0 }],
    }));
    expect(next.pieces.find((p) => p.name === "cape")?.outfit).toBe("knight");
  });
});
