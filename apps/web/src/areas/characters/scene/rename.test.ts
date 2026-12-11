import { describe, expect, it } from "vitest";
import { duplicatePieces, renamePiece, type Scene } from "./scene";

const scene: Scene = {
  pieces: [
    { name: "arm", image: "a.png", x: 1, y: 2 },
    { name: "head", image: "h.png", x: 3, y: 4 },
  ],
  comments: [{ id: "c1", piece: "arm", text: "thinner" }],
  masters: [{ name: "side", image: "side.png", pieces: { arm: { x: 9, y: 9 } } }],
  outfits: [{ name: "knight", looks: { arm: { image: "k.png", x: 5, y: 5 } } }],
};

describe("layers", () => {
  it("duplicates in front of the original, keeping its joint", () => {
    const r = duplicatePieces(scene, ["arm"], () => "elbow");
    expect(r.added).toEqual(["arm_copy"]);
    expect(r.scene.pieces.map((p) => p.name)).toEqual(["arm", "arm_copy", "head"]);
    expect(r.scene.pieces[1]).toMatchObject({ image: "a.png", joint: "elbow" });
    expect(duplicatePieces(r.scene, ["arm"]).added).toEqual(["arm_copy_2"]);
  });

  it("renames everywhere the scene names a piece", () => {
    const s = renamePiece(scene, "arm", "arm_left", "elbow");
    expect(s.pieces[0]).toMatchObject({ name: "arm_left", joint: "elbow" });
    expect(s.comments[0]?.piece).toBe("arm_left");
    expect(Object.keys(s.masters?.[0]?.pieces ?? {})).toEqual(["arm_left"]);
    expect(Object.keys(s.outfits?.[0]?.looks ?? {})).toEqual(["arm_left"]);
  });
});
