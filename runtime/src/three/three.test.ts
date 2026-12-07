import type { Mesh, MeshStandardMaterial, Object3D } from "three";
import { Group, PerspectiveCamera, Scene } from "three";
import { describe, expect, it } from "vitest";
import { contentFromFiles } from "../core/content";
import type { Json } from "../core/json";
import { MosimRuntime } from "../core/runtime";
import { transformOps } from "./editor";
import { FeelPlayer } from "./feel";
import { MosimThree } from "./game";
import { Loop } from "./loop";
import { data, findByOrigin } from "./world";

const files: Record<string, Json> = {
  "kit/tokens.json": { color: { flame: "#FF9A3C" } },
  "actors/chest.actor.json": {
    id: "chest",
    kind: "actor",
    props: { tier: { type: "number", default: 1 } },
    root: {
      name: "Chest",
      type: "group",
      children: [
        { name: "Body", type: "mesh", primitive: "box", material: { color: "flame" } },
        {
          name: "Lid",
          bind: "lid",
          type: "mesh",
          primitive: "box",
          transform: { pos: [0, 0.6, 0] },
        },
      ],
    },
  },
  "kit/components/badge.actor.json": {
    id: "badge",
    kind: "component",
    root: { name: "Badge", type: "shape", shape: "circle", fill: "#ffffff", size: [1, 1] },
  },
  "scenes/arena.scene.json": {
    id: "arena",
    kind: "scene",
    dim: "3d",
    camera: { type: "camera", fov: 60, bg: "#101820", transform: { pos: [0, 5, 10] } },
    root: {
      type: "group",
      children: [
        {
          name: "Floor",
          type: "mesh",
          primitive: "plane",
          transform: { pos: [1, 2, 3], rot: [-90, 0, 0], scale: 20 },
        },
        {
          name: "Sign",
          type: "shape",
          shape: "rect",
          fill: "flame",
          transform: { pos: [4, 5], rot: 45 },
        },
        { name: "Chest", actor: "chest", transform: { pos: [2, 0, -1] }, props: { tier: 2 } },
        { name: "Badge", actor: "kit/badge" },
        { name: "Sun", type: "light", light: "directional", intensity: 3 },
        { name: "Hidden", type: "group", visible: false },
      ],
    },
  },
};

function setup() {
  const runtime = new MosimRuntime(contentFromFiles(structuredClone(files)), {
    dev: false,
    mode: { mode: "off" },
  });
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const m = new MosimThree(runtime, { scene, camera });
  return { m, runtime, scene, camera };
}

const deg = (r: number) => Math.round((r * 180) / Math.PI);

describe("three adapter: scenes", () => {
  it("builds a scene file into the THREE.Scene with transforms", () => {
    const { m, scene, camera } = setup();
    const h = m.scene.load("arena");
    expect(h.root.parent).toBe(scene);
    const floor = h.get("Floor") as Object3D;
    expect(floor.position.toArray()).toEqual([1, 2, 3]);
    expect(deg(floor.rotation.x)).toBe(-90);
    expect(floor.scale.toArray()).toEqual([20, 20, 20]);
    const sign = h.get("sign") as Object3D;
    expect(sign.position.toArray()).toEqual([4, 5, 0]);
    expect(deg(sign.rotation.z)).toBe(45);
    expect(h.get("Hidden")?.visible).toBe(false);
    // Camera and background from the file.
    expect(camera.position.toArray()).toEqual([0, 5, 10]);
    expect(camera.fov).toBe(60);
    expect(scene.background).toBeTruthy();
  });

  it("builds actor refs (incl. kit/) with origins and bind lookups", () => {
    const { m } = setup();
    const h = m.scene.load("arena");
    const chest = h.get("Chest") as Object3D;
    expect(data(chest).mosimOrigin).toEqual({
      file: "scenes/arena.scene.json",
      pointer: "/root/children/2",
    });
    const inner = chest.children.find((c) => data(c).mosimName === "Chest") as Object3D;
    expect(data(inner).mosimOrigin).toEqual({
      file: "actors/chest.actor.json",
      pointer: "/root",
    });
    const lid = h.get("lid") as Object3D;
    expect(data(lid).mosimBind).toBe("lid");
    expect(data(lid).mosimOrigin?.pointer).toBe("/root/children/1");
    expect(lid.position.y).toBeCloseTo(0.6);
    const body = h.get("Body") as Object3D;
    const mesh = body.children[0] as Mesh;
    expect(data(mesh).mosimVisual).toBe(true);
    expect((mesh.material as MeshStandardMaterial).color.getHex()).toBe(0xff9a3c);
    const badge = h.get("Badge") as Object3D;
    expect(data(badge.children[0] as Object3D).mosimOrigin?.file).toBe(
      "kit/components/badge.actor.json",
    );
    expect(findByOrigin(h.root, "scenes/arena.scene.json", "/root/children/0")).toBe(
      h.get("Floor"),
    );
  });

  it("rebuilds the loaded scene when its file is patched", () => {
    const { m, runtime } = setup();
    const h = m.scene.load("arena");
    let rebuilt = 0;
    m.onRebuild(() => rebuilt++);
    runtime.patch("scenes/arena.scene.json", [
      { op: "replace", path: "/root/children/0/transform/pos", value: [7, 8, 9] },
    ]);
    expect(rebuilt).toBe(1);
    expect(h.get("Floor")?.position.toArray()).toEqual([7, 8, 9]);
    // Quiet patches (the editor already moved the object) don't rebuild.
    const floor = h.get("Floor");
    m.quietly(() =>
      runtime.patch("scenes/arena.scene.json", [
        { op: "replace", path: "/root/children/0/transform/pos", value: [0, 0, 0] },
      ]),
    );
    expect(rebuilt).toBe(1);
    expect(h.get("Floor")).toBe(floor);
  });

  it("builds actors as instances and rebuilds them in place", () => {
    const { m, runtime } = setup();
    const chest = m.actor("chest", { tier: 3 });
    expect(data(chest).mosimActor).toBe("chest");
    const holder = new Group();
    holder.add(chest);
    chest.position.set(5, 0, 0);
    runtime.patch("actors/chest.actor.json", [
      { op: "replace", path: "/root/children/1/transform/pos", value: [0, 2, 0] },
    ]);
    expect(chest.parent).toBe(holder);
    expect(chest.position.x).toBe(5);
    const lid = chest.getObjectByName("Lid") as Object3D;
    expect(lid.position.y).toBe(2);
  });
});

describe("three adapter: loop and feel", () => {
  it("pauses, steps, scales and slows game time", () => {
    const loop = new Loop();
    expect(loop.tick(0.016)).toBeCloseTo(0.016);
    loop.pause();
    expect(loop.tick(0.016)).toBe(0);
    loop.step();
    expect(loop.tick(0.016)).toBeCloseTo(1 / 60);
    loop.resume();
    loop.timescale(0.5);
    expect(loop.tick(0.02)).toBeCloseTo(0.01);
    loop.timescale(1);
    loop.slow(0, 50);
    expect(loop.tick(0.02)).toBe(0);
    loop.tick(0.04);
    expect(loop.tick(0.02)).toBeCloseTo(0.02);
  });

  it("game update drives the clock and returns game time", () => {
    const { m } = setup();
    expect(m.update(0.016)).toBeCloseTo(0.016);
    expect(m.loop.driver).toBe("game");
  });

  it("plays squash and punch on a bound node and restores it", () => {
    const { m } = setup();
    const chest = m.actor("chest");
    const lid = chest.getObjectByName("Lid") as Object3D;
    const feel = new FeelPlayer(m.world, {
      camera: () => new PerspectiveCamera(),
      canvas: () => undefined,
      overlay: () => undefined,
      world: () => undefined,
      sound: () => {},
    });
    feel.play(
      {
        id: "chest.open",
        target: "at",
        layers: [
          { t: 0, type: "squash", target: "lid", amount: 0.2, duration: 100 },
          { t: 0, type: "punch", target: "lid", offset: [0, -50], duration: 100 },
        ],
      },
      { at: chest },
    );
    m.update(0.05);
    expect(lid.scale.x).toBeGreaterThan(1.1);
    expect(lid.position.y).toBeGreaterThan(0.6);
    m.update(0.06);
    expect(lid.scale.toArray()).toEqual([1, 1, 1]);
    expect(lid.position.y).toBeCloseTo(0.6);
  });
});

describe("three editor", () => {
  it("makes transform ops for the dragged part", () => {
    const o = new Group();
    o.position.set(1.23456, 2, -3);
    o.rotation.set(0, Math.PI / 2, 0);
    o.scale.set(2, 2, 2);
    expect(transformOps(o, "/root/children/0", { transform: { pos: [0, 0, 0] } }, "pos")).toEqual([
      { op: "add", path: "/root/children/0/transform/pos", value: [1.235, 2, -3] },
    ]);
    expect(transformOps(o, "/root", {}, "rot")).toEqual([
      { op: "add", path: "/root/transform", value: {} },
      { op: "add", path: "/root/transform/rot", value: [0, 90, 0] },
    ]);
    expect(transformOps(o, "/root", { transform: {} }, "scale")).toEqual([
      { op: "add", path: "/root/transform/scale", value: 2 },
    ]);
  });
});
