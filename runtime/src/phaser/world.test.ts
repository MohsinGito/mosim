import { describe, expect, it, vi } from "vitest";
import { mergeInstance, resolveValue, revertOps, setOverrideOps } from "../core/actorOverrides";
import { contentFromFiles } from "../core/content";
import type { JsonObject } from "../core/json";
import { MosimRuntime } from "../core/runtime";

// A small stand-in for Phaser's game objects: enough of the display list, transform and data.
class FakeGO {
  type = "GameObject";
  x = 0;
  y = 0;
  angle = 0;
  scaleX = 1;
  scaleY = 1;
  alpha = 1;
  visible = true;
  depth = 0;
  name = "";
  active = true;
  parentContainer: FakeContainer | null = null;
  private store = new Map<string, unknown>();
  data = {
    getAll: () => Object.fromEntries(this.store),
    remove: (k: string) => this.store.delete(k),
  };
  setPosition(x: number, y: number) {
    this.x = x;
    this.y = y;
    return this;
  }
  setAngle(a: number) {
    this.angle = a;
    return this;
  }
  setScale(x: number, y = x) {
    this.scaleX = x;
    this.scaleY = y;
    return this;
  }
  setAlpha(a: number) {
    this.alpha = a;
    return this;
  }
  setVisible(v: boolean) {
    this.visible = v;
    return this;
  }
  setDepth(d: number) {
    this.depth = d;
    return this;
  }
  setName(n: string) {
    this.name = n;
    return this;
  }
  setOrigin() {
    return this;
  }
  setData(k: string, v: unknown) {
    this.store.set(k, v);
    return this;
  }
  getData(k: string) {
    return this.store.get(k);
  }
  once() {
    return this;
  }
  on() {
    return this;
  }
  destroy() {
    this.active = false;
    this.parentContainer?.remove(this);
  }
  getBounds() {
    return { x: this.x - 8, y: this.y - 8, width: 16, height: 16 };
  }
}

class FakeContainer extends FakeGO {
  override type = "Container";
  list: FakeGO[] = [];
  add(c: FakeGO | FakeGO[]) {
    for (const go of Array.isArray(c) ? c : [c]) {
      go.parentContainer = this;
      this.list.push(go);
    }
    return this;
  }
  addAt(c: FakeGO, i: number) {
    c.parentContainer = this;
    this.list.splice(i, 0, c);
    return this;
  }
  remove(c: FakeGO) {
    this.list = this.list.filter((x) => x !== c);
    c.parentContainer = null;
    return this;
  }
  removeAll(destroy: boolean) {
    for (const c of [...this.list]) {
      this.remove(c);
      if (destroy) c.destroy();
    }
    return this;
  }
  getIndex(c: FakeGO) {
    return this.list.indexOf(c);
  }
  sort() {
    return this;
  }
  setSize() {
    return this;
  }
  override destroy() {
    for (const c of [...this.list]) c.destroy();
    super.destroy();
  }
}

class FakeImage extends FakeGO {
  override type = "Image";
  texture = { key: "" };
  frame = { name: "__BASE", realWidth: 16, realHeight: 16 };
  tint: number | undefined;
  constructor(key: string) {
    super();
    this.texture.key = key;
  }
  setTexture(key: string) {
    this.texture.key = key;
    return this;
  }
  setTint(t: number) {
    this.tint = t;
    return this;
  }
  clearTint() {
    this.tint = undefined;
    return this;
  }
  setFlip() {
    return this;
  }
}

class FakeText extends FakeGO {
  override type = "Text";
  text = "";
  setText(t: string) {
    this.text = t;
    return this;
  }
  setStyle() {
    return this;
  }
  setLineSpacing() {
    return this;
  }
}

vi.mock("phaser", () => ({
  default: {
    GameObjects: { Text: FakeText, Image: FakeImage, NineSlice: class {}, Graphics: class {} },
    Animations: { Events: {} },
  },
}));
vi.mock("./rig", () => ({ RigSprite: class {} }));

const { buildActor, loadScene, reconcileTree, ApplyLog } = await import("./world");

function fakeScene() {
  const children: FakeGO[] = [];
  const track = <T extends FakeGO>(go: T) => {
    children.push(go);
    return go;
  };
  return {
    children,
    add: {
      container: (x: number, y: number) => track(new FakeContainer().setPosition(x, y)),
      image: (x: number, y: number, key: string) => track(new FakeImage(key).setPosition(x, y)),
      text: (x: number, y: number, t: string) => track(new FakeText().setText(t).setPosition(x, y)),
    },
    textures: { exists: () => true },
    cameras: { main: { setBackgroundColor() {}, setZoom() {}, centerOn() {} } },
    scale: { width: 720, height: 1280, on() {}, off() {} },
  };
}

const hero = (pos: [number, number], tint?: string): JsonObject => ({
  id: "hero",
  kind: "actor",
  root: {
    name: "Hero",
    type: "group",
    transform: { pos },
    children: [{ name: "Body", type: "sprite", image: "hero.png", ...(tint ? { tint } : {}) }],
  },
});

function setup(files: Record<string, JsonObject>) {
  const runtime = new MosimRuntime(contentFromFiles(files), { dev: false, mode: { mode: "off" } });
  const scene = fakeScene();
  const assets = {
    texture: (_s: unknown, path: string) => ({ key: path }),
    sheet: () => undefined,
    audio: () => true,
  };
  const ctx = (log?: InstanceType<typeof ApplyLog>) =>
    ({ scene, runtime, assets, ...(log ? { log } : {}) }) as never;
  return { runtime, scene, ctx };
}

describe("world", () => {
  it("returns a one-part actor as its own Phaser object, at x, y", () => {
    const { runtime, ctx } = setup({
      "actors/coin.actor.json": {
        id: "coin",
        kind: "actor",
        root: { name: "Coin", type: "sprite", image: "coin.png", transform: { pos: [2, 0] } },
      },
    });
    const coin = buildActor(ctx(), "coin", {}, [100, 50]) as unknown as FakeImage;
    expect(coin.type).toBe("Image");
    expect(coin.texture.key).toBe("coin.png");
    expect([coin.x, coin.y]).toEqual([102, 50]);

    // The game moves it; a content edit to its root offset moves it by the difference only.
    coin.setPosition(300, 50);
    runtime.reload({
      "actors/coin.actor.json": {
        id: "coin",
        kind: "actor",
        root: { name: "Coin", type: "sprite", image: "gem.png", transform: { pos: [12, 0] } },
      },
    });
    const log = new ApplyLog();
    const same = reconcileTree(ctx(log), coin as never, new Set(["actors/coin.actor.json"]));
    expect(same).toBe(coin);
    expect(coin.texture.key).toBe("gem.png");
    expect(coin.x).toBe(310);
    expect(log.level).toBe("now");

    // Gaining parts can't keep the object: the scene restarts.
    runtime.reload({
      "actors/coin.actor.json": {
        id: "coin",
        kind: "actor",
        root: { name: "Coin", type: "sprite", image: "gem.png", children: [{ type: "text" }] },
      },
    });
    const log2 = new ApplyLog();
    reconcileTree(ctx(log2), coin as never, new Set(["actors/coin.actor.json"]));
    expect(log2.level).toBe("restart");
  });

  it("updates 3 instances in place and rebuilds into the same objects", () => {
    const scene = {
      id: "level",
      root: {
        name: "Level",
        type: "group",
        children: [0, 1, 2].map((i) => ({
          name: `Hero${i}`,
          actor: "hero",
          override: ["pos"],
          transform: { pos: [i * 100, 0] },
        })),
      },
    };
    const { runtime, ctx } = setup({
      "actors/hero.actor.json": hero([0, 0]),
      "scenes/level.scene.json": scene,
    });
    const handle = loadScene(ctx(), "level");
    const root = handle.root as unknown as FakeContainer;
    const instances = [...root.list] as FakeContainer[];
    const inners = instances.map((h) => h.list[0] as FakeContainer);
    expect(instances.map((h) => h.x)).toEqual([0, 100, 200]);
    instances[0]?.setData("game:hp", 3);

    // A new look on the actor: every instance shows it, same objects.
    runtime.reload({ "actors/hero.actor.json": hero([0, 0], "#ff0000") });
    const log = new ApplyLog();
    handle.reconcile(ctx(log), new Set(["actors/hero.actor.json"]));
    expect(root.list).toEqual(instances);
    expect(instances.map((h) => h.list[0])).toEqual(inners);
    const body = (c: FakeContainer) => c.list[0] as FakeContainer;
    const tints = inners.map(
      (c) => (body(c).list.find((g) => g.type === "Image") as FakeImage).tint,
    );
    expect(tints).toEqual([0xff0000, 0xff0000, 0xff0000]);
    expect(log.count).toBeGreaterThanOrEqual(3);

    // A new child list rebuilds the actor's root into the same holder.
    const more = hero([0, 0]);
    (more.root as JsonObject).children = [
      { name: "Body", type: "sprite", image: "hero.png" },
      { name: "Hat", type: "sprite", image: "hat.png" },
    ];
    runtime.reload({ "actors/hero.actor.json": more });
    const log2 = new ApplyLog();
    handle.reconcile(ctx(log2), new Set(["actors/hero.actor.json"]));
    expect(log2.level).toBe("rebuild");
    expect(instances.map((h) => h.list[0])).toEqual(inners);
    expect(inners.every((c) => c.list.length === 2 && c.active)).toBe(true);

    // The actor's root moves: instances that don't override `pos`… all do here, so none move.
    runtime.reload({ "actors/hero.actor.json": hero([5, 5]) });
    handle.reconcile(ctx(), new Set(["actors/hero.actor.json"]));
    expect(instances.map((h) => h.x)).toEqual([0, 100, 200]);

    // A node added to the scene: the scene's root stays the same container.
    const four = structuredClone(scene) as JsonObject;
    ((four.root as JsonObject).children as JsonObject[]).push({ name: "Hero3", actor: "hero" });
    runtime.reload({ "scenes/level.scene.json": four });
    const log3 = new ApplyLog();
    handle.reconcile(ctx(log3), new Set(["scenes/level.scene.json"]));
    expect(handle.root).toBe(root as never);
    expect(root.list.length).toBe(4);
    expect(log3.level).toBe("rebuild");
  });

  it("an instance without its own pos follows the actor's", () => {
    const { runtime, ctx } = setup({
      "actors/hero.actor.json": hero([10, 20]),
      "scenes/s.scene.json": {
        id: "s",
        root: {
          type: "group",
          children: [{ actor: "hero", override: ["rot"], transform: { rot: 45 } }],
        },
      },
    });
    const handle = loadScene(ctx(), "s");
    const inst = (handle.root as unknown as FakeContainer).list[0] as FakeContainer;
    expect([inst.x, inst.y, inst.angle]).toEqual([10, 20, 45]);
    // The actor's root placement is on the instance, not repeated inside it.
    expect([(inst.list[0] as FakeContainer).x, (inst.list[0] as FakeContainer).angle]).toEqual([
      0, 0,
    ]);
    runtime.reload({ "actors/hero.actor.json": hero([30, 20]) });
    handle.reconcile(ctx(), new Set(["actors/hero.actor.json"]));
    expect([inst.x, inst.angle]).toEqual([30, 45]);
  });

  it("names an actor loop instead of building it", () => {
    const { runtime, ctx } = setup({
      "actors/a.actor.json": {
        id: "a",
        kind: "actor",
        root: { type: "group", children: [{ actor: "b" }] },
      },
      "actors/b.actor.json": {
        id: "b",
        kind: "actor",
        root: { type: "group", children: [{ actor: "a" }] },
      },
    });
    const warn = vi.spyOn(runtime, "warn");
    buildActor(ctx(), "a");
    expect(warn).toHaveBeenCalledWith("actors nest in a loop: a → b → a", { code: "actor.loop" });
  });
});

describe("actor overrides", () => {
  const root: JsonObject = {
    type: "sprite",
    image: "hero.png",
    tint: "blue",
    transform: { pos: [1, 2], rot: 10 },
  };
  const lookup = (ref: string) => (ref === "hero" ? root : undefined);

  it("walks instance → actor → default", () => {
    const inst: JsonObject = {
      actor: "hero",
      override: ["tint"],
      tint: "gold",
      transform: { pos: [9, 9] },
    };
    expect(resolveValue(inst, "tint", lookup)).toBe("gold");
    // Not in `override`: the actor's, even though the instance has a stale value.
    expect(resolveValue(inst, "pos", lookup)).toEqual([1, 2]);
    expect(resolveValue(inst, "scale", lookup)).toBeUndefined();
    // Before overrides, what the instance sets is its own.
    expect(resolveValue({ actor: "hero", transform: { pos: [9, 9] } }, "pos", lookup)).toEqual([
      9, 9,
    ]);

    const m = mergeInstance(inst, root, lookup);
    expect(m.outer.transform).toEqual({ pos: [1, 2], rot: 10 });
    expect(m.inner).toEqual({ type: "sprite", image: "hero.png", tint: "gold" });
  });

  it("makes set and revert one patch each", () => {
    const inst: JsonObject = { actor: "hero", transform: { pos: [9, 9] } };
    expect(setOverrideOps("/root/children/0", inst, "tint", "red")).toEqual([
      { op: "add", path: "/root/children/0/override", value: ["pos", "tint"] },
      { op: "add", path: "/root/children/0/tint", value: "red" },
    ]);
    const own: JsonObject = { actor: "hero", override: ["pos"], transform: { pos: [9, 9] } };
    expect(revertOps("/x", own, "pos")).toEqual([
      { op: "add", path: "/x/override", value: [] },
      { op: "remove", path: "/x/transform" },
    ]);
  });
});
