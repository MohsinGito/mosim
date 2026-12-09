/**
 * Moves (doc 19): key poses with roles and spacing, feel sliders, fine curves, overlap and beats,
 * baked frame by frame into a clip the rig player plays. Pinned feet are solved every frame so
 * they never slide; everything else moves through the poses' joint angles (arcs, not lines).
 */

import { TINT_SUFFIX } from "./body";
import type { Pt } from "./geom";
import { type CurveKey, type CurveSet, hexColor, keyValue, sortKeys } from "./keys";
import {
  CH,
  CHANNELS,
  type ClipData,
  type ClipEvent,
  emptyClip,
  type JointTrack,
  type Keys,
  keysOf,
  LINEAR,
  STEPPED,
  type StepKeys,
} from "./model";
import { wrapDeg } from "./pose";
import { ruleLooks, steady } from "./rules";
import { type Goal, type Goals, type Poser, type PoseState, scaleGoals } from "./solve";

/** Time inside a loop of `length` (one `%`: the usual `(t % l + l) % l` rounds up at key times). */
function wrapTime(t: number, length: number): number {
  const r = t % length;
  return r < 0 ? r + length : r;
}

export type Spacing = "snap" | "smooth" | "hold" | "linear" | [number, number, number, number];

export type PoseRole =
  | "ready"
  | "anticipation"
  | "contact"
  | "extreme"
  | "overshoot"
  | "breakdown"
  | "settle"
  | "pass"
  | "down"
  | "up"
  | "hold";

export const ROLES: PoseRole[] = [
  "ready",
  "anticipation",
  "contact",
  "extreme",
  "overshoot",
  "breakdown",
  "settle",
  "pass",
  "down",
  "up",
  "hold",
];

export interface PoseFile {
  at: number;
  role?: PoseRole;
  spacing?: Spacing;
  label?: string;
  note?: string;
  [goal: string]: Goal | number | string | Spacing | undefined;
}

export interface Beat {
  at: number;
  moment?: string;
  sound?: string;
  fx?: string;
  on?: string;
  for?: number;
  signal?: string;
  flash?: string;
  camera?: number;
}

export interface Feel {
  speed?: number;
  snap?: number;
  weight?: number;
  size?: number;
  overlap?: number;
}

export type MoveKind = "loop" | "action" | "reaction";

/** An additive layer of curves over the whole move (breathing, a shake), muted or weighted. */
export interface MoveLayer {
  name: string;
  curves: CurveSet;
  /** 0..2, default 1. */
  weight?: number;
  mute?: boolean;
}

/** A colour key: `[frame, "#rrggbb" | "#rrggbbaa"]`, linear to the next, or held with "step". */
export type ColorKey =
  | [number, string]
  | [number, string, "step"]
  | [number, string, string]
  | [number, string, string, "step"];

/** A look key: the look a piece shows from this frame on, or null to hide it. */
export type LookKey = [number, string | null];

/** Whether a colour key holds until the next. */
export function colorHeld(k: ColorKey): boolean {
  return k[2] === "step" || k[3] === "step";
}

/** A colour key's dark (shadow) tint `#rrggbb`, if it has one (doc 19, engine split). */
export function colorDark(k: ColorKey): string | undefined {
  return k[2] !== undefined && k[2] !== "step" ? k[2] : undefined;
}

/** A colour key from its parts. */
export function colorKey(frame: number, light: string, dark?: string, held = false): ColorKey {
  if (dark) return held ? [frame, light, dark, "step"] : [frame, light, dark];
  return held ? [frame, light, "step"] : [frame, light];
}

/**
 * A draw-order key (held until the next): pieces brought to the front or sent to the back,
 * or drawn just above another piece. A key with none of them goes back to the body's order.
 */
export interface OrderKey {
  at: number;
  front?: string[];
  back?: string[];
  above?: Record<string, string>;
}

export interface MoveFile {
  name: string;
  kind: MoveKind;
  fps?: number;
  length: number;
  from?: string;
  template?: string;
  feel?: Feel;
  poses: PoseFile[];
  /** Fine adjustments on top of the poses: they ease to 0 at the poses around them. */
  curves?: CurveSet;
  /** Additive layers over the whole move. */
  layers?: MoveLayer[];
  offsets?: Record<string, number>;
  mask?: string[];
  /** Plays on top of another move, adding its change from stance (breathing, hit flinch). */
  additive?: boolean;
  /** Piece (or "*" for every piece) → colour keys. */
  colors?: Record<string, ColorKey[]>;
  /** Piece → look keys `[frame, look]`, each held until the next (null hides the piece). */
  looks?: Record<string, LookKey[]>;
  /** Draw-order keys. */
  order?: OrderKey[];
  /** Shape keys by `piece.shape` (doc 19, engine split): weight keys, 0 = none, 1 = the full shape. */
  shapes?: Record<string, CurveKey[]>;
  /** Path name → position keys (0..1 along the line) (doc 19, engine split). */
  paths?: Record<string, CurveKey[]>;
  /**
   * Follow name (a body follow) → mix keys [frame, mix]: every amount the follow copies is set to
   * the value (0 lets go, 1 copies, -1 mirrors a turn).
   */
  follows?: Record<string, CurveKey[]>;
  beats?: Beat[];
  notes?: string;
}

const POSE_KEYS = new Set(["at", "role", "spacing", "label", "note"]);

/** A pose's goals (everything but at/role/spacing/label/note). */
export function goalsOf(pose: PoseFile): Goals {
  const out: Goals = {};
  for (const [k, v] of Object.entries(pose)) {
    if (POSE_KEYS.has(k) || !v || typeof v !== "object" || Array.isArray(v)) continue;
    out[k] = v as Goal;
  }
  return out;
}

/** CSS-style cubic bezier (x1, y1, x2, y2) on 0..1. */
export function ease(curve: [number, number, number, number], u: number): number {
  const [x1, y1, x2, y2] = curve;
  const cub = (a: number, b: number, s: number) =>
    3 * a * s * (1 - s) ** 2 + 3 * b * s * s * (1 - s) + s ** 3;
  let lo = 0;
  let hi = 1;
  let s = u;
  for (let i = 0; i < 20; i++) {
    const x = cub(x1, x2, s);
    if (Math.abs(x - u) < 1e-5) break;
    if (x < u) lo = s;
    else hi = s;
    s = (lo + hi) / 2;
  }
  return cub(y1, y2, s);
}

export const SPACING_CURVES: Record<
  Exclude<Spacing, unknown[]>,
  [number, number, number, number] | null
> = {
  linear: [0, 0, 1, 1],
  smooth: [0.42, 0, 0.58, 1],
  snap: [0.08, 0.72, 0.22, 1],
  hold: null,
};

/** How far (0..1) a gap with this spacing has gone at u (0..1). */
export function spaced(spacing: Spacing | undefined, u: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  const s = spacing ?? "smooth";
  if (Array.isArray(s)) return ease(s, u);
  const c = SPACING_CURVES[s];
  return c ? ease(c, u) : 0;
}

/** 0.5 → 1. */
const around = (v: number | undefined, span: number) => 1 + ((v ?? 0.5) - 0.5) * span;

export interface TimedPose {
  /** Index in the move's pose list. */
  index: number;
  at: number;
  /** Amplitude from stance. */
  amp: number;
  pose: PoseFile;
}

/** Feel sliders → pose times, amplitudes and the move's length (frames, may be fractional). */
export function feelTiming(move: MoveFile): { poses: TimedPose[]; length: number } {
  const feel = move.feel ?? {};
  const sorted = move.poses
    .map((pose, index) => ({ pose, index }))
    .sort((a, b) => a.pose.at - b.pose.at);
  const speed = 2 ** ((0.5 - (feel.speed ?? 0.5)) * 2);
  const snap = Math.max(0.35, Math.min(1.6, 1 - ((feel.snap ?? 0.5) - 0.5) * 1.3));
  const weight = feel.weight ?? 0.5;
  const size = around(feel.size, 1.2);
  // Gaps between poses, reshaped.
  const at = sorted.map((p) => p.pose.at);
  const gaps: number[] = [];
  for (let i = 1; i < at.length; i++) gaps.push((at[i] ?? 0) - (at[i - 1] ?? 0));
  const tail = move.length - (at[at.length - 1] ?? 0);
  for (let i = 0; i < gaps.length; i++) {
    const into = sorted[i + 1]?.pose;
    if (!into) continue;
    const g = gaps[i] ?? 0;
    const snappy = into.role === "contact" || into.role === "extreme" || into.spacing === "snap";
    if (snappy) {
      const next = Math.max(0.5, g * snap);
      gaps[i] = next;
      // The time saved goes to the hold after the hit.
      if (i + 1 < gaps.length) gaps[i + 1] = (gaps[i + 1] ?? 0) + (g - next);
    }
    if (into.role === "anticipation") gaps[i] = (gaps[i] ?? 0) * around(weight, 0.8);
    if (into.role === "settle") gaps[i] = (gaps[i] ?? 0) * around(weight, 1.2);
  }
  const poses: TimedPose[] = [];
  let t = (at[0] ?? 0) * speed;
  sorted.forEach((p, i) => {
    if (i > 0) t += (gaps[i - 1] ?? 0) * speed;
    const anticipation = p.pose.role === "anticipation" ? around(weight, 1) : 1;
    poses.push({ index: p.index, at: t, amp: size * anticipation, pose: p.pose });
  });
  let length = t + Math.max(0, tail) * speed;
  if (move.kind === "loop") {
    // Loops keep their length (times scale to fit).
    const want = move.length * speed;
    const k = length > 0 ? want / length : 1;
    for (const p of poses) p.at *= k;
    length = want;
  }
  return { poses, length: Math.max(1, length) };
}

export interface BakedMove {
  clip: ClipData;
  fps: number;
  /** Frames (rounded up). */
  frames: number;
  /** Solved key poses, in time order. */
  poses: (TimedPose & { state: PoseState })[];
  /** Local channels per frame (frames + 1 entries). */
  locals: Float64Array[];
  /** Handle world positions per frame (arcs). */
  arcs: Map<string, Pt[]>;
  /** Solver notes per pose index ("hand.r out of reach…"). */
  notes: Map<number, string[]>;
  /** Weight slider → dangle heaviness (0.5..1.5). */
  dangleWeight: number;
}

const ROTATE_LIKE = new Set<number>([CH.rotate, CH.shearX, CH.shearY]);

function lerpLocal(a: Float64Array, b: Float64Array, t: number, out: Float64Array): void {
  for (let i = 0; i < out.length; i++) {
    const va = a[i] ?? 0;
    const vb = b[i] ?? 0;
    out[i] = ROTATE_LIKE.has(i % CHANNELS) ? va + wrapDeg(vb - va) * t : va + (vb - va) * t;
  }
}

/** Scales a pose's change from stance by k (Size, Weight on anticipation). */
function amplify(state: Float64Array, setup: Float64Array, k: number): Float64Array {
  if (k === 1) return state;
  const out = new Float64Array(state.length);
  for (let i = 0; i < state.length; i++) {
    const s = setup[i] ?? 0;
    const v = state[i] ?? 0;
    const ch = i % CHANNELS;
    if (ch === CH.scaleX || ch === CH.scaleY) out[i] = s + (v - s) * k;
    else if (ROTATE_LIKE.has(ch)) out[i] = s + wrapDeg(v - s) * k;
    else out[i] = s + (v - s) * k;
  }
  return out;
}

export interface BakeOptions {
  /** Library moves and test poses are written for this body height (template unit). */
  scale?: number;
  /** The previous move's last pose (`from`). */
  start?: PoseState;
}

export function bakeMove(poser: Poser, move: MoveFile, options: BakeOptions = {}): BakedMove {
  const fps = move.fps ?? 30;
  const rig = poser.rig;
  const stance = poser.stance();
  const setup = stance.local;
  const k = options.scale ?? 1;
  const timing = feelTiming(move);
  const notes = new Map<number, string[]>();

  // 1. Solve key poses in order (each builds on the one before).
  let prev = options.start ?? stance;
  const solved: (TimedPose & { state: PoseState })[] = [];
  for (const tp of timing.poses) {
    const state = poser.solve(scaleGoals(goalsOf(tp.pose), k), prev);
    if (state.notes.length) notes.set(tp.index, state.notes);
    prev = state;
    solved.push({ ...tp, state });
  }
  const shaped = solved.map((p) => amplify(p.state.local, setup, p.amp));

  // 2. Per joint overlap (frames).
  const overlap = move.feel?.overlap ?? 0;
  const delay = new Float64Array(rig.data.joints.length);
  for (const [j, d] of poser.depth) delay[j] = overlap * 1.5 * d;
  for (const [name, frames] of Object.entries(move.offsets ?? {})) {
    const j = poser.built.joint(name);
    if (j >= 0) delay[j] = (delay[j] ?? 0) + frames;
  }

  const length = timing.length;
  const frames = Math.max(1, Math.ceil(length - 1e-6));
  const loop = move.kind === "loop";
  const sampleAt = (f: number, out: Float64Array) => {
    const n = solved.length;
    const first = solved[0];
    if (!first) {
      out.set(setup);
      return;
    }
    const t = loop ? wrapTime(f, length) : f;
    let i = -1;
    for (let p = 0; p < n; p++) if ((solved[p]?.at ?? 0) <= t) i = p;
    if (i < 0) {
      // Before the first pose: loops come round from the last.
      if (loop && n > 1) {
        const last = solved[n - 1];
        const span = length - (last?.at ?? 0) + first.at;
        const u = span > 0 ? (t + length - (last?.at ?? 0)) / span : 1;
        lerpLocal(shaped[n - 1] ?? setup, shaped[0] ?? setup, spaced(first.pose.spacing, u), out);
        return;
      }
      out.set(shaped[0] ?? setup);
      return;
    }
    const a = solved[i];
    const b = solved[i + 1] ?? (loop ? first : undefined);
    if (!a || !b || b === a) {
      out.set(shaped[i] ?? setup);
      return;
    }
    const end = i + 1 < n ? b.at : length + first.at;
    const span = end - a.at;
    const u = span > 0 ? (t - a.at) / span : 1;
    lerpLocal(
      shaped[i] ?? setup,
      shaped[i + 1 < n ? i + 1 : 0] ?? setup,
      spaced(b.pose.spacing, u),
      out,
    );
  };

  // 3. Bake every frame: interpolate, overlap, curves, then keep pins.
  const locals: Float64Array[] = [];
  const arcs = new Map<string, Pt[]>(poser.handles.map((h) => [h.name, []]));
  const scratch = new Float64Array(setup.length);
  // Looks by rule, per frame (doc 20, C3).
  const ruleFrames: Map<number, string>[] = [];
  // Fine curves ease to 0 at the poses around them; layers add over the whole move. Key frames
  // are written frames, so they follow the feel retiming like the poses do.
  const timed = (keys: readonly CurveKey[]): CurveKey[] =>
    sortKeys(
      keys.map((key) => {
        const out = [...key] as CurveKey;
        out[0] = timeOfFrame(key[0], move, timing);
        return out;
      }),
    );
  const poseTimes = solved.map((p) => p.at);
  const channelSets: { joint: number; c: number; keys: CurveKey[]; fine: boolean; w: number }[] =
    [];
  const addSet = (set: CurveSet | undefined, fine: boolean, w: number) => {
    for (const [name, chans] of Object.entries(set ?? {})) {
      const joint = poser.built.joint(name);
      if (joint < 0) continue;
      for (const [ch, keys] of Object.entries(chans)) {
        const c = CHANNEL_INDEX[ch];
        if (c === undefined || !keys?.length) continue;
        const sorted = timed(keys);
        channelSets.push({
          joint,
          c,
          keys: fine ? anchored(sorted, poseTimes) : sorted,
          fine,
          w,
        });
      }
    }
  };
  addSet(move.curves, true, 1);
  for (const layer of move.layers ?? []) {
    if (!layer.mute) addSet(layer.curves, false, layer.weight ?? 1);
  }
  for (let f = 0; f <= frames; f++) {
    const out = new Float64Array(setup.length);
    sampleAt(f, out);
    for (let j = 0; j < rig.data.joints.length; j++) {
      const d = delay[j] ?? 0;
      if (d <= 0) continue;
      sampleAt(loop ? f - d : Math.max(0, f - d), scratch);
      for (let c = 0; c < CHANNELS; c++) out[j * CHANNELS + c] = scratch[j * CHANNELS + c] ?? 0;
    }
    for (const { joint, c, keys, fine, w } of channelSets) {
      const delta = (fine ? fineValue(keys, f) : keyValue(keys, f)) * w;
      if (delta === 0) continue;
      const o = joint * CHANNELS + c;
      if (c === CH.scaleX || c === CH.scaleY) out[o] = (out[o] ?? 1) * (1 + delta);
      else out[o] = (out[o] ?? 0) + delta * (c === CH.rotate ? 1 : k);
    }
    rig.local.set(out);
    rig.update(0, "off");
    // Pins held across this gap stay put.
    for (const h of poser.handles) {
      if (!h.chain.length) continue;
      const pin = heldPin(solved, h.name, loop ? wrapTime(f, length) : f);
      if (pin) poser.reachChain(h, pin);
    }
    if (poser.built.rules.size) {
      rig.update(0, "off");
      const t = loop ? wrapTime(f, length) : f;
      ruleFrames.push(ruleLooks(poser.built, rig, (h) => heldPin(solved, h, t) !== null));
    }
    locals.push(new Float64Array(rig.local));
    for (const h of poser.handles) {
      arcs.get(h.name)?.push(h.tip ? rig.tip(h.joint) : rig.origin(h.joint));
    }
  }

  // 4. Channels (deltas from setup, as clips store them), looks, beats.
  const clip = emptyClip(move.name, length / fps);
  for (let j = 0; j < rig.data.joints.length; j++) {
    const o = j * CHANNELS;
    const moves = (c: number) =>
      locals.some((l) => Math.abs((l[o + c] ?? 0) - (setup[o + c] ?? 0)) > 1e-4);
    const track: JointTrack = {};
    const times = Float64Array.from(locals.map((_, f) => Math.min(f, length) / fps));
    const keys = (n: number, read: (l: Float64Array) => number[]): Keys => {
      const values = new Float64Array(locals.length * n);
      locals.forEach((l, f) => {
        const v = read(l);
        for (let q = 0; q < n; q++) values[f * n + q] = v[q] ?? 0;
      });
      return { n, times, values, curves: locals.map(() => 0) };
    };
    if (moves(CH.rotate)) {
      let unwrap = 0;
      let last: number | null = null;
      track.rotate = keys(1, (l) => {
        let v = (l[o + CH.rotate] ?? 0) - (setup[o + CH.rotate] ?? 0);
        if (last !== null) {
          v = last + wrapDeg(v - last);
        }
        last = v;
        unwrap = v;
        return [unwrap];
      });
    }
    if (moves(CH.x) || moves(CH.y)) {
      track.translate = keys(2, (l) => [
        (l[o + CH.x] ?? 0) - (setup[o + CH.x] ?? 0),
        (l[o + CH.y] ?? 0) - (setup[o + CH.y] ?? 0),
      ]);
    }
    if (moves(CH.scaleX) || moves(CH.scaleY)) {
      track.scale = keys(2, (l) => [
        (l[o + CH.scaleX] ?? 1) / (setup[o + CH.scaleX] || 1),
        (l[o + CH.scaleY] ?? 1) / (setup[o + CH.scaleY] || 1),
      ]);
    }
    if (moves(CH.shearX) || moves(CH.shearY)) {
      track.shear = keys(2, (l) => [
        (l[o + CH.shearX] ?? 0) - (setup[o + CH.shearX] ?? 0),
        (l[o + CH.shearY] ?? 0) - (setup[o + CH.shearY] ?? 0),
      ]);
    }
    if (Object.keys(track).length) clip.joints.set(j, track);
  }
  // Looks change at their pose, stepped.
  const pieceLooks = new Map<number, { times: number[]; values: (string | null)[] }>();
  for (const p of solved) {
    for (const [piece, look] of p.state.looks) {
      let k2 = pieceLooks.get(piece);
      if (!k2) {
        k2 = { times: [0], values: [rig.data.pieces[piece]?.look ?? null] };
        pieceLooks.set(piece, k2);
      }
      if (k2.values[k2.values.length - 1] !== look) {
        k2.times.push(p.at / fps);
        k2.values.push(look);
      }
    }
  }
  // Ruled pieces: the pose's look wins while it is not the piece's own; otherwise the rule's.
  for (const piece of poser.built.rules.keys()) {
    const own = rig.data.pieces[piece]?.look ?? null;
    const values: (string | null)[] = [];
    for (let f = 0; f < ruleFrames.length; f++) {
      let explicit = own;
      for (const p of solved) {
        if (p.at > f + 1e-6) break;
        if (p.state.looks.has(piece)) explicit = p.state.looks.get(piece) ?? null;
      }
      values.push(explicit !== own ? explicit : (ruleFrames[f]?.get(piece) ?? own));
    }
    const held = steady(values);
    const k2: StepKeys<string | null> = { times: [], values: [] };
    held.forEach((v, f) => {
      if (f === 0 || v !== k2.values[k2.values.length - 1]) {
        k2.times.push(f / fps);
        k2.values.push(v);
      }
    });
    if (k2.values.some((v) => v !== own)) pieceLooks.set(piece, k2);
    else pieceLooks.delete(piece);
  }
  // Look keys win over the poses' and rules' looks.
  for (const [name, list] of Object.entries(move.looks ?? {})) {
    const piece = poser.built.piece(name);
    if (piece < 0 || !list?.length) continue;
    const sorted = [...list].sort((a, b) => a[0] - b[0]);
    const k2: StepKeys<string | null> = { times: [], values: [] };
    if ((sorted[0]?.[0] ?? 0) > 0) {
      k2.times.push(0);
      k2.values.push(rig.data.pieces[piece]?.look ?? null);
    }
    for (const [f, look] of sorted) {
      k2.times.push(timeOfFrame(f, move, timing) / fps);
      k2.values.push(look);
    }
    pieceLooks.set(piece, k2);
  }
  for (const [piece, look] of pieceLooks) clip.pieces.set(piece, { look });
  // Colour keys ("*" is every piece but tint masks; a piece's own keys win).
  const pieceNames = rig.data.pieces.map((p) => p.name);
  const colorTracks = new Map<number, ReturnType<typeof colorKeys>>();
  const colorEntries = Object.entries(move.colors ?? {}).sort(([a], [b]) =>
    a === "*" ? -1 : b === "*" ? 1 : 0,
  );
  for (const [name, list] of colorEntries) {
    if (!list?.length) continue;
    const keys = colorKeys(list, (f) => timeOfFrame(f, move, timing) / fps);
    if (name === "*") {
      pieceNames.forEach((n, i) => {
        if (!n.endsWith(TINT_SUFFIX)) colorTracks.set(i, keys);
      });
    } else {
      const i = pieceNames.indexOf(name);
      if (i >= 0) colorTracks.set(i, keys);
    }
  }
  for (const [piece, { color, dark }] of colorTracks) {
    clip.pieces.set(piece, { ...clip.pieces.get(piece), color, ...(dark ? { dark } : {}) });
    // The player tints shadows only on pieces with a setup dark colour: black is none.
    const data = rig.data.pieces[piece];
    if (dark && data && !data.dark) data.dark = [0, 0, 0, 1];
  }
  // Shape keys → deform keys on each piece's mesh, every frame (the shipped rig reduces them).
  const shapeSets = new Map<
    string,
    {
      outfit: string;
      piece: number;
      look: string;
      parts: { offsets: number[]; keys: CurveKey[] }[];
    }
  >();
  for (const [name, list] of Object.entries(move.shapes ?? {})) {
    const shape = poser.built.shapes.get(name);
    if (!shape || !list?.length) continue;
    const id = `${shape.outfit}|${shape.piece}|${shape.look}`;
    const set = shapeSets.get(id) ?? { ...shape, parts: [] };
    set.parts.push({ offsets: shape.offsets, keys: timed(list) });
    shapeSets.set(id, set);
  }
  for (const set of shapeSets.values()) {
    const n = Math.max(...set.parts.map((p) => p.offsets.length));
    const count = frames + 1;
    const times = new Float64Array(count);
    const values = new Float64Array(count * n);
    for (let f = 0; f < count; f++) {
      times[f] = Math.min(f, length) / fps;
      for (const p of set.parts) {
        const w = keyValue(p.keys, f);
        if (w === 0) continue;
        for (let q = 0; q < p.offsets.length; q++) {
          values[f * n + q] = (values[f * n + q] ?? 0) + (p.offsets[q] ?? 0) * w;
        }
      }
    }
    clip.deforms.push({
      outfit: set.outfit,
      piece: set.piece,
      look: set.look,
      keys: { n, times, values, curves: Array.from(times, () => LINEAR) },
    });
  }
  // Path positions, every frame (the shipped rig reduces them).
  for (const [name, list] of Object.entries(move.paths ?? {})) {
    const pi = (rig.data.paths ?? []).findIndex((p) => p.name === name);
    if (pi < 0 || !list?.length) continue;
    const keys = timed(list);
    const count = frames + 1;
    const times = new Float64Array(count);
    const values = new Float64Array(count);
    for (let f = 0; f < count; f++) {
      times[f] = Math.min(f, length) / fps;
      values[f] = keyValue(keys, f);
    }
    const paths = clip.paths ?? new Map();
    paths.set(pi, { position: { n: 1, times, values, curves: Array.from(times, () => LINEAR) } });
    clip.paths = paths;
  }
  // Follow mixes, every frame, the same value on all six amounts.
  for (const [name, list] of Object.entries(move.follows ?? {})) {
    const fi = rig.data.follows.findIndex((x) => x.name === name);
    if (fi < 0 || !list?.length) continue;
    const keys = timed(list);
    const count = frames + 1;
    const times = new Float64Array(count);
    const values = new Float64Array(count * 6);
    for (let f = 0; f < count; f++) {
      times[f] = Math.min(f, length) / fps;
      values.fill(keyValue(keys, f), f * 6, f * 6 + 6);
    }
    clip.follows.set(fi, { n: 6, times, values, curves: Array.from(times, () => LINEAR) });
  }
  if (move.order?.length) {
    clip.drawOrder = orderKeys(move.order, pieceNames, (f) => timeOfFrame(f, move, timing) / fps);
  }
  clip.events = (move.beats ?? [])
    .map((b): ClipEvent => {
      const kind = b.moment
        ? "moment"
        : b.signal
          ? "signal"
          : b.sound
            ? "sound"
            : b.fx
              ? "fx"
              : b.flash
                ? "flash"
                : "camera";
      const value = b.moment ?? b.signal ?? b.sound ?? b.fx ?? b.flash ?? String(b.camera ?? "");
      return { t: timeOfFrame(b.at, move, timing) / fps, name: kind, string: value };
    })
    .sort((a, b) => a.t - b.t);

  return {
    clip,
    fps,
    frames,
    poses: solved,
    locals,
    arcs,
    notes,
    dangleWeight: 0.5 + (move.feel?.weight ?? 0.5),
  };
}

/** A frame in the written move → the frame after feel retiming (beats follow their pose). */
export function timeOfFrame(
  frame: number,
  move: MoveFile,
  timing: { poses: TimedPose[]; length: number },
): number {
  const written = [...move.poses].map((p) => p.at).sort((a, b) => a - b);
  const timed = timing.poses.map((p) => p.at);
  if (written.length === 0) return frame;
  let i = 0;
  while (i + 1 < written.length && (written[i + 1] ?? 0) <= frame) i++;
  const w0 = written[i] ?? 0;
  const t0 = timed[i] ?? 0;
  const w1 = written[i + 1];
  const t1 = timed[i + 1];
  if (w1 === undefined || t1 === undefined) {
    const tail = move.length - w0;
    const ttail = timing.length - t0;
    return t0 + (tail > 0 ? ((frame - w0) * ttail) / tail : 0);
  }
  return t0 + ((frame - w0) * (t1 - t0)) / Math.max(1e-6, w1 - w0);
}

/** A pin held across the gap at frame f (the same spot at both ends), or null. */
function heldPin(poses: { at: number; state: PoseState }[], handle: string, f: number): Pt | null {
  let i = -1;
  for (let p = 0; p < poses.length; p++) if ((poses[p]?.at ?? 0) <= f) i = p;
  const a = poses[Math.max(0, i)]?.state.pins.get(handle);
  if (!a) return null;
  const nextPose = poses[i + 1];
  if (!nextPose) return a;
  const b = nextPose.state.pins.get(handle);
  if (!b) return null;
  return Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.5 ? a : null;
}

const CHANNEL_INDEX: Record<string, number> = {
  rotate: CH.rotate,
  x: CH.x,
  y: CH.y,
  scaleX: CH.scaleX,
  scaleY: CH.scaleY,
  shearX: CH.shearX,
  shearY: CH.shearY,
};

/** Fine keys with 0 anchors at the poses just outside them (so they ride on the poses). */
export function anchored(keys: CurveKey[], poseTimes: number[]): CurveKey[] {
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (!first || !last) return keys;
  const before = Math.max(0, ...poseTimes.filter((t) => t <= first[0]));
  const after = Math.min(...poseTimes.filter((t) => t >= last[0]), Number.POSITIVE_INFINITY);
  const out: CurveKey[] = [];
  if (before < first[0]) out.push([before, 0]);
  out.push(...keys);
  if (Number.isFinite(after) && after > last[0]) out.push([after, 0]);
  return out;
}

/** A fine curve's value: 0 before its first anchor and after its last (held when open-ended). */
export function fineValue(keys: CurveKey[], f: number): number {
  const first = keys[0];
  const last = keys[keys.length - 1];
  if (!first || !last) return 0;
  if (f < first[0]) return 0;
  if (f > last[0]) return last[1];
  return keyValue(keys, f);
}

/** Colour keys → rgba keys at seconds `time(frame)`, and dark rgb keys when any key has one. */
function colorKeys(
  list: ColorKey[],
  time: (frame: number) => number,
): { color: Keys; dark?: Keys } {
  const sorted = [...list].sort((a, b) => a[0] - b[0]);
  const color = keysOf(
    4,
    sorted.map((k) => ({ t: time(k[0]), v: hexColor(k[1]), c: colorHeld(k) ? STEPPED : LINEAR })),
  );
  if (!sorted.some((k) => colorDark(k))) return { color };
  const dark = keysOf(
    3,
    sorted.map((k) => ({
      t: time(k[0]),
      v: hexColor(colorDark(k) ?? "#000000").slice(0, 3),
      c: colorHeld(k) ? STEPPED : LINEAR,
    })),
  );
  return { color, dark };
}

/**
 * The fewest moves that turn the body's order into `target` (both back to front): pieces that
 * keep their place stay out of the key, so later changes to the body's order still show.
 */
export function orderChange(body: string[], target: string[]): Omit<OrderKey, "at"> {
  const plain = (l: string[]) => l.filter((n) => !n.endsWith(TINT_SUFFIX));
  const a = plain(body);
  const known = new Set(a);
  const b = plain(target).filter((n) => known.has(n));
  // Longest run kept in the same order: those pieces stay where the body puts them.
  const len: number[][] = Array.from({ length: a.length + 1 }, () =>
    new Array(b.length + 1).fill(0),
  );
  for (let i = a.length - 1; i >= 0; i--) {
    const row = len[i] as number[];
    const next = len[i + 1] as number[];
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? (next[j + 1] ?? 0) + 1 : Math.max(next[j] ?? 0, row[j + 1] ?? 0);
    }
  }
  const kept = new Set<string>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) {
      kept.add(a[i] as string);
      i++;
      j++;
    } else if ((len[i + 1]?.[j] ?? 0) >= (len[i]?.[j + 1] ?? 0)) i++;
    else j++;
  }
  const back: string[] = [];
  const above: Record<string, string> = {};
  b.forEach((name, j) => {
    if (kept.has(name)) return;
    if (j === 0 || back.length === j) back.push(name);
    else above[name] = b[j - 1] as string;
  });
  return {
    ...(back.length ? { back } : {}),
    ...(Object.keys(above).length ? { above } : {}),
  };
}

/** The draw order a key asks for (piece indices), or null for the body's own order. */
export function orderFor(key: OrderKey, pieces: string[]): number[] | null {
  const front = key.front ?? [];
  const back = key.back ?? [];
  const above = Object.entries(key.above ?? {});
  if (!front.length && !back.length && !above.length) return null;
  // A tint mask always draws right above its piece, so it moves with it.
  const groups: number[][] = [];
  const at = new Map<string, number[]>();
  pieces.forEach((name, i) => {
    if (name.endsWith(TINT_SUFFIX)) {
      const base = at.get(name.slice(0, -TINT_SUFFIX.length));
      if (base) {
        base.push(i);
        return;
      }
    }
    const g = [i];
    groups.push(g);
    at.set(name, g);
  });
  const take = (name: string) => {
    const g = at.get(name);
    if (!g) return null;
    const i = groups.indexOf(g);
    if (i >= 0) groups.splice(i, 1);
    return g;
  };
  for (const name of [...back].reverse()) {
    const g = take(name);
    if (g) groups.unshift(g);
  }
  for (const name of front) {
    const g = take(name);
    if (g) groups.push(g);
  }
  for (const [name, target] of above) {
    const g = at.get(target) && take(name);
    if (!g) continue;
    const i = groups.indexOf(at.get(target) as number[]);
    groups.splice(i + 1, 0, g);
  }
  return groups.flat();
}

function orderKeys(
  list: OrderKey[],
  pieces: string[],
  time: (frame: number) => number,
): StepKeys<number[] | null> {
  const sorted = [...list].sort((a, b) => a.at - b.at);
  const out: StepKeys<number[] | null> = { times: [], values: [] };
  if ((sorted[0]?.at ?? 0) > 0) {
    out.times.push(0);
    out.values.push(null);
  }
  for (const k of sorted) {
    out.times.push(time(k.at));
    out.values.push(orderFor(k, pieces));
  }
  return out;
}

/**
 * Moves pose `index` to frame `at`. Fine curve keys, colour and draw-order keys and beats in the
 * gaps on either side stretch with it, so they stay where they were relative to the poses.
 */
export function retimePose(move: MoveFile, index: number, at: number): MoveFile {
  const pose = move.poses[index];
  if (!pose || pose.at === at) return move;
  const before = [...new Set([0, ...move.poses.map((p) => p.at), move.length])].sort(
    (a, b) => a - b,
  );
  const old = pose.at;
  const prev = Math.max(0, ...before.filter((t) => t < old));
  const next = Math.min(move.length, ...before.filter((t) => t > old));
  const clamped = Math.max(prev + 0.5, Math.min(next - 0.5, at));
  const map = (f: number): number => {
    if (f <= prev || f >= next) return f;
    if (f <= old) return prev + ((f - prev) * (clamped - prev)) / Math.max(1e-6, old - prev);
    return clamped + ((f - old) * (next - clamped)) / Math.max(1e-6, next - old);
  };
  const r = (f: number) => Math.round(map(f) * 100) / 100;
  const out: MoveFile = {
    ...move,
    poses: move.poses.map((p, i) => (i === index ? { ...p, at } : p)),
  };
  if (move.curves) {
    const curves: CurveSet = {};
    for (const [joint, chans] of Object.entries(move.curves)) {
      curves[joint] = Object.fromEntries(
        Object.entries(chans).map(([ch, keys]) => [
          ch,
          sortKeys(
            (keys ?? []).map((k) => {
              const c = [...k] as CurveKey;
              c[0] = r(k[0]);
              return c;
            }),
          ),
        ]),
      );
    }
    out.curves = curves;
  }
  if (move.colors) {
    out.colors = Object.fromEntries(
      Object.entries(move.colors).map(([p, keys]) => [
        p,
        keys.map((k) => colorKey(r(k[0]), k[1], colorDark(k), colorHeld(k))),
      ]),
    );
  }
  if (move.looks) {
    out.looks = Object.fromEntries(
      Object.entries(move.looks).map(([p, keys]) => [
        p,
        keys.map(([f, look]): LookKey => [r(f), look]),
      ]),
    );
  }
  if (move.order) out.order = move.order.map((k) => ({ ...k, at: r(k.at) }));
  if (move.beats) out.beats = move.beats.map((b) => ({ ...b, at: Math.round(map(b.at)) }));
  return out;
}

/** Mirrors a pose: `.l` ↔ `.r` goals, x flipped. */
export function mirrorPose(pose: PoseFile): PoseFile {
  const out: PoseFile = { at: pose.at };
  for (const [k, v] of Object.entries(pose)) {
    if (POSE_KEYS.has(k)) {
      (out as Record<string, unknown>)[k] = v;
      continue;
    }
    const name = k.endsWith(".l")
      ? `${k.slice(0, -2)}.r`
      : k.endsWith(".r")
        ? `${k.slice(0, -2)}.l`
        : k;
    const g = v as Goal;
    (out as Record<string, unknown>)[name] = {
      ...g,
      ...(g.to ? { to: [-g.to[0], g.to[1]] } : {}),
      ...(g.x !== undefined ? { x: -g.x } : {}),
      ...(g.in
        ? {
            in: g.in.endsWith(".l")
              ? `${g.in.slice(0, -2)}.r`
              : g.in.endsWith(".r")
                ? `${g.in.slice(0, -2)}.l`
                : g.in,
          }
        : {}),
    };
  }
  return out;
}

/** A library move (written for a body `unit` px tall) scaled to a body. */
export function scaleMove(move: MoveFile, k: number): MoveFile {
  if (k === 1) return move;
  return {
    ...move,
    poses: move.poses.map((p) => {
      const out: PoseFile = { ...p };
      for (const [name, g] of Object.entries(scaleGoals(goalsOf(p), k))) out[name] = g;
      return out;
    }),
  };
}
