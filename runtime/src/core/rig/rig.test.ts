import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  applyClip,
  type BodyFile,
  bakeMove,
  buildBody,
  drawBounds,
  drawList,
  feelTiming,
  fromSpineJson,
  keysOf,
  type MoveFile,
  Poser,
  parseAtlas,
  Rig,
  type RigData,
  RigPlayer,
  sample1,
  scaleGoals,
  scaleMove,
  spaced,
  type Template,
} from "./index";

const here = dirname(fileURLToPath(import.meta.url));
const library = join(here, "../../../../crates/engine/library");
const template = (id: string) =>
  JSON.parse(readFileSync(join(library, "templates", `${id}.json`), "utf8")) as Template;
/** A humanoid placed from its template alone, 200 px tall (made by the Rust fit, `rig::fit`). */
const humanoid = () =>
  JSON.parse(readFileSync(join(here, "fixtures/humanoid.body.json"), "utf8")) as BodyFile;
const libraryMove = (t: string, name: string) =>
  JSON.parse(readFileSync(join(library, "moves", t, `${name}.move.json`), "utf8")) as MoveFile;

/** A two-joint arm on a root, with a reach (IK) target and one dangle. */
function arm(): RigData {
  const joint = (
    name: string,
    parent: number,
    x: number,
    y: number,
    rotate: number,
    length: number,
  ) => ({
    name,
    parent,
    x,
    y,
    rotate,
    scaleX: 1,
    scaleY: 1,
    shearX: 0,
    shearY: 0,
    length,
    inherit: "normal" as const,
    outfit: false,
  });
  return {
    name: "arm",
    fps: 30,
    joints: [
      joint("root", -1, 0, 0, 0, 0),
      joint("upper", 0, 0, 0, 0, 50),
      joint("lower", 1, 50, 0, 0, 40),
      joint("target", 0, 60, 30, 0, 0),
      joint("hair", 0, 0, 100, -90, 30),
    ],
    pieces: [],
    outfits: [
      { name: "default", looks: new Map(), joints: [], reaches: [], follows: [], dangles: [] },
    ],
    reaches: [
      {
        name: "ik",
        order: 0,
        joints: [1, 2],
        target: 3,
        mix: 1,
        bend: 1,
        softness: 0,
        compress: false,
        stretch: false,
        outfit: false,
      },
    ],
    follows: [],
    dangles: [
      {
        name: "hair",
        order: 1,
        joint: 4,
        x: 0,
        y: 0,
        rotate: 1,
        scaleX: 0,
        shearX: 0,
        limit: 5000,
        fps: 60,
        inertia: 0.5,
        strength: 100,
        damping: 0.85,
        mass: 1,
        wind: 0,
        gravity: 0,
        mix: 1,
        outfit: false,
      },
    ],
    clipNames: [],
    clip: () => null,
    referenceScale: 100,
  };
}

describe("curves", () => {
  it("samples linear, stepped and bezier keys", () => {
    const k = keysOf(1, [
      { t: 0, v: [0], c: 0 },
      { t: 1, v: [10], c: 1 },
      { t: 2, v: [20], c: [1.5, 20, 1.5, 30] },
      { t: 3, v: [30] },
    ]);
    expect(sample1(k, 0.5)).toBeCloseTo(5);
    expect(sample1(k, 1.5)).toBe(10);
    expect(sample1(k, 2.5)).toBeGreaterThan(25);
    expect(sample1(k, 9)).toBe(30);
    expect(sample1(k, -1)).toBe(0);
  });

  it("spaces gaps: snap arrives early, hold waits, smooth is an S", () => {
    expect(spaced("snap", 0.3)).toBeGreaterThan(0.6);
    expect(spaced("hold", 0.99)).toBe(0);
    expect(spaced("smooth", 0.5)).toBeCloseTo(0.5, 2);
    expect(spaced("smooth", 0.1)).toBeLessThan(0.1);
  });
});

describe("spine parity (checked against the official runtime on the reference rigs)", () => {
  const spine = (extra: Record<string, unknown>) => ({
    bones: [
      { name: "root" },
      { name: "hand", parent: "root", x: 10, length: 10 },
      { name: "prop", parent: "root", length: 10 },
    ],
    slots: [
      { name: "face", bone: "root", attachment: "open" },
      { name: "held", bone: "prop" },
    ],
    skins: [
      { name: "default", attachments: { face: { open: { width: 4, height: 4 } } } },
      { name: "faces", attachments: { face: { shut: { width: 4, height: 4 } } } },
      { name: "swordA", attachments: { held: { blade: { width: 4, height: 4 } } } },
      { name: "swordB", attachments: { held: { blade: { width: 6, height: 4 } } } },
    ],
    ...extra,
  });

  it("holds the setup value before a track's first key", () => {
    const data = fromSpineJson(
      spine({ animations: { late: { bones: { hand: { rotate: [{ time: 1, value: 90 }] } } } } }),
    );
    const rig = new Rig(data);
    rig.pose();
    applyClip(rig, data.clip("late") as NonNullable<ReturnType<typeof data.clip>>, 0.5);
    rig.update(0, "off");
    expect(rig.angle(1)).toBeCloseTo(0);
  });

  it("copies a mirrored target's reflection through shearY", () => {
    const data = fromSpineJson(
      spine({
        bones: [
          { name: "root" },
          { name: "hand", parent: "root", x: 10, scaleY: -1, length: 10 },
          { name: "prop", parent: "root", length: 10 },
        ],
        transform: [{ name: "grip", bones: ["prop"], target: "hand" }],
      }),
    );
    const rig = new Rig(data);
    rig.update(0, "off");
    const w = rig.world;
    // The prop takes the hand's matrix, mirror included (determinant -1).
    expect((w[12] ?? 0) * (w[15] ?? 0) - (w[13] ?? 0) * (w[14] ?? 0)).toBeCloseTo(-1);
  });

  it("switches keys on the frame Spine does (32-bit key times, one-% loop wrap)", () => {
    const data = fromSpineJson({
      bones: [{ name: "root" }, { name: "p", parent: "root" }],
      animations: {
        a: {
          bones: {
            p: {
              translate: [
                { time: 0, y: 0, curve: "stepped" },
                { time: 0.5, y: 10, curve: "stepped" },
                { time: 0.6, y: 20, curve: "stepped" },
                { time: 1.2333333, y: 20 },
              ],
            },
          },
        },
      },
    });
    const rig = new Rig(data);
    const player = new RigPlayer(rig);
    player.play("a", { loop: true, mix: 0 });
    const ys: number[] = [];
    for (let i = 1; i <= 37; i++) {
      player.update(1 / 60);
      ys.push(rig.local[1 * 7 + 1] ?? 0);
    }
    // 30 × 1/60 s is 0.49999999999999994: still the first key; 36 frames sit just under 0.6 (f32).
    expect([ys[28], ys[29], ys[30], ys[35], ys[36]]).toEqual([0, 0, 10, 10, 20]);
  });
});

describe("spine parity: physics (numbers measured from the official runtime, doc 19a)", () => {
  type Keys = Record<string, unknown[]>;
  /** root → p (moved by keys) → c (100 long, one physics constraint), like the oracle's rig. */
  const rigWith = (
    phys: Record<string, unknown>,
    keys: Keys,
    extra: Record<string, unknown> = {},
  ) =>
    fromSpineJson({
      skeleton: { spine: "4.2.28", referenceScale: 100 },
      bones: [
        { name: "root" },
        { name: "p", parent: "root", length: 50 },
        { name: "c", parent: "p", length: 100, ...extra },
      ],
      physics: [
        {
          name: "c",
          bone: "c",
          rotate: 1,
          inertia: 0.5,
          strength: 100,
          damping: 0.85,
          mass: 1,
          fps: 60,
          limit: 5000,
          ...phys,
        },
      ],
      animations: {
        a: {
          bones: { p: keys },
          ...(phys.mixKeys ? { physics: { c: { mix: phys.mixKeys } } } : {}),
        },
      },
    });
  /** Plays `a` from the setup pose; per frame: c's world angle, x, y. */
  const run = (data: RigData, hz: number, frames: number) => {
    const rig = new Rig(data);
    const player = new RigPlayer(rig);
    player.play("a", { loop: true, mix: 0 });
    rig.update(0, "reset");
    const c = 2;
    const out: [number, number, number][] = [];
    for (let i = 0; i < frames; i++) {
      player.update(1 / hz);
      out.push([rig.angle(c), ...rig.origin(c)]);
    }
    return out;
  };
  const near = (got: [number, number, number][], want: number[][], from = 0) => {
    for (const [i, w] of want.entries()) {
      for (const [k, v] of w.entries()) expect(got[from + i]?.[k] ?? Number.NaN).toBeCloseTo(v, 2);
    }
  };
  const wave = {
    translate: [
      { time: 0, x: 0, y: 0 },
      { time: 0.125, x: 20, y: 30 },
      { time: 0.25, x: 0, y: 0 },
      { time: 0.375, x: -20, y: -30 },
      { time: 0.5, x: 0, y: 0 },
    ],
    rotate: [
      { time: 0, value: 0 },
      { time: 0.2, value: 40 },
      { time: 0.4, value: -30 },
      { time: 0.6, value: 0 },
    ],
  };

  it("moves the origin and turns about the drawn origin, with wind and gravity", () => {
    const data = rigWith({ x: 0.5, y: 0.7, rotate: 0.5, gravity: 10, wind: -30 }, wave, { x: 50 });
    const got = run(data, 60, 90);
    near(got, [[18.4562, 41.54, 32.626]], 45);
    near(
      got,
      [
        [20.3375, 34.884, 20.964],
        [18.4344, 33.989, 15.946],
        [16.2001, 32.634, 10.29],
        [13.5882, 30.816, 4.018],
      ],
      86,
    );
  });
});

describe("pose", () => {
  it("reaches a target with two joints and keeps the bend side", () => {
    const rig = new Rig(arm());
    rig.update();
    const [ex, ey] = rig.tip(2);
    expect(Math.hypot(ex - 60, ey - 30)).toBeLessThan(0.01);
    const [mx, my] = rig.origin(2);
    // bend 1: the middle joint sits clockwise of the line to the target.
    expect(60 * my - 30 * mx).toBeLessThan(0);
  });

  it("dangles are deterministic and settle back to the pose", () => {
    const run = () => {
      const rig = new Rig(arm());
      rig.update(0);
      for (let i = 0; i < 30; i++) {
        rig.x = Math.sin(i / 4) * 40;
        rig.update(1 / 60);
      }
      const moved = rig.angle(4);
      rig.x = 0;
      for (let i = 0; i < 240; i++) rig.update(1 / 60);
      return { moved, settled: rig.angle(4) };
    };
    const a = run();
    const b = run();
    expect(a).toEqual(b);
    expect(Math.abs(a.moved + 90)).toBeGreaterThan(1);
    expect(Math.abs(a.settled + 90)).toBeLessThan(0.5);
  });
});

/** A humanoid body from the template alone (no art), 200 px tall. */
function plainBody(): BodyFile {
  return {
    ...humanoid(),
    pieces: [],
  };
}

describe("body, solver and moves", () => {
  const t = template("humanoid");

  it("builds a body whose stance is its setup pose", () => {
    const built = buildBody(plainBody());
    expect(built.height).toBeGreaterThan(190);
    expect(built.joint("hand.r")).toBeGreaterThan(0);
    const drawn = buildBody({ ...plainBody(), stance: {} });
    const knee = built.joint("knee.l");
    expect(built.rig.joints[knee]?.rotate).not.toBeCloseTo(drawn.rig.joints[knee]?.rotate ?? 0);
  });

  it("a foot that ignores its parent's turn rests at its drawn angle and stays there", () => {
    const body: BodyFile = {
      template: "quadruped",
      canvas: [400, 400],
      origin: [200, 400],
      joints: [
        { name: "hip", at: [200, 200], tip: [260, 300] },
        { name: "shin", parent: "hip", at: [260, 300], tip: [240, 380] },
        {
          name: "foot",
          parent: "shin",
          at: [240, 380],
          tip: [300, 380],
          inherit: "noRotationOrReflection",
        },
      ],
      pieces: [],
    };
    const built = buildBody(body);
    const rig = new Rig(built.rig);
    const foot = built.joint("foot");
    const shin = built.joint("shin");
    rig.pose();
    rig.update(0, "off");
    expect(rig.angle(foot)).toBeCloseTo(0, 3);
    rig.local[shin * 7 + 2] = (rig.local[shin * 7 + 2] ?? 0) + 40;
    rig.update(0, "off");
    expect(rig.angle(foot)).toBeCloseTo(0, 3);
  });

  it("solves goals: hands reach, pinned feet stay, far hands drag the chest", () => {
    const built = buildBody(plainBody());
    const poser = new Poser(built, t);
    const stance = poser.stance();
    const footBefore = stance.at.get("foot.l") as [number, number];
    const state = poser.solve(
      scaleGoals({ "hand.r": { to: [16, 20], in: "chest" }, hip: { y: -10 } }, 2),
      stance,
    );
    poser.apply(state);
    const hand = poser.rig.origin(built.joint("hand.r"));
    const want = poser.target([32, 40], built.joint("chest"));
    expect(Math.hypot(hand[0] - want[0], hand[1] - want[1])).toBeLessThan(1);
    const foot = state.at.get("foot.l") as [number, number];
    expect(Math.hypot(foot[0] - footBefore[0], foot[1] - footBefore[1])).toBeLessThan(1);
    const far = poser.solve({ "hand.r": { to: [400, 0], in: "chest" } }, stance);
    expect(far.notes.join(" ")).toMatch(/hand\.r out of reach/);
  });

  it("bakes every library move without sliding pinned feet", () => {
    const built = buildBody(plainBody());
    const poser = new Poser(built, t);
    const k = built.height / t.unit;
    for (const name of ["idle", "run", "slash", "cast", "hit", "block", "die", "jump", "emote"]) {
      const move = libraryMove("humanoid", name);
      const baked = bakeMove(poser, scaleMove(move, k));
      expect(baked.frames, name).toBe(Math.ceil(move.length));
      expect(baked.clip.joints.size, name).toBeGreaterThan(0);
      if (name === "slash" || name === "idle" || name === "cast") {
        const foot = baked.arcs.get("foot.l") ?? [];
        const first = foot[0] as [number, number];
        const slide = Math.max(...foot.map((p) => Math.hypot(p[0] - first[0], p[1] - first[1])));
        expect(slide, `${name} foot slide`).toBeLessThan(1);
      }
    }
  });

  it("loops meet themselves and feel sliders retime", () => {
    const built = buildBody(plainBody());
    const poser = new Poser(built, t);
    const idle = scaleMove(libraryMove("humanoid", "idle"), 2);
    const baked = bakeMove(poser, idle);
    const first = baked.locals[0] as Float64Array;
    const last = baked.locals[baked.locals.length - 1] as Float64Array;
    for (let i = 0; i < first.length; i++) expect(last[i]).toBeCloseTo(first[i] ?? 0, 3);
    const slash = libraryMove("humanoid", "slash");
    const fast = feelTiming({ ...slash, feel: { speed: 1 } });
    expect(fast.length).toBeCloseTo(slash.length / 2, 3);
    const snappy = feelTiming({ ...slash, feel: { snap: 1 } });
    const contact = snappy.poses.find((p) => p.pose.role === "contact");
    const before = snappy.poses.find((p) => p.pose.role === "anticipation");
    expect((contact?.at ?? 0) - (before?.at ?? 0)).toBeLessThan(3);
    const events = bakeMove(poser, scaleMove(slash, 2)).clip.events;
    expect(events.some((e) => e.name === "signal" && e.string === "hit")).toBe(true);
  });
});

const REF = join(
  process.env.HOME ?? "",
  "Desktop/Projects/Mohsin/sword-x-staff-study/.mosim/reference/sword-x-staff/anim/spine/export",
);
const ref = process.env.MOSIM_REFERENCE_RIGS ?? REF;

describe.skipIf(!existsSync(ref))("reference rigs (study only, read from disk)", () => {
  const rigs = ["character_Female_1", "character_Male_1", "primaryWeapon", "secondaryWeapon"];
  for (const name of rigs) {
    it(`${name} imports, plays every move and draws`, () => {
      const dir = join(ref, name);
      const data = fromSpineJson(JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")), name);
      const atlas = parseAtlas(readFileSync(join(dir, `${name}.atlas`), "utf8"));
      const rig = new Rig(data);
      const body = data.outfits.slice(1).map((o) => o.name);
      const pick = (prefix: string) => body.find((n) => n.startsWith(prefix));
      rig.wear(
        name.startsWith("character")
          ? ["body_0", "hair", "eye", "brow", "mouth", "faceShape"]
              .map(pick)
              .filter((n): n is string => Boolean(n))
          : body.slice(0, 1),
      );
      for (const clipName of data.clipNames) {
        const clip = data.clip(clipName);
        expect(clip, clipName).not.toBeNull();
        if (!clip) continue;
        rig.pose();
        applyClip(rig, clip, clip.length / 2);
        rig.update(1 / 60);
        expect(Number.isFinite(rig.world[4] ?? Number.NaN), clipName).toBe(true);
      }
      rig.pose();
      rig.update(0, "reset");
      const list = drawList(rig, (img) => atlas.regions.get(img));
      expect(list.filter((c) => c.kind === "draw").length).toBeGreaterThan(0);
      const b = drawBounds(list);
      const s = data.bounds;
      // The skeleton's own bounds cover every outfit and prop, so only roughly.
      if (b && s && name.startsWith("character")) {
        expect(Math.abs(b.height - s.height) / s.height).toBeLessThan(0.5);
      }
    });
  }
});
