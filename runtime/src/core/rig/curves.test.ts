import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyClip,
  type Bitmap,
  type BodyFile,
  type BodyMesh,
  bakeCharacter,
  bakeMove,
  CH,
  CHANNELS,
  type CurveKey,
  keyValue,
  loadCharacter,
  loadShippedRig,
  type MoveFile,
  measureMove,
  orderFor,
  paintWeights,
  Rig,
  retimePose,
  sample,
  type Template,
  weightOf,
} from "./index";
import { LiveRig } from "./live";

const here = dirname(fileURLToPath(import.meta.url));
const library = join(here, "../../../../crates/engine/library");
const template = (id: string) =>
  JSON.parse(readFileSync(join(library, "templates", `${id}.json`), "utf8")) as Template;
/** The slime the Rust fit makes from the two parts below (`rig::fit` keeps it current). */
const slimeBody = () =>
  JSON.parse(readFileSync(join(here, "fixtures/slime.body.json"), "utf8")) as BodyFile;

function part(name: string, x: number, y: number, w: number, h: number, rgb: number[]) {
  const data = new Uint8Array(200 * 200 * 4);
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) data.set([...rgb, 255], (py * 200 + px) * 4);
  }
  return { name, path: `parts/${name}.png`, bitmap: { width: 200, height: 200, data } };
}

function slime(moves: MoveFile[]) {
  const t = template("blob");
  const parts = [
    part("body", 60, 80, 80, 100, [90, 200, 120]),
    part("face", 80, 100, 40, 20, [20, 30, 20]),
  ];
  const body = slimeBody();
  const images = new Map<string, Bitmap>(parts.map((p) => [p.path, p.bitmap]));
  return loadCharacter({ id: "slime", body, template: t, moves, images });
}

const base: MoveFile = {
  name: "m",
  kind: "action",
  fps: 30,
  length: 30,
  poses: [
    { at: 0, role: "ready" },
    { at: 20, role: "settle" },
  ],
};

const rotateAt = (baked: ReturnType<typeof bakeMove>, joint: number, f: number) =>
  baked.locals[f]?.[joint * CHANNELS + CH.rotate] ?? 0;

describe("curve keys", () => {
  it("plays linear, stepped, smooth and broken-tangent gaps", () => {
    const lin: CurveKey[] = [
      [0, 0],
      [10, 10],
    ];
    expect(keyValue(lin, 5)).toBeCloseTo(5);
    expect(keyValue(lin, -3)).toBe(0);
    expect(keyValue(lin, 30)).toBe(10);
    const step: CurveKey[] = [
      [0, 0, "step"],
      [10, 10],
    ];
    expect(keyValue(step, 9.9)).toBe(0);
    expect(keyValue(step, 10)).toBe(10);
    // Smooth keys ease out of a flat start and never overshoot a peak.
    const smooth: CurveKey[] = [
      [0, 0, "smooth"],
      [10, 10, "smooth"],
      [20, 0, "smooth"],
    ];
    expect(keyValue(smooth, 2)).toBeLessThan(2);
    for (let f = 0; f <= 20; f += 0.5) expect(keyValue(smooth, f)).toBeLessThanOrEqual(10 + 1e-9);
    // Broken tangents: leave flat, arrive steep.
    const broken: CurveKey[] = [
      [0, 0, 0, 0],
      [10, 10, 3, 0],
    ];
    expect(keyValue(broken, 2)).toBeLessThan(1);
    expect(keyValue(broken, 9)).toBeLessThan(10);
  });
});

describe("curves in moves (A6)", () => {
  it("adds fine curves on top of poses and follows the feel retiming", () => {
    const c = slime([]);
    const chest = c.built.joint("chest");
    const plain = bakeMove(c.poser, base);
    const curved = bakeMove(c.poser, {
      ...base,
      curves: { chest: { rotate: [[10, 15, "smooth"]] } },
    });
    expect(rotateAt(curved, chest, 10) - rotateAt(plain, chest, 10)).toBeCloseTo(15, 0);
    // Eases back to the poses around it.
    expect(rotateAt(curved, chest, 20) - rotateAt(plain, chest, 20)).toBeCloseTo(0, 3);
    // Faster feel: the key arrives earlier, with its pose.
    const fast = bakeMove(c.poser, {
      ...base,
      feel: { speed: 1 },
      curves: { chest: { rotate: [[10, 15]] } },
    });
    const fastPlain = bakeMove(c.poser, { ...base, feel: { speed: 1 } });
    expect(rotateAt(fast, chest, 5) - rotateAt(fastPlain, chest, 5)).toBeCloseTo(15, 0);
  });

  it("keys a follow on and off, copying or mirroring only the target's change", () => {
    const t = template("blob");
    const parts = [
      part("body", 60, 80, 80, 100, [90, 200, 120]),
      part("face", 80, 100, 40, 20, [20, 30, 20]),
    ];
    const body: BodyFile = {
      ...slimeBody(),
      follows: [
        { name: "pair", joints: ["head"], target: "chest", local: true, relative: true, mix: 0 },
      ],
    };
    const images = new Map<string, Bitmap>(parts.map((p) => [p.path, p.bitmap]));
    const c = loadCharacter({ id: "slime", body, template: t, moves: [], images });
    const head = c.built.joint("head");
    const turn = (follows?: MoveFile["follows"]) => {
      const move: MoveFile = {
        ...base,
        curves: { chest: { rotate: [[10, 20]] } },
        ...(follows ? { follows } : {}),
      };
      const rig = new Rig(c.built.rig);
      rig.pose();
      applyClip(rig, bakeMove(c.poser, move).clip, 10 / 30);
      rig.update(0, "off");
      return rig.local[head * CHANNELS + CH.rotate] ?? 0;
    };
    const off = turn();
    // Keyed on, the head adds the chest's 20° (not its drawn angle); keyed to -1 it turns back.
    expect(turn({ pair: [[0, 1]] }) - off).toBeCloseTo(20, 0);
    expect(turn({ pair: [[0, -1]] }) - off).toBeCloseTo(-20, 0);
  });

  it("adds layers over the whole move, weighted or muted", () => {
    const c = slime([]);
    const head = c.built.joint("head");
    const plain = bakeMove(c.poser, base);
    const layer = (weight: number, mute = false): MoveFile => ({
      ...base,
      layers: [
        {
          name: "breath",
          weight,
          mute,
          curves: {
            head: {
              rotate: [
                [0, 10],
                [30, 10],
              ],
            },
          },
        },
      ],
    });
    expect(rotateAt(bakeMove(c.poser, layer(1)), head, 25) - rotateAt(plain, head, 25)).toBeCloseTo(
      10,
    );
    expect(
      rotateAt(bakeMove(c.poser, layer(0.5)), head, 25) - rotateAt(plain, head, 25),
    ).toBeCloseTo(5);
    expect(
      rotateAt(bakeMove(c.poser, layer(1, true)), head, 25) - rotateAt(plain, head, 25),
    ).toBeCloseTo(0);
  });

  it("keys colours and draw order, and ships them", () => {
    const move: MoveFile = {
      ...base,
      name: "hit",
      kind: "reaction",
      colors: {
        "*": [
          [0, "#ffffff"],
          [3, "#ff4040", "step"],
          [8, "#ffffff"],
        ],
      },
      order: [{ at: 5, back: ["face"] }, { at: 15 }],
    };
    const c = slime([move]);
    const baked = bakeMove(c.poser, move);
    const rig = new Rig(c.built.rig);
    const face = c.built.piece("face");
    const body = c.built.piece("body");
    rig.pose();
    applyClip(rig, baked.clip, 5 / 30);
    expect(rig.pieceColor(body)[1]).toBeCloseTo(0x40 / 255, 2);
    expect(rig.order[0]).toBe(face);
    rig.pose();
    applyClip(rig, baked.clip, 16 / 30);
    expect(rig.order).toEqual([body, face]);
    expect(rig.pieceColor(body)[1]).toBeCloseTo(1);

    const shipped = bakeCharacter(c).rig;
    expect(shipped.moves.hit?.colors?.body).toBeDefined();
    expect(shipped.moves.hit?.order?.v[1]).toEqual(["face", "body"]);
    const loaded = loadShippedRig({ ...shipped, atlas: { ...shipped.atlas, image: "" } });
    const clip = loaded.data.clip("hit");
    const out = [0, 0, 0, 0];
    expect(
      clip &&
        sample(
          clip.pieces.get(body)?.color ?? {
            n: 4,
            times: new Float64Array(),
            values: new Float64Array(),
            curves: [],
          },
          7 / 30,
          out,
        ),
    ).toBe(true);
    // The held key stays red until just before the next key.
    expect(out[1]).toBeCloseTo(0x40 / 255, 2);
  });

  it("stretches curve, colour and order keys and beats when a pose is retimed", () => {
    const move: MoveFile = {
      ...base,
      poses: [
        { at: 0, role: "ready" },
        { at: 10, role: "contact" },
        { at: 20, role: "settle" },
      ],
      curves: {
        chest: {
          rotate: [
            [5, 3],
            [15, 2, "step"],
          ],
        },
      },
      colors: { "*": [[10, "#ff0000"]] },
      order: [{ at: 15, front: ["face"] }],
      beats: [{ at: 10, moment: "hit" }],
    };
    const r = retimePose(move, 1, 6);
    expect(r.poses[1]?.at).toBe(6);
    expect(r.curves?.chest?.rotate).toEqual([
      [3, 3],
      [13, 2, "step"],
    ]);
    expect(r.colors?.["*"]?.[0]?.[0]).toBe(6);
    expect(r.order?.[0]?.at).toBe(13);
    expect(r.beats?.[0]?.at).toBe(6);
  });

  it("orders tint masks with their piece", () => {
    expect(orderFor({ at: 0, front: ["a"] }, ["a", "a.tint", "b"])).toEqual([2, 0, 1]);
    expect(orderFor({ at: 0, above: { b: "a" } }, ["a", "a.tint", "b", "c"])).toEqual([0, 1, 2, 3]);
    expect(orderFor({ at: 0 }, ["a"])).toBeNull();
  });

  it("plays additive moves over the base track in game", () => {
    const breathe: MoveFile = {
      name: "breathe",
      kind: "loop",
      additive: true,
      length: 40,
      poses: [
        { at: 0, role: "ready" },
        { at: 20, chest: { turn: 8 } },
      ],
    };
    const idle: MoveFile = { ...base, name: "idle", kind: "loop" };
    const c = slime([idle, breathe]);
    const shipped = bakeCharacter(c).rig;
    expect(shipped.moves.breathe?.additive).toBe(true);
    const live = new LiveRig({ ...shipped, atlas: { ...shipped.atlas, image: "" } });
    live.play("idle");
    live.play("breathe");
    live.update(20 / 30);
    const chest = live.rig.data.joints.findIndex((j) => j.name === "chest");
    // Base track still plays idle; breathe adds its turn on top.
    expect(live.rig.local[chest * CHANNELS + CH.rotate]).not.toBeCloseTo(
      live.rig.setup(chest, CH.rotate),
      1,
    );
  });

  it("measures hand keying like the reference's skill_04 (median 3 f, mostly linear)", () => {
    // A master keys the arm every 2–3 frames, linear with a few holds.
    const keys: CurveKey[] = [];
    for (let f = 0, i = 0; f <= 40; f += i % 2 ? 2 : 3, i++) {
      keys.push(i % 8 === 7 ? [f, (i % 3) * 5, "step"] : [f, (i % 3) * 5]);
    }
    const m = measureMove({
      ...base,
      length: 40,
      poses: [
        { at: 0, role: "ready" },
        { at: 9, role: "contact", spacing: "linear", "hand.r": { rotate: 20 } },
        { at: 40, role: "settle", spacing: "linear" },
      ],
      curves: { "elbow.r": { rotate: keys }, "shoulder.r": { rotate: keys } },
    });
    expect(m.medianGap).toBeLessThanOrEqual(3);
    expect(m.curves.linear).toBeGreaterThan(0.7);
    expect(m.curves.stepped).toBeGreaterThan(0.05);
    expect(m.keysPerSecond).toBeGreaterThan(20);
  });
});

describe("weight painting (A6)", () => {
  const mesh: BodyMesh = {
    vertices: [0, 0, 10, 0, 20, 0, 0, 10, 10, 10, 20, 10],
    triangles: [0, 1, 3, 1, 4, 3, 1, 2, 4, 2, 5, 4],
    hull: 6,
    weights: [
      [["a", 1]],
      [
        ["a", 0.5],
        ["b", 0.5],
      ],
      [["b", 1]],
      [["a", 1]],
      [
        ["a", 0.5],
        ["b", 0.5],
      ],
      [["b", 1]],
    ],
  };
  it("adds and removes a joint's pull, normalized, and marks the mesh painted", () => {
    const added = paintWeights(mesh, "b", { at: [10, 5], radius: 8, strength: 0.6, mode: "add" });
    expect(added.mesh.painted).toBe(true);
    expect(added.changed).toBe(2);
    expect(weightOf(added.mesh, 1, "b")).toBeGreaterThan(0.5);
    for (const w of added.mesh.weights) {
      expect(w.reduce((s, [, x]) => s + x, 0)).toBeCloseTo(1, 3);
      expect(w.length).toBeLessThanOrEqual(4);
    }
    const removed = paintWeights(mesh, "b", {
      at: [10, 5],
      radius: 8,
      strength: 1,
      mode: "remove",
    });
    expect(weightOf(removed.mesh, 1, "b")).toBeLessThan(0.5);
    // A lone joint can't be painted away.
    const lone = paintWeights(mesh, "a", { at: [0, 0], radius: 3, strength: 1, mode: "remove" });
    expect(weightOf(lone.mesh, 0, "a")).toBe(1);
  });
  it("smooths towards the neighbours", () => {
    const s = paintWeights(mesh, "a", { at: [0, 0], radius: 3, strength: 1, mode: "smooth" });
    expect(weightOf(s.mesh, 0, "b")).toBeGreaterThan(0);
  });
});
