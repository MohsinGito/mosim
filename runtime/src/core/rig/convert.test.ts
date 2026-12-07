import { describe, expect, it } from "vitest";
import {
  applyClip,
  type Bitmap,
  bakeMove,
  blank,
  buildBody,
  cleanName,
  drawList,
  fromSpineJson,
  imageRegion,
  moveKind,
  Poser,
  Rig,
  RigConverter,
  type Template,
  thinKeys,
} from "./index";

/** A small Spine 4.2 rig: a reach, a squashed-flat bone, a look switch, a draw-order key, an outfit. */
const SPINE = {
  skeleton: { spine: "4.2.28" },
  bones: [
    { name: "root" },
    { name: "Hip", parent: "root", y: 50, length: 40, rotation: 90 },
    { name: "arm", parent: "Hip", x: 40, length: 30, rotation: -60 },
    { name: "tail", parent: "Hip", length: 20, rotation: 180, scaleX: 1.5 },
    { name: "tail tip", parent: "tail", x: 20, length: 10 },
    { name: "target", parent: "root", x: 60, y: 80 },
  ],
  ik: [{ name: "reach", bones: ["arm"], target: "target" }],
  slots: [
    { name: "body", bone: "Hip", attachment: "torso" },
    { name: "arm", bone: "arm", attachment: "a1" },
    { name: "tail", bone: "tail", attachment: "tail" },
    { name: "hat", bone: "Hip", attachment: "hat" },
  ],
  skins: [
    {
      name: "default",
      attachments: {
        body: { torso: { width: 20, height: 40, x: 20, rotation: -90 } },
        arm: {
          a1: { width: 30, height: 10, x: 15 },
          a2: { width: 30, height: 12, x: 15 },
        },
        tail: {
          tail: {
            type: "mesh",
            uvs: [0, 0, 1, 0, 1, 1, 0, 1],
            triangles: [0, 1, 2, 2, 3, 0],
            vertices: [0, -5, 20, -5, 20, 5, 0, 5],
            hull: 4,
            width: 20,
            height: 10,
          },
        },
      },
    },
    { name: "Fancy Hat", attachments: { hat: { hat: { width: 16, height: 16, x: 45 } } } },
  ],
  animations: {
    "Idle 01": {
      bones: {
        Hip: {
          rotate: [
            { time: 0, value: 0 },
            { time: 0.5, value: 20 },
            { time: 1, value: 0 },
          ],
        },
        tail: {
          scale: [
            { time: 0, x: 1, y: 1 },
            { time: 0.5, x: 0, y: 0 },
            { time: 1, x: 1, y: 1 },
          ],
        },
        target: { translate: [{ time: 0 }, { time: 1, x: -20, y: 10 }] },
      },
      slots: { arm: { attachment: [{ time: 0.5, name: "a2" }] } },
      drawOrder: [{ time: 0.5, offsets: [{ slot: "body", offset: 2 }] }],
    },
  },
};

const IMAGES = ["torso", "a1", "a2", "tail", "hat"];
const pages = new Map<string, Bitmap>(IMAGES.map((n) => [n, blank(8, 8, [1, 0, 0, 1])]));
const resolve = (img: string) => (IMAGES.includes(img) ? imageRegion(img, 8, 8) : undefined);

const PROP: Template = {
  id: "prop",
  name: "Prop",
  about: "",
  unit: 100,
  joints: [{ name: "root", at: [0, 0] }],
  handles: [],
  chains: [],
  stance: {},
  parts: [],
  dangles: [],
  tests: [],
};

describe("imported rig → Mosim character", () => {
  const data = fromSpineJson(SPINE, "test");
  const conv = new RigConverter(data, { resolve, pages });
  const { body } = conv;

  it("names everything the Mosim way", () => {
    expect(body.joints.map((j) => j.name)).toEqual([
      "root",
      "hip",
      "arm",
      "tail",
      "tail_tip",
      "target",
    ]);
    expect(body.pieces.map((p) => p.name)).toEqual(["body", "arm", "tail", "hat"]);
    expect(cleanName("200/Skill 01", "move")).toBe("move_200_skill_01");
  });

  it("keeps looks, meshes and outfits", () => {
    const arm = body.pieces.find((p) => p.name === "arm");
    expect(Object.keys(arm?.looks ?? {})).toEqual(["a1", "a2"]);
    expect(arm?.look).toBe("a1");
    const tail = body.pieces.find((p) => p.name === "tail");
    expect(Object.values(tail?.meshes ?? {})[0]?.vertices).toHaveLength(8);
    // The hat only comes with its outfit (its look is renamed: a look never shares its piece's name).
    const hat = body.pieces.find((p) => p.name === "hat");
    expect(hat?.looks).toBeUndefined();
    expect(body.outfits?.[0]).toEqual({
      name: "fancy_hat",
      looks: { "hat--hat_look": "parts/fancy_hat/hat--hat_look.png" },
    });
    const parts = [...conv.parts()];
    const canvasSized = parts.filter(([p]) => !p.startsWith("scene/"));
    expect(canvasSized.map(([p]) => p)).toEqual([...conv.partPaths, "master.png"]);
    for (const [, bmp] of canvasSized) expect([bmp.width, bmp.height]).toEqual(body.canvas);
    // The scene places each piece shown in the setup pose, cut from its part, over the master.
    expect(arm?.image).toBe("parts/arm.png");
    const scene = conv.scene;
    expect(scene?.reference).toBe("master.png");
    expect(scene?.pieces.map((p) => p.name)).toEqual(["body", "arm", "tail"]);
    const cut = parts.find(([p]) => p === "scene/pieces/arm.png")?.[1];
    const piece = scene?.pieces.find((p) => p.name === "arm");
    expect(piece?.joint).toBe("arm");
    expect([piece?.x, piece?.y]).toEqual([
      (piece?.outline[0]?.[0] ?? 0) + (cut?.width ?? 0) / 2,
      (piece?.outline[0]?.[1] ?? 0) + (cut?.height ?? 0) / 2,
    ]);
  });

  it("folds outfits into the base when asked", () => {
    const worn = new RigConverter(data, { resolve, pages, base: ["Fancy Hat"] });
    expect(worn.body.outfits).toBeUndefined();
    expect(worn.body.pieces.find((p) => p.name === "hat")?.image).toBe("parts/hat.png");
  });

  it("plays every move like the original", () => {
    const move = conv.move("Idle 01");
    expect(move?.name).toBe("idle_01");
    expect(move?.kind).toBe("loop");
    expect(move?.looks?.arm).toEqual([[15, "a2"]]);
    expect(move?.order?.[0]?.at).toBe(15);
    if (!move) return;
    const built = buildBody(body);
    const baked = bakeMove(new Poser(built, PROP), move);
    const orig = new Rig(data);
    orig.wear([1]);
    const mine = new Rig(built.rig);
    mine.wear([1]);
    const clip = data.clip("Idle 01");
    if (!clip) throw new Error("no clip");
    const k = conv.scale;
    for (const t of [0, 0.2, 0.5, 0.7, 1]) {
      orig.pose();
      applyClip(orig, clip, t, { pieces: true });
      orig.update(0, "off");
      mine.pose();
      applyClip(mine, baked.clip, t, { pieces: true });
      mine.update(0, "off");
      data.joints.forEach((j, i) => {
        const b = built.joint(cleanName(j.name, "joint"));
        const [ox, oy] = orig.origin(i);
        const [bx, by] = mine.origin(b);
        expect(Math.hypot(ox * k - bx, oy * k - by)).toBeLessThan(0.5);
      });
      const shown = (r: Rig) =>
        drawList(r, (img) => (img.includes("/") ? imageRegion(img, 2, 2) : resolve(img)))
          .filter((c) => c.kind === "draw")
          .map((c) =>
            c.kind === "draw" ? cleanName(r.data.pieces[c.piece]?.name ?? "", "p") : "",
          );
      expect(shown(mine)).toEqual(shown(orig));
    }
  });

  it("thins keys a straight line reproduces", () => {
    expect(thinKeys([0, 1, 2, 3, 2, 1], 0.01)).toEqual([
      [0, 0],
      [3, 3],
      [5, 1],
    ]);
    expect(moveKind("100/hit_01")).toBe("reaction");
    expect(moveKind("skill_03")).toBe("action");
  });
});
