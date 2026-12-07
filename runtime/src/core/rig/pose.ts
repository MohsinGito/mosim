import { lookVertices } from "./draw";
import {
  CH,
  CHANNELS,
  DANGLE_KEYS,
  type Look,
  type PathData,
  type PathLook,
  type Rgba,
  type RigData,
} from "./model";

/**
 * Degree ↔ radian factors from π written as 3.1415927, as Spine computes them (measured: its local
 * matrices then match bit for bit). The difference is 1e-8, but a joint whose scale passes through
 * 0 takes its angle from such noise, and a dangle on it then swings the way Spine's does.
 */
// biome-ignore lint/suspicious/noApproximativeNumericConstant: Spine's π, on purpose (see above)
const PI = 3.1415927;
const RAD = PI / 180;
const DEG = 180 / PI;
/** Settings per dangle in `Rig.dangleSettings` (see `DANGLE_KEYS`). */
const DS = DANGLE_KEYS.length;
const [INERTIA, STRENGTH, DAMPING, MASS, WIND, GRAVITY, MIX] = [0, 1, 2, 3, 4, 5, 6];
/**
 * Longest catch-up a dangle simulates in one frame. A dangle waking from mix 0 simulates all the
 * time it slept, as Spine does; past a minute the spring has settled, so the rest is skipped.
 */
const CATCH_UP = 60;

function wrapRad(a: number): number {
  const r = a % (2 * Math.PI);
  return r > Math.PI ? r - 2 * Math.PI : r < -Math.PI ? r + 2 * Math.PI : r;
}

export function wrapDeg(a: number): number {
  let r = a % 360;
  if (r > 180) r -= 360;
  else if (r < -180) r += 360;
  return r;
}

type Constraint =
  | { kind: "reach"; index: number; order: number }
  | { kind: "follow"; index: number; order: number }
  | { kind: "path"; index: number; order: number }
  | { kind: "dangle"; index: number; order: number };

/**
 * One dangle's spring. Behaviour spec in doc 19a ("Physics behaviour"): the turn and the origin
 * offset spring back to the pose in fixed steps; between steps, every frame, the moved joint
 * leaves its last drawn tip and origin behind by `inertia`.
 */
interface DangleState {
  ready: boolean;
  /** Turn offset (radians) and its speed. */
  turn: number;
  spin: number;
  /** Origin offset (world) and its speed. */
  ux: number;
  uy: number;
  vx: number;
  vy: number;
  /** The joint's origin before the dangle, last frame. */
  bx: number;
  by: number;
  /** Origin and tip as drawn last frame. */
  lx: number;
  ly: number;
  tx: number;
  ty: number;
  /** Clock at the last frame and time not yet simulated. */
  last: number;
  left: number;
}

/** What `update` does with dangles this frame. */
export type DangleMode = "step" | "hold" | "reset" | "off";

/**
 * A posable instance of a rig: local channels, world matrices, worn outfits, shown looks, colours,
 * draw order and dangle state. `pose()` resets to the setup pose; clips write into `local` and
 * the piece state; `update(dt)` computes world transforms with reaches, follows and dangles.
 */
export class Rig {
  readonly data: RigData;
  /** Posed local channels, `CHANNELS` per joint (x, y, rotate, scaleX, scaleY, shearX, shearY). */
  readonly local: Float64Array;
  /** Local matrix after constraints: a, b, c, d, x, y per joint. */
  readonly applied: Float64Array;
  /** World matrix: a, b, c, d, x, y per joint (y up). */
  readonly world: Float64Array;
  readonly active: Uint8Array;
  /** Look name shown on each piece. */
  readonly looks: (string | null)[];
  /** Piece colours, 4 per piece. */
  readonly colors: Float64Array;
  /** Dark tints, 3 per piece (used by pieces whose data has `dark`). */
  readonly darks: Float64Array;
  /** Piece indices in draw order. */
  order: number[];
  /** Reach: mix, softness, bend per reach. */
  readonly reachState: Float64Array;
  /** Follow mixes: rotate, x, y, scaleX, scaleY, shearY per follow. */
  readonly followMix: Float64Array;
  /** Keyable dangle settings, `DANGLE_KEYS.length` per dangle (inertia … mix). */
  readonly dangleSettings: Float64Array;
  /** Paths: position, spacing, rotate mix, x mix, y mix per path. */
  readonly pathState: Float64Array;
  /** Deform offsets by `${piece}|${look}`. */
  readonly deform = new Map<string, Float64Array>();
  /** Root placement: position and scale (negative scale flips). */
  x = 0;
  y = 0;
  scaleX = 1;
  scaleY = 1;
  /**
   * The space the whole rig stands in, when another rig carries it (a rider on a mount's joint):
   * that joint's world matrix [a, b, c, d, x, y]. World transforms, dangles and hit tests are
   * then in the carrier's rig space, so dangles feel the carrier's motion. Null: on its own.
   */
  carrier: Float64Array | null = null;
  /** Wind and gravity added to every dangle (units of the dangle's own settings). */
  wind = 0;
  gravity = 0;
  /** 0..2 scale on every dangle's strength response (Weight slider, "heavier dangles"). */
  dangleWeight = 1;
  /** Joints held at a world point this frame, before constraints (live aim targets). */
  readonly pins = new Map<number, [number, number]>();
  /** Seconds simulated so far (dangles step from its differences). */
  private time = 0;
  /** Outfits worn, in order; index 0 (base) is always first. */
  private worn: number[] = [0];
  private chosen = 0;
  /** Piece colours the worn outfits set (tint masks). */
  private tints = new Map<number, Rgba>();
  private readonly children: number[][];
  private constraints: Constraint[] = [];
  private readonly dangles: DangleState[];
  private readonly setupLocal: Float64Array;

  constructor(data: RigData) {
    this.data = data;
    const n = data.joints.length;
    this.local = new Float64Array(n * CHANNELS);
    this.setupLocal = new Float64Array(n * CHANNELS);
    this.applied = new Float64Array(n * 6);
    this.world = new Float64Array(n * 6);
    this.active = new Uint8Array(n);
    this.children = data.joints.map(() => []);
    data.joints.forEach((j, i) => {
      if (j.parent >= 0) this.children[j.parent]?.push(i);
      const o = i * CHANNELS;
      this.setupLocal[o + CH.x] = j.x;
      this.setupLocal[o + CH.y] = j.y;
      this.setupLocal[o + CH.rotate] = j.rotate;
      this.setupLocal[o + CH.scaleX] = j.scaleX;
      this.setupLocal[o + CH.scaleY] = j.scaleY;
      this.setupLocal[o + CH.shearX] = j.shearX;
      this.setupLocal[o + CH.shearY] = j.shearY;
    });
    this.looks = data.pieces.map((p) => p.look);
    this.colors = new Float64Array(data.pieces.length * 4);
    this.darks = new Float64Array(data.pieces.length * 3);
    this.order = data.pieces.map((_, i) => i);
    this.reachState = new Float64Array(data.reaches.length * 3);
    this.followMix = new Float64Array(data.follows.length * 6);
    this.dangleSettings = new Float64Array(data.dangles.length * DS);
    this.pathState = new Float64Array((data.paths?.length ?? 0) * 5);
    this.dangles = data.dangles.map(() => ({
      ready: false,
      turn: 0,
      spin: 0,
      ux: 0,
      uy: 0,
      vx: 0,
      vy: 0,
      bx: 0,
      by: 0,
      lx: 0,
      ly: 0,
      tx: 0,
      ty: 0,
      last: 0,
      left: 0,
    }));
    this.wear([]);
    this.pose();
  }

  /** The setup value of a joint channel. */
  setup(joint: number, channel: number): number {
    return this.setupLocal[joint * CHANNELS + channel] ?? 0;
  }

  /**
   * Outfits worn besides the base, by index or name. Later ones win where looks clash. Support
   * outfits (expressions, props) are always worn, under the rest.
   */
  wear(outfits: (number | string)[]): void {
    const idx = outfits
      .map((o) => (typeof o === "number" ? o : this.data.outfits.findIndex((x) => x.name === o)))
      .filter((i) => i > 0);
    const chosen = new Set(idx);
    const support: number[] = [];
    this.data.outfits.forEach((o, i) => {
      if (o.support && !chosen.has(i)) support.push(i);
    });
    this.worn = [0, ...support, ...chosen];
    this.chosen = chosen.size;
    const { joints } = this.data;
    const brought = new Set<number>();
    const reaches = new Set<number>();
    const follows = new Set<number>();
    const dangles = new Set<number>();
    const paths = new Set<number>();
    for (const w of this.worn) {
      const o = this.data.outfits[w];
      if (!o) continue;
      for (const p of o.paths ?? []) paths.add(p);
      for (const j of o.joints) brought.add(j);
      for (const r of o.reaches) reaches.add(r);
      for (const f of o.follows) follows.add(f);
      for (const d of o.dangles) dangles.add(d);
    }
    joints.forEach((j, i) => {
      const parentOn = j.parent < 0 || this.active[j.parent] === 1;
      this.active[i] = parentOn && (!j.outfit || brought.has(i)) ? 1 : 0;
    });
    const list: Constraint[] = [];
    this.data.reaches.forEach((r, i) => {
      if ((r.outfit && !reaches.has(i)) || !r.joints.every((j) => this.active[j])) return;
      if (!this.active[r.target]) return;
      list.push({ kind: "reach", index: i, order: r.order });
    });
    this.data.follows.forEach((f, i) => {
      if ((f.outfit && !follows.has(i)) || !this.active[f.target]) return;
      list.push({ kind: "follow", index: i, order: f.order });
    });
    this.data.paths?.forEach((p, i) => {
      if (p.outfit && !paths.has(i)) return;
      if (!this.active[this.data.pieces[p.piece]?.joint ?? 0]) return;
      if (!p.joints.some((j) => this.active[j])) return;
      list.push({ kind: "path", index: i, order: p.order });
    });
    this.data.dangles.forEach((d, i) => {
      if ((d.outfit && !dangles.has(i)) || !this.active[d.joint]) return;
      list.push({ kind: "dangle", index: i, order: d.order });
    });
    this.constraints = list.sort((a, b) => a.order - b.order);
    for (const d of this.dangles) d.ready = false;
    this.tints = new Map();
    for (const w of this.worn) {
      for (const [p, c] of this.data.outfits[w]?.tints ?? []) this.tints.set(p, c);
    }
    this.data.pieces.forEach((p, i) => {
      this.colors.set(this.tints.get(i) ?? p.color, i * 4);
    });
  }

  /** The outfits asked for (support outfits not included). */
  get outfits(): number[] {
    return this.worn.slice(this.worn.length - this.chosen);
  }

  /** Resets joints, looks, colours, draw order and constraint mixes to the setup pose. */
  pose(): void {
    this.local.set(this.setupLocal);
    this.data.pieces.forEach((p, i) => {
      this.looks[i] = p.look;
      this.colors.set(this.tints.get(i) ?? p.color, i * 4);
      if (p.dark) this.darks.set(p.dark.slice(0, 3), i * 3);
    });
    this.order = this.data.pieces.map((_, i) => i);
    this.data.reaches.forEach((r, i) => {
      this.reachState[i * 3] = r.mix;
      this.reachState[i * 3 + 1] = r.softness;
      this.reachState[i * 3 + 2] = r.bend;
    });
    this.data.follows.forEach((f, i) => {
      const m = f.mix;
      this.followMix.set([m.rotate, m.x, m.y, m.scaleX, m.scaleY, m.shearY], i * 6);
    });
    this.data.paths?.forEach((p, i) => {
      this.pathState.set([p.position, p.spacing, p.mix.rotate, p.mix.x, p.mix.y], i * 5);
    });
    this.data.dangles.forEach((d, i) => {
      DANGLE_KEYS.forEach((k, j) => {
        this.dangleSettings[i * DS + j] = d[k];
      });
    });
    this.deform.clear();
  }

  /** A piece's setup colour with the worn outfits' tints. */
  setupColor(piece: number): Rgba {
    return this.tints.get(piece) ?? this.data.pieces[piece]?.color ?? [1, 1, 1, 1];
  }

  /** Only joint channels back to setup (looks and colours stay). */
  poseJoints(): void {
    this.local.set(this.setupLocal);
  }

  /** The look a piece shows, from the worn outfits (last worn first, then the base). */
  lookOf(piece: number, name: string | null = this.looks[piece] ?? null): Look | null {
    if (name === null) return null;
    for (let w = this.worn.length - 1; w >= 0; w--) {
      const look = this.data.outfits[this.worn[w] ?? 0]?.looks.get(piece)?.get(name);
      if (look) return look;
    }
    return null;
  }

  /** Which worn outfit (position in the worn list, base 0) supplies a look, or -1. */
  lookFrom(piece: number, name: string | null = this.looks[piece] ?? null): number {
    if (name === null) return -1;
    for (let w = this.worn.length - 1; w >= 0; w--) {
      if (this.data.outfits[this.worn[w] ?? 0]?.looks.get(piece)?.has(name)) return w;
    }
    return -1;
  }

  /** Every look name a piece can show with the worn outfits. */
  lookNames(piece: number): string[] {
    const names = new Set<string>();
    for (const w of this.worn) {
      for (const n of this.data.outfits[w]?.looks.get(piece)?.keys() ?? []) names.add(n);
    }
    return [...names];
  }

  /** A piece's dark tint (rgb), or null when the piece has none. */
  pieceDark(piece: number): [number, number, number] | null {
    if (!this.data.pieces[piece]?.dark) return null;
    const o = piece * 3;
    return [this.darks[o] ?? 0, this.darks[o + 1] ?? 0, this.darks[o + 2] ?? 0];
  }

  pieceColor(piece: number): Rgba {
    const o = piece * 4;
    return [
      this.colors[o] ?? 1,
      this.colors[o + 1] ?? 1,
      this.colors[o + 2] ?? 1,
      this.colors[o + 3] ?? 1,
    ];
  }

  /** Computes world transforms; `dt` (seconds) advances dangles. */
  update(dt = 0, dangles: DangleMode = "step"): void {
    if (dangles === "step") this.time += Math.max(0, dt);
    const n = this.data.joints.length;
    for (let i = 0; i < n; i++) {
      if (!this.active[i]) continue;
      this.localMatrix(i);
      this.worldOf(i);
    }
    for (const [j, [x, y]] of this.pins) {
      if (!this.active[j]) continue;
      this.world[j * 6 + 4] = x;
      this.world[j * 6 + 5] = y;
      this.appliedFromWorld(j);
      this.redoChildren(j);
    }
    for (const c of this.constraints) {
      if (c.kind === "reach") this.reach(c.index);
      else if (c.kind === "follow") this.follow(c.index);
      else if (c.kind === "path") this.path(c.index);
      else if (dangles !== "off") this.dangle(c.index, dangles);
    }
  }

  /** A reach's index by name, or -1. */
  reachIndex(name: string): number {
    return this.data.reaches.findIndex((r) => r.name === name);
  }

  /** Clears dangle motion (after a teleport or a cut). */
  resetDangles(): void {
    for (const d of this.dangles) d.ready = false;
  }

  /** Clears one dangle's motion (a move's reset key). */
  resetDangle(index: number): void {
    const d = this.dangles[index];
    if (d) d.ready = false;
  }

  /** World position of a point in a joint's space. */
  toWorld(joint: number, x: number, y: number): [number, number] {
    const o = joint * 6;
    const w = this.world;
    return [
      (w[o] ?? 1) * x + (w[o + 1] ?? 0) * y + (w[o + 4] ?? 0),
      (w[o + 2] ?? 0) * x + (w[o + 3] ?? 1) * y + (w[o + 5] ?? 0),
    ];
  }

  /** A joint's world origin. */
  origin(joint: number): [number, number] {
    const o = joint * 6;
    return [this.world[o + 4] ?? 0, this.world[o + 5] ?? 0];
  }

  /** A joint's world tip (origin + length along its x axis). */
  tip(joint: number): [number, number] {
    return this.toWorld(joint, this.data.joints[joint]?.length ?? 0, 0);
  }

  /** World angle of a joint's x axis, degrees. */
  angle(joint: number): number {
    const o = joint * 6;
    return Math.atan2(this.world[o + 2] ?? 0, this.world[o] ?? 1) * DEG;
  }

  /** Whether the world matrix mirrors (negative determinant). */
  flipped(joint: number): boolean {
    const o = joint * 6;
    const w = this.world;
    return (w[o] ?? 1) * (w[o + 3] ?? 1) - (w[o + 1] ?? 0) * (w[o + 2] ?? 0) < 0;
  }

  // ── transforms ────────────────────────────────────────────────────────────

  private localMatrix(i: number): void {
    const l = this.local;
    const o = i * CHANNELS;
    const r = l[o + CH.rotate] ?? 0;
    const sx = l[o + CH.scaleX] ?? 1;
    const sy = l[o + CH.scaleY] ?? 1;
    const rx = (r + (l[o + CH.shearX] ?? 0)) * RAD;
    const ry = (r + 90 + (l[o + CH.shearY] ?? 0)) * RAD;
    const a = this.applied;
    const m = i * 6;
    a[m] = Math.cos(rx) * sx;
    a[m + 1] = Math.cos(ry) * sy;
    a[m + 2] = Math.sin(rx) * sx;
    a[m + 3] = Math.sin(ry) * sy;
    a[m + 4] = l[o + CH.x] ?? 0;
    a[m + 5] = l[o + CH.y] ?? 0;
  }

  /** The linear part a child inherits from its parent (by inherit mode), as [a, b, c, d]. */
  private parentLinear(i: number): [number, number, number, number] {
    const joint = this.data.joints[i];
    const p = joint?.parent ?? -1;
    if (p < 0 || !joint) return this.rootLinear();
    const w = this.world;
    const o = p * 6;
    const pa = w[o] ?? 1;
    const pb = w[o + 1] ?? 0;
    const pc = w[o + 2] ?? 0;
    const pd = w[o + 3] ?? 1;
    switch (joint.inherit) {
      case "normal":
        return [pa, pb, pc, pd];
      case "onlyTranslation":
        return this.rootLinear();
      case "noRotationOrReflection": {
        const det = pa * pd - pb * pc;
        const s = Math.hypot(pa, pc) || 1;
        // Parent's scale (and shear) without its rotation; reflection only from the root.
        const cos = pa / s;
        const sin = pc / s;
        const na = cos * pa + sin * pc;
        const nb = cos * pb + sin * pd;
        const nc = -sin * pa + cos * pc;
        const nd = -sin * pb + cos * pd;
        const flip = det < 0 ? -1 : 1;
        return [na * Math.sign(this.scaleX), nb, nc, nd * flip * Math.sign(this.scaleY)];
      }
      case "noScale":
      case "noScaleOrReflection": {
        // The joint's own turn seen through the parent sets its direction (a parent stretched
        // unevenly bends it); the parent's scale is dropped. The local matrix already holds the
        // turn, so it is taken back out: Z · R(-rotate).
        const r = (this.local[i * CHANNELS + CH.rotate] ?? 0) * RAD;
        const cos = Math.cos(r);
        const sin = Math.sin(r);
        let ua = pa * cos + pb * sin;
        let uc = pc * cos + pd * sin;
        const s = Math.hypot(ua, uc);
        if (s > 1e-5) {
          ua /= s;
          uc /= s;
        }
        const det = pa * pd - pb * pc;
        const sign =
          joint.inherit === "noScale" && det < 0 ? -1 : this.scaleX * this.scaleY < 0 ? -1 : 1;
        const zb = -uc * sign;
        const zd = ua * sign;
        return [ua * cos - zb * sin, ua * sin + zb * cos, uc * cos - zd * sin, uc * sin + zd * cos];
      }
    }
  }

  /** The linear part a root joint inherits: root scale, inside the carrier's matrix if any. */
  private rootLinear(): [number, number, number, number] {
    const c = this.carrier;
    if (!c) return [this.scaleX, 0, 0, this.scaleY];
    return [
      (c[0] ?? 1) * this.scaleX,
      (c[1] ?? 0) * this.scaleY,
      (c[2] ?? 0) * this.scaleX,
      (c[3] ?? 1) * this.scaleY,
    ];
  }

  /** World position of a root joint's local position. */
  private rootOrigin(lx: number, ly: number): [number, number] {
    const px = this.x + lx * this.scaleX;
    const py = this.y + ly * this.scaleY;
    const c = this.carrier;
    if (!c) return [px, py];
    return [
      (c[0] ?? 1) * px + (c[1] ?? 0) * py + (c[4] ?? 0),
      (c[2] ?? 0) * px + (c[3] ?? 1) * py + (c[5] ?? 0),
    ];
  }

  /** A root joint's local position from its world position (`rootOrigin` undone). */
  private rootLocal(wx: number, wy: number): [number, number] {
    let px = wx;
    let py = wy;
    const c = this.carrier;
    if (c) {
      const ca = c[0] ?? 1;
      const cb = c[1] ?? 0;
      const cc = c[2] ?? 0;
      const cd = c[3] ?? 1;
      const det = ca * cd - cb * cc || 1e-9;
      const dx = wx - (c[4] ?? 0);
      const dy = wy - (c[5] ?? 0);
      px = (cd * dx - cb * dy) / det;
      py = (-cc * dx + ca * dy) / det;
    }
    return [(px - this.x) / (this.scaleX || 1), (py - this.y) / (this.scaleY || 1)];
  }

  private worldOf(i: number): void {
    const joint = this.data.joints[i];
    if (!joint) return;
    const a = this.applied;
    const w = this.world;
    const m = i * 6;
    const la = a[m] ?? 1;
    const lb = a[m + 1] ?? 0;
    const lc = a[m + 2] ?? 0;
    const ld = a[m + 3] ?? 1;
    const lx = a[m + 4] ?? 0;
    const ly = a[m + 5] ?? 0;
    const [pa, pb, pc, pd] = this.parentLinear(i);
    if (joint.parent < 0) {
      const [rx, ry] = this.rootOrigin(lx, ly);
      w[m + 4] = rx;
      w[m + 5] = ry;
    } else {
      const o = joint.parent * 6;
      const fa = w[o] ?? 1;
      const fb = w[o + 1] ?? 0;
      const fc = w[o + 2] ?? 0;
      const fd = w[o + 3] ?? 1;
      w[m + 4] = fa * lx + fb * ly + (w[o + 4] ?? 0);
      w[m + 5] = fc * lx + fd * ly + (w[o + 5] ?? 0);
    }
    w[m] = pa * la + pb * lc;
    w[m + 1] = pa * lb + pb * ld;
    w[m + 2] = pc * la + pd * lc;
    w[m + 3] = pc * lb + pd * ld;
  }

  /** After a constraint changed joint i's world matrix: derive its applied local, redo children. */
  private settle(i: number): void {
    const joint = this.data.joints[i];
    if (!joint) return;
    const w = this.world;
    const a = this.applied;
    const m = i * 6;
    const [pa, pb, pc, pd] = this.parentLinear(i);
    const det = pa * pd - pb * pc || 1e-9;
    const ia = pd / det;
    const ib = -pb / det;
    const ic = -pc / det;
    const id = pa / det;
    const wa = w[m] ?? 1;
    const wb = w[m + 1] ?? 0;
    const wc = w[m + 2] ?? 0;
    const wd = w[m + 3] ?? 1;
    a[m] = ia * wa + ib * wc;
    a[m + 1] = ia * wb + ib * wd;
    a[m + 2] = ic * wa + id * wc;
    a[m + 3] = ic * wb + id * wd;
    if (joint.parent < 0) {
      const [rx, ry] = this.rootLocal(w[m + 4] ?? 0, w[m + 5] ?? 0);
      a[m + 4] = rx;
      a[m + 5] = ry;
    } else {
      const o = joint.parent * 6;
      const fa = w[o] ?? 1;
      const fb = w[o + 1] ?? 0;
      const fc = w[o + 2] ?? 0;
      const fd = w[o + 3] ?? 1;
      const fdet = fa * fd - fb * fc || 1e-9;
      const dx = (w[m + 4] ?? 0) - (w[o + 4] ?? 0);
      const dy = (w[m + 5] ?? 0) - (w[o + 5] ?? 0);
      a[m + 4] = (fd * dx - fb * dy) / fdet;
      a[m + 5] = (-fc * dx + fa * dy) / fdet;
    }
    this.redoChildren(i);
  }

  private redoChildren(i: number): void {
    for (const c of this.children[i] ?? []) {
      if (!this.active[c]) continue;
      this.worldOf(c);
      this.redoChildren(c);
    }
  }

  /** Rotates a joint's world matrix by `deg` about its origin. */
  private rotateWorld(i: number, deg: number): void {
    if (deg === 0) return;
    const r = deg * RAD;
    const cos = Math.cos(r);
    const sin = Math.sin(r);
    const w = this.world;
    const m = i * 6;
    const a = w[m] ?? 1;
    const b = w[m + 1] ?? 0;
    const c = w[m + 2] ?? 0;
    const d = w[m + 3] ?? 1;
    w[m] = cos * a - sin * c;
    w[m + 1] = cos * b - sin * d;
    w[m + 2] = sin * a + cos * c;
    w[m + 3] = sin * b + cos * d;
  }

  // ── reaches (IK) ─────────────────────────────────────────────────────────

  private reach(index: number): void {
    const r = this.data.reaches[index];
    if (!r) return;
    const mix = this.reachState[index * 3] ?? 0;
    if (mix <= 0) return;
    const bend = (this.reachState[index * 3 + 2] ?? 1) >= 0 ? 1 : -1;
    const [tx, ty] = this.origin(r.target);
    if (r.joints.length === 1) {
      const j = r.joints[0] ?? 0;
      this.aim(j, tx, ty, mix, r.stretch);
      this.settle(j);
      return;
    }
    const p = r.joints[0] ?? 0;
    const c = r.joints[1] ?? 0;
    if (this.reachStretched(p, c, tx, ty, mix, bend)) return;
    this.reachTwo(p, c, tx, ty, mix, bend, r.stretch, r.compress);
  }

  /**
   * Two-joint reach when the upper joint is scaled unevenly (a limb stretched along its length
   * only). Turning the lower joint then also changes its reach, since the upper joint's scale
   * squashes it, so the bend is solved in the upper joint's own space: with the lower joint's
   * tip at (cx + L cos φ, L sin φ) there, its distance after scaling by (sx, sy) must equal the
   * target's. Like Spine, the upper joint drops its shear and the lower joint sits on the upper
   * joint's x axis. Returns false (not handled) for even scale, mirroring or other inherits.
   */
  private reachStretched(
    p: number,
    c: number,
    tx: number,
    ty: number,
    mix: number,
    bend: 1 | -1,
  ): boolean {
    const jp = this.data.joints[p];
    const jc = this.data.joints[c];
    if (!jp || !jc || jc.parent !== p || jc.inherit !== "normal") return false;
    const A = this.applied;
    const mp = p * 6;
    const mc = c * 6;
    const pa = A[mp] ?? 1;
    const pb = A[mp + 1] ?? 0;
    const pc = A[mp + 2] ?? 0;
    const pd = A[mp + 3] ?? 1;
    const sx = Math.hypot(pa, pc);
    const sy = Math.hypot(pb, pd);
    if (Math.abs(sx - sy) <= 1e-4 || pa * pd - pb * pc <= 0) return false;
    const ca = A[mc] ?? 1;
    const cb = A[mc + 1] ?? 0;
    const cc = A[mc + 2] ?? 0;
    const cd = A[mc + 3] ?? 1;
    if (ca * cd - cb * cc <= 0) return false;
    // Target from the upper joint's origin, in the space it is posed in.
    const [la, lb, lc, ld] = this.parentLinear(p);
    const det = la * ld - lb * lc;
    if (Math.abs(det) < 1e-12) return false;
    const [ox, oy] = this.origin(p);
    const dx = tx - ox;
    const dy = ty - oy;
    const gx = (ld * dx - lb * dy) / det;
    const gy = (la * dy - lc * dx) / det;
    const dd = gx * gx + gy * gy;
    const cx = A[mc + 4] ?? 0;
    const csx = Math.hypot(ca, cc);
    const L = jc.length * csx;
    // |(sx (cx + L u), sy L √(1 − u²))|² = dd, a quadratic in u = cos φ.
    const qa = (sx * sx - sy * sy) * L * L;
    const qb = 2 * sx * sx * cx * L;
    const qc = sx * sx * cx * cx + sy * sy * L * L;
    const reach2 = (u: number) => qa * u * u + qb * u + qc;
    let u = Number.NaN;
    const disc = qb * qb - 4 * qa * (qc - dd);
    if (disc >= 0 && qa !== 0) {
      const q = Math.sqrt(disc);
      for (const r of [(-qb + q) / (2 * qa), (-qb - q) / (2 * qa)]) {
        if (r >= -1 && r <= 1 && !(Math.abs(r) > Math.abs(u))) u = r;
      }
    }
    if (Number.isNaN(u)) {
      // Out of reach: the bend whose reach is nearest the target's distance.
      const tries = [-1, 1];
      const top = qa !== 0 ? -qb / (2 * qa) : Number.NaN;
      if (top > -1 && top < 1) tries.push(top);
      u = tries.reduce((best, x) =>
        Math.abs(reach2(x) - dd) < Math.abs(reach2(best) - dd) ? x : best,
      );
    }
    const phi = Math.acos(Math.max(-1, Math.min(1, u))) * bend;
    const vx = sx * (cx + L * Math.cos(phi));
    const vy = sy * L * Math.sin(phi);
    const want1 = (Math.atan2(gy, gx) - Math.atan2(vy, vx)) * DEG;
    const have1 = Math.atan2(pc, pa) * DEG;
    const rot1 = (have1 + wrapDeg(want1 - have1) * mix) * RAD;
    A[mp] = Math.cos(rot1) * sx;
    A[mp + 1] = -Math.sin(rot1) * sy;
    A[mp + 2] = Math.sin(rot1) * sx;
    A[mp + 3] = Math.cos(rot1) * sy;
    this.worldOf(p);
    this.redoChildren(p);
    // Lower joint: its x axis turns to φ, keeping its own scale and shear.
    const have2 = Math.atan2(cc, ca) * DEG;
    const turn = wrapDeg(phi * DEG - have2) * mix * RAD;
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    A[mc] = cos * ca - sin * cc;
    A[mc + 1] = cos * cb - sin * cd;
    A[mc + 2] = sin * ca + cos * cc;
    A[mc + 3] = sin * cb + cos * cd;
    A[mc + 5] = 0;
    this.worldOf(c);
    this.redoChildren(c);
    return true;
  }

  /** Turns joint j so its x axis points at (tx, ty), by `mix`. */
  private aim(j: number, tx: number, ty: number, mix: number, stretch: boolean): void {
    const [ox, oy] = this.origin(j);
    const want = Math.atan2(ty - oy, tx - ox) * DEG;
    const have = this.angle(j);
    this.rotateWorld(j, wrapDeg(want - have) * mix);
    const len = this.data.joints[j]?.length ?? 0;
    if (stretch && len > 0) {
      const m = j * 6;
      const s = Math.hypot(this.world[m] ?? 1, this.world[m + 2] ?? 0) * len;
      const d = Math.hypot(tx - ox, ty - oy);
      if (d > s && s > 0) {
        const k = 1 + (d / s - 1) * mix;
        this.world[m] = (this.world[m] ?? 0) * k;
        this.world[m + 2] = (this.world[m + 2] ?? 0) * k;
      }
    }
  }

  private reachTwo(
    p: number,
    c: number,
    tx: number,
    ty: number,
    mix: number,
    bend: 1 | -1,
    stretch: boolean,
    compress: boolean,
  ): void {
    const [px, py] = this.origin(p);
    const [cx, cy] = this.origin(c);
    const [ex, ey] = this.tip(c);
    const a = Math.hypot(cx - px, cy - py);
    const b = Math.hypot(ex - cx, ey - cy);
    if (a < 1e-6 || b < 1e-6) {
      this.aim(p, tx, ty, mix, false);
      this.settle(p);
      return;
    }
    let d = Math.hypot(tx - px, ty - py);
    const far = a + b;
    if (d > far && !stretch) d = far;
    if (d < Math.abs(a - b) && !compress) d = Math.abs(a - b) + 1e-6;
    const cosA = Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d || 1)));
    const angA = Math.acos(cosA) * DEG;
    const toT = Math.atan2(ty - py, tx - px) * DEG;
    const flip = this.flipped(p) ? -1 : 1;
    const wantPC = toT - bend * flip * angA;
    const havePC = Math.atan2(cy - py, cx - px) * DEG;
    // The child's bend (its angle from the parent) in the pose and in the full solution, where
    // the elbow sits `a` along wantPC and the child points at the target.
    const haveBend = wrapDeg(Math.atan2(ey - cy, ex - cx) * DEG - havePC);
    const elbowX = px + a * Math.cos(wantPC * RAD);
    const elbowY = py + a * Math.sin(wantPC * RAD);
    const wantBend = wrapDeg(Math.atan2(ty - elbowY, tx - elbowX) * DEG - wantPC);
    this.rotateWorld(p, wrapDeg(wantPC - havePC) * mix);
    this.settle(p);
    // Child: the bend blends by mix (at 1 the tip points at the target).
    const [ncx, ncy] = this.origin(c);
    const [nex, ney] = this.tip(c);
    const parentNow = Math.atan2(ncy - py, ncx - px) * DEG;
    const want = parentNow + haveBend + wrapDeg(wantBend - haveBend) * mix;
    const haveCE = Math.atan2(ney - ncy, nex - ncx) * DEG;
    this.rotateWorld(c, wrapDeg(want - haveCE));
    this.settle(c);
  }

  // ── follows ──────────────────────────────────────────────────────────────

  private follow(index: number): void {
    const f = this.data.follows[index];
    if (!f) return;
    const m = this.followMix;
    const o = index * 6;
    const mr = m[o] ?? 0;
    const mx = m[o + 1] ?? 0;
    const my = m[o + 2] ?? 0;
    const msx = m[o + 3] ?? 0;
    const msy = m[o + 4] ?? 0;
    const msh = m[o + 5] ?? 0;
    if (mr === 0 && mx === 0 && my === 0 && msx === 0 && msy === 0 && msh === 0) return;
    if (f.local) {
      this.followLocal(f.joints, f.target, f.offset, [mr, mx, my, msx, msy, msh], f.relative);
      return;
    }
    const t = f.target;
    const tw = t * 6;
    const W = this.world;
    const tAngle = this.angle(t) + (this.flipped(t) ? -f.offset.rotate : f.offset.rotate);
    const [gx, gy] = this.toWorld(t, f.offset.x, f.offset.y);
    const tsx = Math.hypot(W[tw] ?? 1, W[tw + 2] ?? 0);
    const tsy = Math.hypot(W[tw + 1] ?? 0, W[tw + 3] ?? 1);
    // The target's y axis angle from its x axis (90° unsheared, -90° mirrored).
    const tShear =
      Math.atan2(W[tw + 3] ?? 1, W[tw + 1] ?? 0) - Math.atan2(W[tw + 2] ?? 0, W[tw] ?? 1);
    for (const j of f.joints) {
      if (!this.active[j]) continue;
      const jw = j * 6;
      if (mr !== 0) {
        const turn = f.relative ? this.angle(t) + f.offset.rotate : wrapDeg(tAngle - this.angle(j));
        this.rotateWorld(j, turn * mr);
      }
      if (mx !== 0 || my !== 0) {
        if (f.relative) {
          W[jw + 4] = (W[jw + 4] ?? 0) + (gx - (W[tw + 4] ?? 0)) * mx;
          W[jw + 5] = (W[jw + 5] ?? 0) + (gy - (W[tw + 5] ?? 0)) * my;
        } else {
          W[jw + 4] = (W[jw + 4] ?? 0) + (gx - (W[jw + 4] ?? 0)) * mx;
          W[jw + 5] = (W[jw + 5] ?? 0) + (gy - (W[jw + 5] ?? 0)) * my;
        }
      }
      if (msx !== 0) {
        const s = Math.hypot(W[jw] ?? 1, W[jw + 2] ?? 0) || 1;
        const want = f.relative ? s * (tsx + f.offset.scaleX) : tsx + f.offset.scaleX * tsx;
        const k = (s + (want - s) * msx) / s;
        W[jw] = (W[jw] ?? 0) * k;
        W[jw + 2] = (W[jw + 2] ?? 0) * k;
      }
      if (msy !== 0) {
        const s = Math.hypot(W[jw + 1] ?? 0, W[jw + 3] ?? 1) || 1;
        const want = f.relative ? s * (tsy + f.offset.scaleY) : tsy + f.offset.scaleY * tsy;
        const k = (s + (want - s) * msy) / s;
        W[jw + 1] = (W[jw + 1] ?? 0) * k;
        W[jw + 3] = (W[jw + 3] ?? 0) * k;
      }
      if (msh !== 0) {
        // Turns the y axis toward the target's shear: this is how a mirrored target mirrors j.
        const b = W[jw + 1] ?? 0;
        const d = W[jw + 3] ?? 1;
        const yAngle = Math.atan2(d, b);
        const shear = yAngle - Math.atan2(W[jw + 2] ?? 0, W[jw] ?? 1);
        const want = f.relative ? shear + tShear - Math.PI / 2 : tShear;
        const turn = wrapDeg((want + f.offset.shearY * RAD - shear) / RAD) * RAD;
        const len = Math.hypot(b, d);
        W[jw + 1] = Math.cos(yAngle + turn * msh) * len;
        W[jw + 3] = Math.sin(yAngle + turn * msh) * len;
      }
      this.settle(j);
    }
  }

  private followLocal(
    joints: number[],
    t: number,
    offset: {
      rotate: number;
      x: number;
      y: number;
      scaleX: number;
      scaleY: number;
      shearY: number;
    },
    [mr, mx, my, msx, msy, msh]: number[],
    relative: boolean,
  ): void {
    const L = this.local;
    const to = t * CHANNELS;
    for (const j of joints) {
      if (!this.active[j]) continue;
      const o = j * CHANNELS;
      const mixIn = (ch: number, want: number, mix: number) => {
        const have = L[o + ch] ?? 0;
        L[o + ch] = relative ? have + want * mix : have + (want - have) * mix;
      };
      if (mr) {
        const want = (L[to + CH.rotate] ?? 0) + offset.rotate;
        const have = L[o + CH.rotate] ?? 0;
        L[o + CH.rotate] = relative ? have + want * mr : have + wrapDeg(want - have) * (mr ?? 0);
      }
      if (mx) mixIn(CH.x, (L[to + CH.x] ?? 0) + offset.x, mx);
      if (my) mixIn(CH.y, (L[to + CH.y] ?? 0) + offset.y, my);
      if (msx) mixIn(CH.scaleX, (L[to + CH.scaleX] ?? 1) + offset.scaleX, msx);
      if (msy) mixIn(CH.scaleY, (L[to + CH.scaleY] ?? 1) + offset.scaleY, msy);
      if (msh) mixIn(CH.shearY, (L[to + CH.shearY] ?? 0) + offset.shearY, msh);
      this.localMatrix(j);
      this.worldOf(j);
      this.redoChildren(j);
    }
  }

  // ── paths ────────────────────────────────────────────────────────────────

  private path(index: number): void {
    const d = this.data.paths?.[index];
    const look = d ? this.lookOf(d.piece) : null;
    if (!d || look?.type !== "path") return;
    const st = this.pathState;
    const o = index * 5;
    const mr = st[o + 2] ?? 0;
    const mx = st[o + 3] ?? 0;
    const my = st[o + 4] ?? 0;
    if (mr <= 0 && mx <= 0 && my <= 0) return;
    const joints = d.joints.filter((j) => this.active[j]);
    const W = this.world;
    const n = joints.length;
    const tangent = d.rotateMode === "tangent";
    const stretch = d.rotateMode === "chainScale";
    // Gaps before each place: place 0 is the first joint, place i + 1 the tip of joint i.
    const places = tangent ? n : n + 1;
    const gaps = new Float64Array(places);
    const lens = new Float64Array(n);
    const spacing = st[o + 1] ?? 0;
    let total = 0;
    for (let i = 0; i < places - 1; i++) {
      const j = joints[i] ?? 0;
      const setup = this.data.joints[j]?.length ?? 0;
      const m = j * 6;
      const len = Math.hypot(setup * (W[m] ?? 1), setup * (W[m + 2] ?? 0));
      lens[i] = setup < 1e-5 ? 0 : len;
      // A share of the path needs no joint length (unless the joints stretch to fit).
      if (d.spacingMode === "percent" && !stretch) gaps[i + 1] = spacing;
      else if (setup < 1e-5) gaps[i + 1] = d.spacingMode === "proportional" ? spacing : 0;
      else if (d.spacingMode === "percent") gaps[i + 1] = spacing;
      else if (d.spacingMode === "proportional") {
        gaps[i + 1] = len;
        total += len;
      } else {
        const own = d.spacingMode === "length" ? setup + spacing : spacing;
        gaps[i + 1] = (own * len) / setup;
      }
    }
    if (d.spacingMode === "proportional" && total > 0) {
      const k = (places / total) * spacing;
      for (let i = 1; i < places; i++) gaps[i] = (gaps[i] ?? 0) * k;
    }
    const spots = this.pathSpots(d, look, st[o] ?? 0, gaps, tangent);
    const piece = this.data.pieces[d.piece];
    const pj = (piece?.joint ?? 0) * 6;
    const mirrored = (W[pj] ?? 1) * (W[pj + 3] ?? 1) - (W[pj + 1] ?? 0) * (W[pj + 2] ?? 0) <= 0;
    let offset = 0;
    let tip = false;
    if (d.rotate === 0) tip = d.rotateMode === "chain";
    else offset = d.rotate * RAD * (mirrored ? -1 : 1);
    let px = spots[0] ?? 0;
    let py = spots[1] ?? 0;
    for (let i = 0; i < n; i++) {
      const j = joints[i] ?? 0;
      const m = j * 6;
      W[m + 4] = (W[m + 4] ?? 0) + (px - (W[m + 4] ?? 0)) * mx;
      W[m + 5] = (W[m + 5] ?? 0) + (py - (W[m + 5] ?? 0)) * my;
      const s = (i + 1) * 3;
      const x = spots[s] ?? 0;
      const y = spots[s + 1] ?? 0;
      const dx = x - px;
      const dy = y - py;
      if (stretch && lens[i]) {
        const k = (Math.hypot(dx, dy) / (lens[i] ?? 1) - 1) * mr + 1;
        W[m] = (W[m] ?? 1) * k;
        W[m + 2] = (W[m + 2] ?? 0) * k;
      }
      px = x;
      py = y;
      if (mr > 0) {
        const a = W[m] ?? 1;
        const b = W[m + 1] ?? 0;
        const c = W[m + 2] ?? 0;
        const dd = W[m + 3] ?? 1;
        let r: number;
        if (tangent) r = spots[s - 1] ?? 0;
        else if (gaps[i + 1] === 0) r = spots[s + 2] ?? 0;
        else r = Math.atan2(dy, dx);
        r -= Math.atan2(c, a);
        if (tip) {
          // The next joint starts at this one's turned tip, not at the path spot.
          const len = this.data.joints[j]?.length ?? 0;
          const cos = Math.cos(r);
          const sin = Math.sin(r);
          px += (len * (cos * a - sin * c) - dx) * mr;
          py += (len * (sin * a + cos * c) - dy) * mr;
        } else r += offset;
        if (r > Math.PI) r -= 2 * Math.PI;
        else if (r < -Math.PI) r += 2 * Math.PI;
        r *= mr;
        const cos = Math.cos(r);
        const sin = Math.sin(r);
        W[m] = cos * a - sin * c;
        W[m + 1] = cos * b - sin * dd;
        W[m + 2] = sin * a + cos * c;
        W[m + 3] = sin * b + cos * dd;
      }
    }
    // Every joint is placed before any child is redone, so a chain keeps its path spots.
    for (const j of joints) this.appliedFromWorld(j);
    for (const j of joints) this.redoChildren(j);
  }

  /**
   * Spots along a path: x, y, angle per place (`gaps[i]` from the one before, `gaps[0]` unused).
   * Positions past the ends continue straight along the end handles. `even` paths measure true
   * distance (bezier flattened to 10 steps per curve); others share by the stored setup lengths.
   */
  private pathSpots(
    d: PathData,
    look: PathLook,
    start: number,
    gaps: Float64Array,
    tangent: boolean,
  ): Float64Array {
    const places = gaps.length;
    const out = new Float64Array(places * 3 + 2);
    const piece = this.data.pieces[d.piece];
    const raw = lookVertices(
      this,
      piece?.joint ?? 0,
      look,
      this.deform.get(`${d.piece}|${this.looks[d.piece]}`),
      new Float64Array(look.count * 2),
    );
    const knots = look.count / 3;
    // Points as start, (handle, handle, end) × curves, from the second value on (first handle dropped).
    const curves = look.closed ? knots : knots - 1;
    const pts = new Float64Array(curves * 6 + 2);
    for (let k = 0; k < curves * 6 + 2; k++) pts[k] = raw[(k + 2) % raw.length] ?? 0;
    let lengths: number[];
    let full: number;
    if (look.even) {
      lengths = [];
      let sum = 0;
      for (let c = 0; c < curves; c++) {
        sum += flatLength(pts, c * 6, 4);
        lengths.push(sum);
      }
      full = sum;
    } else {
      lengths = look.lengths.slice(0, curves);
      full = lengths[curves - 1] ?? 0;
    }
    let position = start;
    if (d.positionMode === "percent") position *= full;
    else if (look.even) position *= full / (look.lengths[curves - 1] || full || 1);
    const scale =
      d.spacingMode === "percent" ? full : d.spacingMode === "proportional" ? full / places : 1;
    let curve = -1;
    const steps = new Float64Array(10);
    for (let i = 0; i < places; i++) {
      const gap = i === 0 ? 0 : (gaps[i] ?? 0) * scale;
      position += gap;
      let p = position;
      const o = i * 3;
      if (look.closed) {
        p %= full;
        if (p < 0) p += full;
      } else if (p < 0) {
        endSpot(p, pts[0] ?? 0, pts[1] ?? 0, pts[2] ?? 0, pts[3] ?? 0, out, o, false);
        continue;
      } else if (p > full) {
        const e = curves * 6 - 2;
        endSpot(
          p - full,
          pts[e + 2] ?? 0,
          pts[e + 3] ?? 0,
          pts[e] ?? 0,
          pts[e + 1] ?? 0,
          out,
          o,
          true,
        );
        continue;
      }
      let c = 0;
      while (c < curves - 1 && p > (lengths[c] ?? 0)) c++;
      const before = c === 0 ? 0 : (lengths[c - 1] ?? 0);
      let u = (p - before) / ((lengths[c] ?? 0) - before);
      const b = c * 6;
      if (look.even) {
        // Even spacing: find u by distance along the curve's 10 flattened steps.
        if (c !== curve) {
          flatSteps(pts, b, steps);
          curve = c;
        }
        const along = u * (steps[9] ?? 0);
        let s = 0;
        while (s < 9 && along > (steps[s] ?? 0)) s++;
        const prev = s === 0 ? 0 : (steps[s - 1] ?? 0);
        u = (s + (along - prev) / ((steps[s] ?? 0) - prev)) * 0.1;
      }
      curveSpot(u, pts, b, out, o, tangent || (i > 0 && gap === 0));
    }
    return out;
  }

  /** Applied local matrix from the world matrix (its parent unchanged), children not redone. */
  private appliedFromWorld(i: number): void {
    const joint = this.data.joints[i];
    if (!joint) return;
    const w = this.world;
    const a = this.applied;
    const m = i * 6;
    const [pa, pb, pc, pd] = this.parentLinear(i);
    const det = pa * pd - pb * pc || 1e-9;
    const wa = w[m] ?? 1;
    const wb = w[m + 1] ?? 0;
    const wc = w[m + 2] ?? 0;
    const wd = w[m + 3] ?? 1;
    a[m] = (pd * wa - pb * wc) / det;
    a[m + 1] = (pd * wb - pb * wd) / det;
    a[m + 2] = (pa * wc - pc * wa) / det;
    a[m + 3] = (pa * wd - pc * wb) / det;
    if (joint.parent < 0) {
      const [rx, ry] = this.rootLocal(w[m + 4] ?? 0, w[m + 5] ?? 0);
      a[m + 4] = rx;
      a[m + 5] = ry;
    } else {
      const o = joint.parent * 6;
      const fa = w[o] ?? 1;
      const fb = w[o + 1] ?? 0;
      const fc = w[o + 2] ?? 0;
      const fd = w[o + 3] ?? 1;
      const fdet = fa * fd - fb * fc || 1e-9;
      const dx = (w[m + 4] ?? 0) - (w[o + 4] ?? 0);
      const dy = (w[m + 5] ?? 0) - (w[o + 5] ?? 0);
      a[m + 4] = (fd * dx - fb * dy) / fdet;
      a[m + 5] = (-fc * dx + fa * dy) / fdet;
    }
  }

  // ── dangles ──────────────────────────────────────────────────────────────

  private dangle(index: number, mode: DangleMode): void {
    const d = this.data.dangles[index];
    const s = this.dangles[index];
    if (!d || !s) return;
    const v = this.dangleSettings;
    const o = index * DS;
    const mix = v[o + MIX] ?? 0;
    const j = d.joint;
    const m = j * 6;
    const w = this.world;
    const ox = w[m + 4] ?? 0;
    const oy = w[m + 5] ?? 0;
    const angle = Math.atan2(w[m + 2] ?? 0, w[m] ?? 1);
    const len = this.data.joints[j]?.length ?? 0;
    const reach = Math.hypot(w[m] ?? 1, w[m + 2] ?? 0) * len;
    if (!s.ready || mode === "reset") {
      Object.assign(s, { ready: true, turn: 0, spin: 0, ux: 0, uy: 0, vx: 0, vy: 0, left: 0 });
      s.last = this.time;
      this.leave(s, ox, oy, ox, oy, angle, reach);
      return;
    }
    // A dangle mixed out sleeps: nothing moves, nothing is remembered, no time passes.
    if (mix === 0) return;
    const rx = ox + s.ux * d.x * mix;
    const ry = oy + s.uy * d.y * mix;
    if (mode === "hold") {
      // Paused or scrubbed: show the offsets as they are, and take this pose as the last one.
      this.place(j, rx, ry, s.turn * d.rotate * mix);
      this.leave(s, ox, oy, rx, ry, angle + s.turn * d.rotate * mix, reach);
      return;
    }
    const elapsed = Math.max(this.time - s.last, 0);
    s.left += Math.min(elapsed, CATCH_UP);
    s.last = this.time;
    const step = 1 / (d.fps > 0 ? d.fps : 60);
    let steps = 0;
    while (s.left >= step) {
      s.left -= step;
      steps++;
    }
    const inertia = v[o + INERTIA] ?? 0;
    const mass = Math.max(1e-6, v[o + MASS] ?? 1);
    const k = (v[o + STRENGTH] ?? 0) / mass / Math.max(0.05, this.dangleWeight);
    const damp = (v[o + DAMPING] ?? 0) ** (60 * step);
    const wind = (v[o + WIND] ?? 0) + this.wind;
    const gravity = (v[o + GRAVITY] ?? 0) + this.gravity;
    const ref = this.data.referenceScale || 100;
    // `limit` caps how far one frame's move can kick (units per second of frame time).
    const lim = d.limit * elapsed;
    const clamp = (x: number) => Math.min(lim, Math.max(-lim, x));
    let nx = ox;
    let ny = oy;
    if (d.x || d.y) {
      s.ux -= clamp(inertia * (ox - s.bx));
      s.uy -= clamp(inertia * (oy - s.by));
      const ax = (wind * ref) / mass;
      const ay = (-gravity * ref) / mass;
      for (let i = 0; i < steps; i++) {
        s.vx = damp * s.vx + (ax - k * s.ux) * step;
        s.vy = damp * s.vy + (ay - k * s.uy) * step;
        s.ux += s.vx * step;
        s.uy += s.vy * step;
      }
      nx = ox + s.ux * d.x * mix;
      ny = oy + s.uy * d.y * mix;
    }
    let turn = 0;
    if (d.rotate) {
      const share = d.rotate * mix;
      // The tip drawn last frame stays where it was, seen from the (limited) new origin.
      const fx = s.lx + clamp(nx - s.lx);
      const fy = s.ly + clamp(ny - s.ly);
      const stay = wrapRad(Math.atan2(s.ty - fy, s.tx - fx) - angle);
      s.turn += inertia * wrapRad(stay - s.turn * share);
      const pull = len / (ref * mass);
      for (let i = 0; i < steps; i++) {
        const at = angle + s.turn * share;
        const torque = -(gravity * Math.cos(at) + wind * Math.sin(at)) * pull;
        s.spin = damp * s.spin + (torque - k * s.turn) * step;
        s.turn += s.spin * step;
      }
      turn = s.turn * share;
    }
    this.leave(s, ox, oy, nx, ny, angle + turn, reach);
    this.place(j, nx, ny, turn);
  }

  /** Remembers this frame's pose for the next frame's inertia. */
  private leave(
    s: DangleState,
    bx: number,
    by: number,
    x: number,
    y: number,
    angle: number,
    reach: number,
  ): void {
    s.bx = bx;
    s.by = by;
    s.lx = x;
    s.ly = y;
    s.tx = x + Math.cos(angle) * reach;
    s.ty = y + Math.sin(angle) * reach;
  }

  /** Moves a joint's origin to (x, y) and turns it by `turn` radians, then its children. */
  private place(j: number, x: number, y: number, turn: number): void {
    const m = j * 6;
    if (turn === 0 && x === this.world[m + 4] && y === this.world[m + 5]) return;
    this.world[m + 4] = x;
    this.world[m + 5] = y;
    this.rotateWorld(j, turn * DEG);
    this.settle(j);
  }
}

// ── path helpers ─────────────────────────────────────────────────────────────

/** Length of one cubic (start at `b`, then two handles and the end) flattened to `n` equal steps. */
function flatLength(pts: Float64Array, b: number, n: number): number {
  let len = 0;
  let x0 = pts[b] ?? 0;
  let y0 = pts[b + 1] ?? 0;
  for (let k = 1; k <= n; k++) {
    const [x, y] = bezier(pts, b, k / n);
    len += Math.hypot(x - x0, y - y0);
    x0 = x;
    y0 = y;
  }
  return len;
}

/** Running lengths of one cubic over 10 equal steps. */
function flatSteps(pts: Float64Array, b: number, out: Float64Array): void {
  let len = 0;
  let x0 = pts[b] ?? 0;
  let y0 = pts[b + 1] ?? 0;
  for (let k = 1; k <= 10; k++) {
    const [x, y] = bezier(pts, b, k / 10);
    len += Math.hypot(x - x0, y - y0);
    out[k - 1] = len;
    x0 = x;
    y0 = y;
  }
}

function bezier(pts: Float64Array, b: number, t: number): [number, number] {
  const u = 1 - t;
  const k0 = u * u * u;
  const k1 = 3 * u * u * t;
  const k2 = 3 * u * t * t;
  const k3 = t * t * t;
  return [
    (pts[b] ?? 0) * k0 + (pts[b + 2] ?? 0) * k1 + (pts[b + 4] ?? 0) * k2 + (pts[b + 6] ?? 0) * k3,
    (pts[b + 1] ?? 0) * k0 +
      (pts[b + 3] ?? 0) * k1 +
      (pts[b + 5] ?? 0) * k2 +
      (pts[b + 7] ?? 0) * k3,
  ];
}

/** A spot on one cubic at bezier time u, with the tangent angle when asked. */
function curveSpot(
  u: number,
  pts: Float64Array,
  b: number,
  out: Float64Array,
  o: number,
  angle: boolean,
): void {
  const x1 = pts[b] ?? 0;
  const y1 = pts[b + 1] ?? 0;
  const cx1 = pts[b + 2] ?? 0;
  const cy1 = pts[b + 3] ?? 0;
  if (u === 0 || Number.isNaN(u)) {
    out[o] = x1;
    out[o + 1] = y1;
    out[o + 2] = Math.atan2(cy1 - y1, cx1 - x1);
    return;
  }
  const [x, y] = bezier(pts, b, u);
  out[o] = x;
  out[o + 1] = y;
  if (!angle) return;
  if (u < 0.001) {
    out[o + 2] = Math.atan2(cy1 - y1, cx1 - x1);
    return;
  }
  // Direction from the point on the quadratic one degree down (de Casteljau's last step).
  const v = 1 - u;
  const cx2 = pts[b + 4] ?? 0;
  const cy2 = pts[b + 5] ?? 0;
  const qx = x1 * v * v + cx1 * 2 * u * v + cx2 * u * u;
  const qy = y1 * v * v + cy1 * 2 * u * v + cy2 * u * u;
  out[o + 2] = Math.atan2(y - qy, x - qx);
}

/** A spot past an open path's end, straight along the end's handle line. */
function endSpot(
  past: number,
  x: number,
  y: number,
  hx: number,
  hy: number,
  out: Float64Array,
  o: number,
  after: boolean,
): void {
  // Before the start, the line runs from the start point toward its handle; after the end, from
  // the handle through the end point.
  const r = after ? Math.atan2(y - hy, x - hx) : Math.atan2(hy - y, hx - x);
  out[o] = x + past * Math.cos(r);
  out[o + 1] = y + past * Math.sin(r);
  out[o + 2] = r;
}
