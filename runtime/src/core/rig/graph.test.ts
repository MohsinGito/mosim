import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { chainsOf, extremeFrames, motionOf, renderGraph } from "./graph";
import { type BodyFile, loadCharacter, type Template } from "./index";
import { keyValue } from "./keys";
import { lagChains } from "./lag";
import type { MoveFile } from "./move";

const here = dirname(fileURLToPath(import.meta.url));
const template = (id: string) =>
  JSON.parse(
    readFileSync(join(here, "../../../../crates/engine/library/templates", `${id}.json`), "utf8"),
  ) as Template;

/** A post with a head and a three-joint tail: root > hip > (head, tail1 > tail2 > tail3). */
const body: BodyFile = {
  template: "prop",
  canvas: [200, 200],
  origin: [100, 190],
  joints: [
    { name: "root", at: [100, 190] },
    { name: "hip", at: [100, 120], parent: "root" },
    { name: "head", at: [120, 100], parent: "hip" },
    { name: "tail1", at: [80, 120], parent: "hip" },
    { name: "tail2", at: [60, 120], parent: "tail1" },
    { name: "tail3", at: [40, 120], parent: "tail2" },
  ],
  pieces: [],
} as unknown as BodyFile;

const snap: MoveFile = {
  name: "snap",
  kind: "action",
  fps: 30,
  length: 40,
  poses: [
    { at: 0, role: "ready" },
    { at: 6, spacing: "snap", tail1: { rotate: 30 } },
    { at: 22, spacing: "smooth", tail1: { rotate: 0 } },
  ],
};
const sway: MoveFile = {
  name: "sway",
  kind: "loop",
  fps: 30,
  length: 60,
  poses: [{ at: 0, role: "ready" }],
  layers: [
    {
      name: "base",
      curves: {
        tail1: {
          rotate: [
            [0, -10, "smooth"],
            [30, 10, "smooth"],
            [60, -10, "smooth"],
          ],
        },
      },
    },
  ],
};

const character = (moves: MoveFile[]) =>
  loadCharacter({ id: "post", body, template: template("prop"), moves, images: new Map() });

describe("motion graphs", () => {
  it("finds chains by shape and the frames where motion turns", () => {
    const m = motionOf(character([snap]), "snap");
    const chains = chainsOf(m);
    const names = chains.map((c) => c.joints.map((j) => m.joints[j]?.name).join(">"));
    expect(names).toContain("tail1>tail2>tail3");
    const ex = extremeFrames(m);
    expect(ex[0]).toBe(0);
    expect(ex.some((f) => Math.abs(f - 6) <= 2)).toBe(true);
  });

  it("draws ours beside another move", () => {
    const c = character([snap, sway]);
    const r = renderGraph({ character: c, move: "snap" }, { character: c, move: "sway" }, [
      ["1", "tail1"],
    ]);
    expect(r.image.width).toBeGreaterThan(0);
    expect(r.lines.some((l) => l.startsWith("pair: ours 1 beside theirs 1"))).toBe(true);
  });
});

describe("lag", () => {
  it("makes each joint after the base trail, overshoot and settle", () => {
    const [r] = lagChains(character([snap]), "snap", ["tail1"], { delay: 3, overshoot: 0.4 });
    expect(r?.layer).toBe("lag:tail1");
    const keys = r?.curves.tail2?.rotate ?? [];
    expect(keys.length).toBeGreaterThan(2);
    // Trails the snap up (negative), then swings past (positive).
    expect(keyValue(keys, 3)).toBeLessThan(-1);
    expect(Math.max(...keys.map((k) => k[1]))).toBeGreaterThan(1);
    expect(r?.curves.tail3).toBeDefined();
  });

  it("ends a loop where it starts and replaces its own layer", () => {
    const c = character([sway]);
    const [r] = lagChains(c, "sway", ["tail1"]);
    const keys = r?.curves.tail2?.rotate ?? [];
    expect(keys[0]?.[1]).toBeCloseTo(keys[keys.length - 1]?.[1] ?? 99, 5);
    const again = character([
      { ...sway, layers: [...(sway.layers ?? []), { name: "lag:tail1", curves: r?.curves ?? {} }] },
    ]);
    const [r2] = lagChains(again, "sway", ["tail1"]);
    expect(r2?.curves.tail2?.rotate).toEqual(keys);
  });
});
