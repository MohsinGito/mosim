/**
 * The goal solver (doc 19): a pose written as goals ("right hand here in the chest's space,
 * left foot pinned, look back") becomes joint channels. Pulling a hand past its reach turns the
 * chest, then moves the hip; pinned feet stay where they were.
 */

import type { BuiltBody, Template } from "./body";
import type { Pt } from "./geom";
import { CH, CHANNELS } from "./model";
import { Rig, wrapDeg } from "./pose";

export interface Goal {
  to?: Pt;
  in?: string;
  pin?: boolean;
  look?: string;
  rotate?: number;
  turn?: number;
  x?: number;
  y?: number;
  scale?: [number, number];
  /** Slant in degrees: one number for x, or [x, y] (doc 19, engine split). */
  shear?: number | [number, number];
}

export type Goals = Record<string, Goal>;

/** Head gaze words → degrees (counter-clockwise). */
export const GAZE: Record<string, number> = { back: 24, up: 16, down: -16, forward: 0, ahead: 0 };

export interface Handle {
  name: string;
  joint: number;
  chain: number[];
  in: number;
  pin: boolean;
  body: boolean;
  tip: boolean;
  /** Bend side of a two-joint chain in the stance: 1 or -1. */
  bend: number;
}

/** Goals written for a body `unit` px tall (library moves, test poses), scaled by `k`. */
export function scaleGoals(goals: Goals, k: number): Goals {
  if (k === 1) return goals;
  const out: Goals = {};
  for (const [name, g] of Object.entries(goals)) {
    if (!g || typeof g !== "object") continue;
    out[name] = {
      ...g,
      ...(g.to ? { to: [g.to[0] * k, g.to[1] * k] as Pt } : {}),
      ...(g.x !== undefined ? { x: g.x * k } : {}),
      ...(g.y !== undefined ? { y: g.y * k } : {}),
    };
  }
  return out;
}

export interface PoseState {
  /** Local channels for every joint (CHANNELS per joint). */
  local: Float64Array;
  /** Pinned handles: world position held. */
  pins: Map<string, Pt>;
  /** Look shown per piece index (only changed ones). */
  looks: Map<number, string | null>;
  /** World position of each handle (joint origin, or tip for tip handles). */
  at: Map<string, Pt>;
  /** Goals the solver could not meet ("hand.r out of reach by 12 px"). */
  notes: string[];
}

const DEG = 180 / Math.PI;

export class Poser {
  readonly rig: Rig;
  readonly built: BuiltBody;
  readonly template: Template;
  readonly handles: Handle[];
  readonly setupAngle: Float64Array;
  /** Joint depth in its template chain (overlap). */
  readonly depth: Map<number, number>;
  private readonly lookIndex: Map<number, Map<string, number[]>>;

  constructor(built: BuiltBody, template: Template) {
    this.built = built;
    this.template = template;
    this.rig = new Rig(built.rig);
    this.rig.update(0, "off");
    const n = built.rig.joints.length;
    this.setupAngle = new Float64Array(n);
    for (let i = 0; i < n; i++) this.setupAngle[i] = this.rig.angle(i);
    // The body's own handles join the template's (same name: the body's wins).
    const own = new Set(built.handles.map((h) => h.name));
    this.handles = [...template.handles.filter((h) => !own.has(h.name)), ...built.handles]
      .map((h) => {
        const joint = built.joint(h.joint);
        const chain = (h.chain ?? []).map((c) => built.joint(c)).filter((i) => i >= 0);
        let bend = 1;
        if (chain.length === 2) {
          const [u, l] = chain as [number, number];
          const pu = this.rig.origin(u);
          const pl = this.rig.origin(l);
          const pe = this.rig.origin(joint);
          const cross = (pl[0] - pu[0]) * (pe[1] - pl[1]) - (pl[1] - pu[1]) * (pe[0] - pl[0]);
          bend = cross >= 0 ? 1 : -1;
        }
        return {
          name: h.name,
          joint,
          chain,
          in: built.joint(h.in ?? template.joints[0]?.name ?? "root"),
          pin: h.pin ?? false,
          body: h.body ?? false,
          tip: h.tip ?? false,
          bend,
        };
      })
      .filter((h) => h.joint >= 0);
    this.depth = new Map();
    for (const chain of template.chains) {
      chain.forEach((name, k) => {
        const i = built.joint(name);
        if (i >= 0) this.depth.set(i, k);
      });
    }
    // Pieces by joint and look name (hand looks, eyes, mouths).
    this.lookIndex = new Map();
    built.rig.pieces.forEach((p, i) => {
      // Looks from every outfit (a gauntlet's fist works while the knight outfit is worn).
      const names = new Set<string>();
      for (const o of built.rig.outfits) for (const n of o.looks.get(i)?.keys() ?? []) names.add(n);
      for (const look of names) {
        let byLook = this.lookIndex.get(p.joint);
        if (!byLook) {
          byLook = new Map();
          this.lookIndex.set(p.joint, byLook);
        }
        const list = byLook.get(look) ?? [];
        list.push(i);
        byLook.set(look, list);
      }
    });
  }

  handle(name: string): Handle | undefined {
    return this.handles.find((h) => h.name === name);
  }

  /** The stance: setup channels, feet pinned where they stand. */
  stance(): PoseState {
    this.rig.pose();
    this.rig.update(0, "off");
    const state: PoseState = {
      local: new Float64Array(this.rig.local),
      pins: new Map(),
      looks: new Map(),
      at: new Map(),
      notes: [],
    };
    this.record(state);
    for (const h of this.handles) {
      if (h.pin) state.pins.set(h.name, state.at.get(h.name) ?? [0, 0]);
    }
    return state;
  }

  /** Puts a state on the rig (world updated, dangles untouched). */
  apply(state: PoseState): void {
    this.rig.local.set(state.local);
    this.rig.update(0, "off");
  }

  private record(state: PoseState): void {
    state.at.clear();
    for (const h of this.handles) {
      state.at.set(h.name, h.tip ? this.rig.tip(h.joint) : this.rig.origin(h.joint));
    }
  }

  /** A world point from a goal's `to`, in the space of joint `space` (turning with it). */
  target(to: Pt, space: number): Pt {
    const [ox, oy] = this.rig.origin(space);
    const turn = ((this.rig.angle(space) - (this.setupAngle[space] ?? 0)) * Math.PI) / 180;
    const c = Math.cos(turn);
    const s = Math.sin(turn);
    return [ox + to[0] * c - to[1] * s, oy + to[0] * s + to[1] * c];
  }

  /** The inverse of `target`: a world point as a goal `to` in a joint's space. */
  toSpace(world: Pt, space: number): Pt {
    const [ox, oy] = this.rig.origin(space);
    const turn = (-(this.rig.angle(space) - (this.setupAngle[space] ?? 0)) * Math.PI) / 180;
    const dx = world[0] - ox;
    const dy = world[1] - oy;
    return [
      Math.round((dx * Math.cos(turn) - dy * Math.sin(turn)) * 10) / 10,
      Math.round((dx * Math.sin(turn) + dy * Math.cos(turn)) * 10) / 10,
    ];
  }

  private set(joint: number, ch: number, value: number): void {
    this.rig.local[joint * CHANNELS + ch] = value;
  }

  private get(joint: number, ch: number): number {
    return this.rig.local[joint * CHANNELS + ch] ?? 0;
  }

  /** Solves `goals` on top of `prev` (or the stance). */
  solve(goals: Goals, prev: PoseState | null = null): PoseState {
    const base = prev ?? this.stance();
    const rig = this.rig;
    rig.local.set(base.local);
    const looks = new Map(base.looks);
    const pins = new Map(base.pins);
    const notes: string[] = [];
    const ik: { h: Handle; target: Pt; pinned: boolean }[] = [];

    // 1. Body: shifts, turns, joint angles, scale.
    for (const [name, goal] of Object.entries(goals)) {
      if (!goal || typeof goal !== "object") continue;
      const h = this.handle(name);
      const joint = h ? h.joint : this.built.joint(name);
      if (joint < 0) continue;
      if (h?.chain.length && (goal.to || goal.pin !== undefined)) continue;
      if (goal.x !== undefined) this.set(joint, CH.x, rig.setup(joint, CH.x) + goal.x);
      if (goal.y !== undefined) this.set(joint, CH.y, rig.setup(joint, CH.y) + goal.y);
      const turn = goal.turn ?? goal.rotate;
      if (turn !== undefined) this.set(joint, CH.rotate, rig.setup(joint, CH.rotate) + turn);
      if (goal.scale) {
        // `scale` is [wide, tall] on screen; a joint's own x runs along its bone, so an upright
        // bone (a blob's hip) takes the two the other way round.
        const a = ((this.setupAngle[joint] ?? 0) * Math.PI) / 180;
        const upright = Math.abs(Math.sin(a)) > Math.abs(Math.cos(a));
        const [sx, sy] = upright ? [goal.scale[1], goal.scale[0]] : goal.scale;
        this.set(joint, CH.scaleX, rig.setup(joint, CH.scaleX) * sx);
        this.set(joint, CH.scaleY, rig.setup(joint, CH.scaleY) * sy);
      }
      if (goal.shear !== undefined) {
        const [hx, hy] = typeof goal.shear === "number" ? [goal.shear, 0] : goal.shear;
        this.set(joint, CH.shearX, rig.setup(joint, CH.shearX) + hx);
        this.set(joint, CH.shearY, rig.setup(joint, CH.shearY) + hy);
      }
      if (
        goal.look &&
        GAZE[goal.look] !== undefined &&
        turn === undefined &&
        !this.hasLook(joint, goal.look)
      ) {
        this.set(joint, CH.rotate, rig.setup(joint, CH.rotate) + (GAZE[goal.look] ?? 0));
      }
    }
    rig.update(0, "off");

    // 2. Hands, feet and tips.
    for (const h of this.handles) {
      if (h.body) continue;
      const goal = goals[h.name];
      if (goal?.to) {
        const space = goal.in ? this.built.joint(goal.in) : h.in;
        const target = this.target(goal.to, space >= 0 ? space : h.in);
        const pinned = goal.pin ?? h.pin;
        ik.push({ h, target, pinned });
        if (pinned) pins.set(h.name, target);
        else pins.delete(h.name);
      } else if (goal?.pin === false) {
        pins.delete(h.name);
      } else if (goal?.pin === true || (h.chain.length && pins.has(h.name))) {
        const held = pins.get(h.name) ?? base.at.get(h.name) ?? this.rig.origin(h.joint);
        pins.set(h.name, held);
        ik.push({ h, target: held, pinned: true });
      }
      if (goal?.rotate !== undefined && !goal.to) {
        this.set(h.joint, CH.rotate, rig.setup(h.joint, CH.rotate) + goal.rotate);
      }
    }
    rig.update(0, "off");
    // Hands first (they may drag the chest and hip), then pinned feet follow the new hip.
    const free = ik.filter((x) => !x.pinned);
    const planted = ik.filter((x) => x.pinned);
    for (const { h, target } of free) {
      if (h.tip) {
        this.aimTip(h.joint, target);
        continue;
      }
      // Hands drag the body along; free feet just reach.
      const short = h.pin ? 0 : this.reachDrag(h, target);
      if (short > 1) notes.push(`${h.name} out of reach by ${Math.round(short)} px`);
      this.reachChain(h, target);
    }
    for (const { h, target } of planted) {
      this.reachChain(h, target);
      const end = this.rig.origin(h.joint);
      const miss = Math.hypot(end[0] - target[0], end[1] - target[1]);
      if (miss > 2) notes.push(`${h.name} can't reach its pin (${Math.round(miss)} px short)`);
    }

    // 3. Looks.
    for (const [name, goal] of Object.entries(goals)) {
      if (!goal?.look) continue;
      const h = this.handle(name);
      const joint = h ? h.joint : this.built.joint(name);
      if (joint < 0) continue;
      if (GAZE[goal.look] !== undefined && !this.hasLook(joint, goal.look)) continue;
      this.setLook(joint, goal.look, looks);
    }

    const state: PoseState = {
      local: new Float64Array(rig.local),
      pins,
      looks,
      at: new Map(),
      notes,
    };
    this.record(state);
    return state;
  }

  private hasLook(joint: number, look: string): boolean {
    return Boolean(this.lookIndex.get(joint)?.has(look));
  }

  /** Shows `look` on the joint's pieces that have it; "open"/"default" goes back to each piece's own. */
  private setLook(joint: number, look: string, looks: Map<number, string | null>): void {
    const byLook = this.lookIndex.get(joint);
    if (!byLook) return;
    const hit = byLook.get(look);
    if (hit) {
      for (const p of hit) looks.set(p, look);
      return;
    }
    if (look === "open" || look === "default") {
      for (const list of byLook.values()) {
        for (const p of list) looks.set(p, this.built.rig.pieces[p]?.name ?? null);
      }
    }
  }

  /** Turns a joint so its tip points at a world target. */
  aimTip(joint: number, target: Pt): void {
    const [ox, oy] = this.rig.origin(joint);
    const want = Math.atan2(target[1] - oy, target[0] - ox) * DEG;
    const have = this.rig.angle(joint);
    this.set(joint, CH.rotate, this.get(joint, CH.rotate) + wrapDeg(want - have));
    this.rig.update(0, "off");
  }

  /** Chain length from its first joint to the handle. */
  private reach(h: Handle): number {
    let total = 0;
    const joints = [...h.chain, h.joint];
    for (let i = 0; i + 1 < joints.length; i++) {
      const a = this.rig.origin(joints[i] ?? 0);
      const b = this.rig.origin(joints[i + 1] ?? 0);
      total += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    return total;
  }

  /**
   * When a hand can't reach, turn the joint above the chain (the chest) toward the target, then
   * shift the hip. Returns how far it still falls short.
   */
  private reachDrag(h: Handle, target: Pt): number {
    const first = h.chain[0];
    if (first === undefined) return 0;
    const reach = this.reach(h) * 0.995;
    const gap = () => {
      const o = this.rig.origin(first);
      return Math.hypot(target[0] - o[0], target[1] - o[1]) - reach;
    };
    if (gap() <= 0) return 0;
    const body = this.built.rig.joints[first]?.parent ?? -1;
    if (body >= 0 && this.handles.some((x) => x.body && x.joint === body)) {
      const start = this.get(body, CH.rotate);
      let best = start;
      let bestGap = gap();
      for (const dir of [1, -1]) {
        for (let d = 2; d <= 30; d += 2) {
          this.set(body, CH.rotate, start + dir * d);
          this.rig.update(0, "off");
          const g = gap();
          if (g < bestGap) {
            bestGap = g;
            best = start + dir * d;
          }
          if (g <= 0) break;
        }
      }
      this.set(body, CH.rotate, best);
      this.rig.update(0, "off");
    }
    let short = gap();
    const hip = this.handles.find((x) => x.body && x.name === "hip");
    if (short > 0 && hip) {
      const o = this.rig.origin(first);
      const dx = target[0] - o[0];
      const dy = target[1] - o[1];
      const d = Math.hypot(dx, dy) || 1;
      const move = Math.min(short, reach * 0.6);
      this.set(hip.joint, CH.x, this.get(hip.joint, CH.x) + (dx / d) * move);
      this.set(hip.joint, CH.y, this.get(hip.joint, CH.y) + (dy / d) * move);
      this.rig.update(0, "off");
      short = gap();
    }
    return Math.max(0, short);
  }

  /** Two-joint (or one-joint) IK on local rotations, keeping the stance's bend side. */
  reachChain(h: Handle, target: Pt): void {
    const rig = this.rig;
    if (h.chain.length === 1) {
      const u = h.chain[0] ?? 0;
      const pu = rig.origin(u);
      const pe = rig.origin(h.joint);
      const want = Math.atan2(target[1] - pu[1], target[0] - pu[0]);
      const have = Math.atan2(pe[1] - pu[1], pe[0] - pu[0]);
      this.set(u, CH.rotate, this.get(u, CH.rotate) + wrapDeg((want - have) * DEG));
      rig.update(0, "off");
      return;
    }
    if (h.chain.length < 2) return;
    const [u, l] = h.chain as [number, number];
    const pu = rig.origin(u);
    const pl = rig.origin(l);
    const pe = rig.origin(h.joint);
    const a = Math.hypot(pl[0] - pu[0], pl[1] - pu[1]);
    const b = Math.hypot(pe[0] - pl[0], pe[1] - pl[1]);
    if (a < 1e-6 || b < 1e-6) return;
    let d = Math.hypot(target[0] - pu[0], target[1] - pu[1]);
    d = Math.max(Math.abs(a - b) + 1e-3, Math.min(a + b - 1e-3, d));
    const cosA = Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d)));
    const angA = Math.acos(cosA) * DEG;
    const toT = Math.atan2(target[1] - pu[1], target[0] - pu[0]) * DEG;
    // bend 1: the chain turns counter-clockwise at the middle joint → upper bone sits clockwise.
    const wantUL = toT - h.bend * angA;
    const haveUL = Math.atan2(pl[1] - pu[1], pl[0] - pu[0]) * DEG;
    this.set(u, CH.rotate, this.get(u, CH.rotate) + wrapDeg(wantUL - haveUL));
    rig.update(0, "off");
    const ql = rig.origin(l);
    const qe = rig.origin(h.joint);
    const wantLE = Math.atan2(target[1] - ql[1], target[0] - ql[0]) * DEG;
    const haveLE = Math.atan2(qe[1] - ql[1], qe[0] - ql[0]) * DEG;
    this.set(l, CH.rotate, this.get(l, CH.rotate) + wrapDeg(wantLE - haveLE));
    rig.update(0, "off");
  }
}
