import { keyAt, sample, sample1, stepAt } from "./curve";
import {
  CH,
  CHANNELS,
  type ClipData,
  type ClipEvent,
  DANGLE_KEYS,
  type DangleTrack,
  type Keys,
} from "./model";
import { type Rig, wrapDeg } from "./pose";

/**
 * How a clip mixes with what is already posed, per property (the player's crossfades). Without
 * it every property takes the clip's weight from what is posed now.
 */
export interface Mixing {
  /** Share of one property (see `propId`) this clip takes, 0..1. */
  alpha(prop: number): number;
  /** Whether a property mixes from its setup value instead of what is posed now. */
  fromSetup(prop: number): boolean;
  /** Before a property's first key: true holds what is posed, false goes to setup. */
  keepEarly: boolean;
  /** The clip is on its way out (scale keeps the posed sign; draw order goes back to setup). */
  out: boolean;
  /** Rotation memory per property: total turn so far and last difference (mixes keep their direction). */
  turns: Map<number, [number, number]>;
  /** Apply the clip's looks and draw order. */
  looks: boolean;
  order: boolean;
}

export interface ApplyOptions {
  /** 0..1: how much of this clip shows over what is already posed. */
  weight?: number;
  /** Only these joints (masks: an upper-body attack over a run). */
  mask?: Set<number> | null;
  /** Adds the clip's change from setup instead of replacing. */
  additive?: boolean;
  /** Also apply looks, colours, draw order, constraint mixes and deforms. */
  pieces?: boolean;
  /** Per-property mixing (the player); replaces `weight` for each property. */
  mixing?: Mixing;
}

/** Property kinds in `propId`. */
export const PROP = {
  joint: 0,
  color: 1,
  dark: 2,
  look: 3,
  reach: 4,
  follow: 5,
  path: 6,
  dangle: 7,
  order: 8,
  deform: 9,
} as const;
/** Joint track slots in `propId(PROP.joint, joint, slot)`. */
const SLOT = {
  rotate: 0,
  translate: 1,
  x: 2,
  y: 3,
  scale: 4,
  scaleX: 5,
  scaleY: 6,
  shear: 7,
  shearX: 8,
  shearY: 9,
} as const;

/** One number per animated property: kind, index (joint, piece…), sub (track slot). */
export function propId(kind: number, index: number, sub = 0): number {
  return (index * 16 + sub) * 16 + kind;
}

/** Properties a clip animates (for the player's hold rules). */
export function clipProps(clip: ClipData): Set<number> {
  const out = new Set<number>();
  for (const [j, track] of clip.joints) {
    for (const [name, slot] of Object.entries(SLOT)) {
      if (track[name as keyof typeof SLOT]) out.add(propId(PROP.joint, j, slot));
    }
  }
  for (const [p, track] of clip.pieces) {
    if (track.color) out.add(propId(PROP.color, p));
    if (track.dark) out.add(propId(PROP.dark, p));
    if (track.look) out.add(propId(PROP.look, p));
  }
  for (const r of clip.reaches.keys()) out.add(propId(PROP.reach, r));
  for (const f of clip.follows.keys()) out.add(propId(PROP.follow, f));
  for (const [p, track] of clip.paths ?? []) {
    if (track.position) out.add(propId(PROP.path, p, 0));
    if (track.spacing) out.add(propId(PROP.path, p, 1));
    if (track.mix) out.add(propId(PROP.path, p, 2));
  }
  for (const d of clip.dangles.keys()) out.add(propId(PROP.dangle, d));
  if (clip.drawOrder) out.add(propId(PROP.order, 0));
  clip.deforms.forEach((_, i) => {
    out.add(propId(PROP.deform, i));
  });
  return out;
}

const buf = new Float64Array(8);

/** Before its first key a track holds the setup value (as Spine does), not the first key. */
const early = (keys: Keys, t: number) => t < (keys.times[0] ?? 0);

interface Opts {
  w: number;
  add: boolean;
  m: Mixing | undefined;
}

/** Mixes `want` into a value: from `have` (or setup) by alpha. */
const toward = (have: number, setup: number, want: number, alpha: number, fromSetup: boolean) =>
  alpha >= 1 ? want : (fromSetup ? setup : have) + (want - (fromSetup ? setup : have)) * alpha;

/**
 * A rotation mixed by alpha, the way Spine keeps a mix turning one way: the first frame picks
 * the short way round, and later frames keep that direction even when the difference crosses
 * 180° (a joint swinging past the far side doesn't snap back), counting whole loops.
 */
function turnToward(r1: number, r2: number, alpha: number, memory: [number, number] | undefined) {
  let diff = wrapDeg(r2 - r1);
  if (diff === -180) diff = 180;
  if (!memory) return r1 + diff * alpha;
  let total: number;
  if (diff === 0) total = memory[0];
  else {
    let [lastTotal, lastDiff] = memory;
    const current = diff > 0;
    let dir = lastTotal >= 0;
    // Crossing 0 (not 180) between frames: keep turning, and a cross after a full turn is a loop.
    if (Math.sign(lastDiff) !== Math.sign(diff) && Math.abs(lastDiff) <= 90) {
      if (Math.abs(lastTotal) > 180) lastTotal += 360 * Math.sign(lastTotal);
      dir = current;
    }
    total = diff + lastTotal - (lastTotal % 360);
    if (dir !== current) total += 360 * Math.sign(lastTotal);
    memory[0] = total;
  }
  memory[1] = diff;
  return wrapDeg(r1 + total * alpha);
}

function mixChannel(
  rig: Rig,
  joint: number,
  ch: number,
  target: number,
  prop: number,
  o: Opts,
  angle: boolean,
): void {
  const at = joint * CHANNELS + ch;
  const have = rig.local[at] ?? 0;
  const base = rig.setup(joint, ch);
  const m = o.m;
  const weight = m ? m.alpha(prop) : o.w;
  if (weight <= 0) return;
  if (o.add) {
    const scale = ch === CH.scaleX || ch === CH.scaleY;
    rig.local[at] = scale
      ? have * (1 + (target / (base || 1) - 1) * weight)
      : have + (target - base) * weight;
    return;
  }
  // At full weight the value is set as is: `have + (target - have)` rounds a scale of -1e-16 to 0,
  // and a joint's angle at zero scale comes from exactly that noise (Spine sets it directly too).
  if (weight >= 1) {
    rig.local[at] = target;
    return;
  }
  const fromSetup = m?.fromSetup(prop) ?? false;
  const from = fromSetup ? base : have;
  if (angle) {
    if (!m) {
      rig.local[at] = have + wrapDeg(target - have) * weight;
      return;
    }
    let memory = m.turns.get(prop * 8 + ch);
    if (!memory) {
      memory = [0, 0];
      m.turns.set(prop * 8 + ch, memory);
      // First frame: the short way.
      memory[1] = wrapDeg(target - from);
      memory[0] = 0;
    }
    rig.local[at] = turnToward(from, target, weight, memory);
    return;
  }
  if (m && (ch === CH.scaleX || ch === CH.scaleY)) {
    // A flip (negative scale) happens at once, not by shrinking through 0: mixing out keeps the
    // posed sign, mixing in takes the key's.
    const sign = (v: number) => (v < 0 ? -1 : v > 0 ? 1 : 0);
    if (m.out) rig.local[at] = from + (Math.abs(target) * sign(from) - from) * weight;
    else {
      const b = Math.abs(from) * sign(target);
      rig.local[at] = b + (target - b) * weight;
    }
    return;
  }
  rig.local[at] = from + (target - from) * weight;
}

/** Before the first key: back to setup (or kept, by the mixing rules). */
function earlyJoint(rig: Rig, joint: number, chs: number[], prop: number, o: Opts): void {
  const m = o.m;
  if (o.add) return;
  if (!m) {
    for (const ch of chs)
      mixChannel(rig, joint, ch, rig.setup(joint, ch), prop, o, ch === CH.rotate);
    return;
  }
  if (m.fromSetup(prop)) {
    for (const ch of chs) rig.local[joint * CHANNELS + ch] = rig.setup(joint, ch);
    return;
  }
  if (m.keepEarly) return;
  const alpha = m.alpha(prop);
  for (const ch of chs) {
    const at = joint * CHANNELS + ch;
    const have = rig.local[at] ?? 0;
    const want = rig.setup(joint, ch);
    rig.local[at] =
      ch === CH.rotate ? have + wrapDeg(want - have) * alpha : have + (want - have) * alpha;
  }
}

function one(
  rig: Rig,
  joint: number,
  ch: number,
  keys: Keys | undefined,
  t: number,
  o: Opts,
  slot: number,
) {
  if (!keys || keys.times.length === 0) return;
  const prop = propId(PROP.joint, joint, slot);
  if (early(keys, t)) {
    earlyJoint(rig, joint, [ch], prop, o);
    return;
  }
  const base = rig.setup(joint, ch);
  const scale = ch === CH.scaleX || ch === CH.scaleY;
  const v = sample1(keys, t);
  mixChannel(rig, joint, ch, scale ? base * v : base + v, prop, o, ch === CH.rotate);
}

function two(
  rig: Rig,
  joint: number,
  chX: number,
  chY: number,
  keys: Keys | undefined,
  t: number,
  o: Opts,
  slot: number,
) {
  if (!keys || !sample(keys, t, buf)) return;
  const prop = propId(PROP.joint, joint, slot);
  if (early(keys, t)) {
    earlyJoint(rig, joint, [chX, chY], prop, o);
    return;
  }
  const scale = chX === CH.scaleX;
  const bx = rig.setup(joint, chX);
  const by = rig.setup(joint, chY);
  const vx = buf[0] ?? 0;
  const vy = buf[1] ?? 0;
  mixChannel(rig, joint, chX, scale ? bx * vx : bx + vx, prop, o, chX === CH.shearX);
  mixChannel(rig, joint, chY, scale ? by * vy : by + vy, prop, o, chY === CH.shearY);
}

/**
 * Mixes `n` keyed values into `state` (from `at`): before the first key toward `setup`. Without
 * mixing rules it moves from what is there by `weight`.
 */
function values(
  keys: Keys,
  t: number,
  state: Float64Array,
  at: number,
  setup: ArrayLike<number>,
  prop: number,
  o: Opts,
): void {
  if (!sample(keys, t, buf)) return;
  const m = o.m;
  const alpha = m ? m.alpha(prop) : o.w;
  if (alpha <= 0) return;
  const fromSetup = m?.fromSetup(prop) ?? false;
  if (early(keys, t)) {
    if (m && fromSetup) {
      for (let k = 0; k < keys.n; k++) state[at + k] = setup[k] ?? 0;
      return;
    }
    if (m?.keepEarly) return;
    for (let k = 0; k < keys.n; k++) buf[k] = setup[k] ?? 0;
  }
  for (let k = 0; k < keys.n; k++) {
    state[at + k] = toward(state[at + k] ?? 0, setup[k] ?? 0, buf[k] ?? 0, alpha, fromSetup);
  }
}

/** Poses a rig with a clip at time t (seconds). Joint channels blend by weight. */
export function applyClip(rig: Rig, clip: ClipData, t: number, options: ApplyOptions = {}): void {
  const weight = options.weight ?? 1;
  if (weight <= 0) return;
  const mask = options.mask ?? null;
  const m = options.mixing;
  const o: Opts = { w: weight, add: options.additive ?? false, m };
  for (const [joint, track] of clip.joints) {
    if (mask && !mask.has(joint)) continue;
    if (!rig.active[joint]) continue;
    one(rig, joint, CH.rotate, track.rotate, t, o, SLOT.rotate);
    two(rig, joint, CH.x, CH.y, track.translate, t, o, SLOT.translate);
    one(rig, joint, CH.x, track.x, t, o, SLOT.x);
    one(rig, joint, CH.y, track.y, t, o, SLOT.y);
    two(rig, joint, CH.scaleX, CH.scaleY, track.scale, t, o, SLOT.scale);
    one(rig, joint, CH.scaleX, track.scaleX, t, o, SLOT.scaleX);
    one(rig, joint, CH.scaleY, track.scaleY, t, o, SLOT.scaleY);
    two(rig, joint, CH.shearX, CH.shearY, track.shear, t, o, SLOT.shear);
    one(rig, joint, CH.shearX, track.shearX, t, o, SLOT.shearX);
    one(rig, joint, CH.shearY, track.shearY, t, o, SLOT.shearY);
  }
  if (options.pieces === false || o.add) return;
  const looks = m ? m.looks : weight >= 0.5;
  const ordered = m ? m.order : weight >= 0.5;
  for (const [piece, track] of clip.pieces) {
    if (mask && !mask.has(rig.data.pieces[piece]?.joint ?? -1)) continue;
    if (track.look && looks) {
      const look = stepAt(track.look, t);
      if (look !== undefined) rig.looks[piece] = look;
    }
    if (track.color) {
      values(
        track.color,
        t,
        rig.colors,
        piece * 4,
        rig.setupColor(piece),
        propId(PROP.color, piece),
        o,
      );
    }
    const setupDark = rig.data.pieces[piece]?.dark;
    if (track.dark && setupDark) {
      values(track.dark, t, rig.darks, piece * 3, setupDark, propId(PROP.dark, piece), o);
    }
  }
  if (mask) return;
  for (const [reach, keys] of clip.reaches) {
    const setup = rig.data.reaches[reach];
    if (!setup || !keys.times.length) continue;
    const r = reach * 3;
    values(
      keys,
      t,
      rig.reachState,
      r,
      [setup.mix, setup.softness, setup.bend],
      propId(PROP.reach, reach),
      o,
    );
    // Bend holds until the next key (it does not flip halfway between keys).
    const held = early(keys, t)
      ? setup.bend
      : keys.values[Math.max(0, keyAt(keys.times, t)) * 3 + 2];
    const alpha = m ? m.alpha(propId(PROP.reach, reach)) : weight;
    if (alpha >= 0.5) rig.reachState[r + 2] = (held ?? 1) >= 0 ? 1 : -1;
  }
  for (const [follow, keys] of clip.follows) {
    const f = rig.data.follows[follow]?.mix;
    if (!f) continue;
    const setup = [f.rotate, f.x, f.y, f.scaleX, f.scaleY, f.shearY];
    values(keys, t, rig.followMix, follow * 6, setup, propId(PROP.follow, follow), o);
  }
  for (const [path, track] of clip.paths ?? []) {
    const d = rig.data.paths?.[path];
    if (!d) continue;
    const at = path * 5;
    if (track.position)
      values(track.position, t, rig.pathState, at, [d.position], propId(PROP.path, path, 0), o);
    if (track.spacing)
      values(track.spacing, t, rig.pathState, at + 1, [d.spacing], propId(PROP.path, path, 1), o);
    if (track.mix) {
      const setup = [d.mix.rotate, d.mix.x, d.mix.y];
      values(track.mix, t, rig.pathState, at + 2, setup, propId(PROP.path, path, 2), o);
    }
  }
  for (const [dangle, track] of clip.dangles) {
    const w = m ? m.alpha(propId(PROP.dangle, dangle)) : weight;
    dangleKeys(rig, dangle, track, t, w, false);
  }
  if (clip.danglesAll) {
    for (let d = 0; d < rig.data.dangles.length; d++) {
      dangleKeys(rig, d, clip.danglesAll, t, m ? m.alpha(propId(PROP.dangle, d)) : weight, true);
    }
  }
  if (clip.drawOrder) {
    if (ordered) {
      const order = stepAt(clip.drawOrder, t);
      rig.order = order ?? rig.data.pieces.map((_, i) => i);
    } else if (m?.out && m.fromSetup(propId(PROP.order, 0))) {
      rig.order = rig.data.pieces.map((_, i) => i);
    }
  }
  clip.deforms.forEach((d, i) => {
    const keys = d.keys;
    if (keys.times.length === 0) return;
    const key = `${d.piece}|${d.look}`;
    let out = rig.deform.get(key);
    if (!out || out.length !== keys.n) {
      out = new Float64Array(keys.n);
      rig.deform.set(key, out);
    }
    const prop = propId(PROP.deform, i);
    const alpha = m ? m.alpha(prop) : weight;
    if (alpha <= 0) return;
    const fromSetup = m?.fromSetup(prop) ?? false;
    const tmp = new Float64Array(keys.n);
    if (!early(keys, t)) sample(keys, t, tmp);
    for (let k = 0; k < keys.n; k++) out[k] = toward(out[k] ?? 0, 0, tmp[k] ?? 0, alpha, fromSetup);
  });
}

/** Keyed dangle settings (mix, inertia, strength…); `all` keys only reach the settings a dangle marks global. */
function dangleKeys(
  rig: Rig,
  dangle: number,
  track: DangleTrack,
  t: number,
  weight: number,
  all: boolean,
): void {
  const d = rig.data.dangles[dangle];
  if (!d) return;
  DANGLE_KEYS.forEach((key, k) => {
    const keys = track[key];
    if (!keys?.times.length || (all && !d.global?.includes(key))) return;
    const o = dangle * DANGLE_KEYS.length + k;
    const have = rig.dangleSettings[o] ?? 0;
    const v = early(keys, t) ? d[key] : sample1(keys, t);
    rig.dangleSettings[o] = have + (v - have) * weight;
  });
}

/** Joints a clip moves. */
export function jointsOf(clip: ClipData): Set<number> {
  return new Set(clip.joints.keys());
}

/** Events with `from < t <= to` (seconds); handles wrap when the clip loops. */
export function eventsBetween(
  clip: ClipData,
  from: number,
  to: number,
  loop: boolean,
): ClipEvent[] {
  return clip.events.filter((e) => crossed(e.t, clip.length, from, to, loop));
}

/** Whether play from `from` to `to` (seconds) passes clip time `at`; handles loop wraps. */
export function crossed(
  at: number,
  length: number,
  from: number,
  to: number,
  loop: boolean,
): boolean {
  if (to <= from) return false;
  if (!loop || length <= 0) return at > from && at <= to;
  // Before the start (-1: never applied) only the first pass counts.
  for (let l = from < 0 ? 0 : Math.floor(from / length); l <= Math.floor(to / length); l++) {
    const t = l * length + at;
    if (t > from && t <= to) return true;
  }
  return false;
}

/** Restarts the dangles a clip's reset keys hit between `from` and `to`. */
export function resetsBetween(
  rig: Rig,
  clip: ClipData,
  from: number,
  to: number,
  loop: boolean,
): void {
  const hit = (times?: number[]) =>
    times?.some((t) => crossed(t, clip.length, from, to, loop)) ?? false;
  if (hit(clip.danglesAll?.resets)) rig.resetDangles();
  for (const [d, track] of clip.dangles) if (hit(track.resets)) rig.resetDangle(d);
}
