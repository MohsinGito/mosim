/**
 * Follow-through as keys (`mosim anim lag <char> <move> <chain…>`): each joint down a chain
 * follows the one before it like a damped spring, so it drags, overshoots and settles, a little
 * later at each joint. The result is written as a layer of smooth keys (`lag:<base>`) the agent
 * can see in `--graph`, edit, mute or delete. Dangles do the same thing at play time; a chain gets
 * one or the other, since both add on top of the keyed motion.
 */

import type { GraphCharacter } from "./graph";
import { motionOf } from "./graph";
import { type CurveKey, keyValue } from "./keys";

export interface LagOptions {
  /** How late each joint arrives, frames (default 3): a quarter of its swing, so it also sets how fast it wobbles. */
  delay?: number;
  /** How far past the target a joint swings before settling, 0..0.9 of the move (default 0.3). */
  overshoot?: number;
  /** Swing grows by this much per joint toward the tip (default 1). */
  grow?: number;
  /** Most one joint bends from its keyed angle, degrees (default 40), so chains don't curl up. */
  cap?: number;
}

export interface LagResult {
  /** The layer's name: `lag:<base joint>`. */
  layer: string;
  /** Joint → rotate keys `[frame, change, "smooth"]`. */
  curves: Record<string, { rotate: CurveKey[] }>;
  notes: string[];
}

/** The chain from a base joint: it and each only child after it, or the joints listed (`a,b,c`). */
function chainFrom(joints: { name: string; parent: number }[], spec: string): number[] {
  const index = (n: string) => {
    const i = joints.findIndex((j) => j.name === n);
    if (i < 0) throw new Error(`no joint ${JSON.stringify(n)}`);
    return i;
  };
  if (spec.includes(",")) return spec.split(",").map((s) => index(s.trim()));
  const run = [index(spec)];
  for (;;) {
    const last = run[run.length - 1] ?? -1;
    const kids = joints.flatMap((j, i) => (j.parent === last ? [i] : []));
    if (kids.length !== 1) break;
    run.push(kids[0] as number);
  }
  return run;
}

/** Keys that redraw `values` within `tolerance` with smooth keys: turning points first, then the worst frame. */
function thin(values: Float64Array, tolerance: number): CurveKey[] {
  const n = values.length - 1;
  const picked = new Set<number>([0, n]);
  for (let f = 1; f < n; f++) {
    const a = (values[f] ?? 0) - (values[f - 1] ?? 0);
    const b = (values[f + 1] ?? 0) - (values[f] ?? 0);
    if (a * b < 0) picked.add(f);
  }
  const keys = () =>
    [...picked].sort((x, y) => x - y).map((f) => [f, round(values[f] ?? 0), "smooth"] as CurveKey);
  for (let guard = 0; guard < n; guard++) {
    const k = keys();
    let worst = -1;
    let err = tolerance;
    for (let f = 0; f <= n; f++) {
      const e = Math.abs(keyValue(k, f) - (values[f] ?? 0));
      if (e > err) {
        err = e;
        worst = f;
      }
    }
    if (worst < 0) return k;
    picked.add(worst);
  }
  return keys();
}

const round = (v: number) => Math.round(v * 100) / 100;

/**
 * Follow-through for the chains starting at `bases` in a move: the base keeps its own motion,
 * every joint after it lags behind the one before. Loops run a few cycles first and keep the last,
 * so the end meets the start.
 */
export function lagChains(
  c: GraphCharacter,
  move: string,
  bases: string[],
  options: LagOptions = {},
): LagResult[] {
  const found = c.input.moves.find((m) => m.name === move);
  if (!found) throw new Error(`no move "${move}" in ${c.input.id}`);
  // The motion without the lag layers being remade, so running it again replaces them.
  const names = new Set<string>();
  const m = motionOf(c, move);
  const chains = bases.map((b) => chainFrom(m.joints, b));
  for (const ch of chains) names.add(`lag:${m.joints[ch[0] ?? 0]?.name}`);
  const plain = {
    ...c,
    input: {
      ...c.input,
      moves: c.input.moves.map((x) =>
        x.name === move ? { ...x, layers: (x.layers ?? []).filter((l) => !names.has(l.name)) } : x,
      ),
    },
  };
  const motion = motionOf(plain, move);
  const delay = Math.max(0.5, options.delay ?? 3);
  const os = Math.min(0.9, Math.max(0.01, options.overshoot ?? 0.3));
  const grow = options.grow ?? 1;
  const cap = Math.max(1, options.cap ?? 40);
  // Damping from the overshoot (a damped spring's step response), speed from the delay.
  const zeta = -Math.log(os) / Math.sqrt(Math.PI ** 2 + Math.log(os) ** 2);
  const omega = Math.PI / (2 * delay); // per frame: a quarter swing takes `delay` frames
  const frames = motion.frames;
  const loop = found.kind === "loop";
  const cycles = loop ? 3 : 1;
  const steps = 8;
  const h = 1 / steps;

  // World turn change of a joint: its own turn plus every parent's.
  const world = (j: number, f: number): number => {
    let sum = 0;
    for (let k = j; k >= 0; k = motion.joints[k]?.parent ?? -1) sum += motion.turn[k]?.[f] ?? 0;
    return sum;
  };

  return chains.map((chain) => {
    const base = chain[0] ?? 0;
    const layer = `lag:${motion.joints[base]?.name}`;
    const curves: LagResult["curves"] = {};
    const notes: string[] = [];
    // How far the joint before has swung past its keyed angle (world degrees); the base has none.
    let extra = new Float64Array(frames + 1);
    const toWritten = (f: number) => round((f * found.length) / Math.max(1, frames));
    chain.slice(1).forEach((j, k) => {
      const own = Float64Array.from({ length: frames + 1 }, (_, f) => world(j, f));
      // Where its parent carries it (keyed motion plus the parent's own swing); it chases that.
      const goal = (f: number) => (own[f] ?? 0) - (own[0] ?? 0) + (extra[f] ?? 0);
      let x = 0;
      let v = 0;
      const at = new Float64Array(frames + 1);
      for (let cycle = 0; cycle < cycles; cycle++) {
        for (let f = 0; f <= frames; f++) {
          if (f > 0 || cycle > 0) {
            const a = goal(f > 0 ? f - 1 : frames);
            const b = goal(f);
            for (let s = 1; s <= steps; s++) {
              const g = a + (b - a) * (s * h);
              const acc = omega * omega * (g - x) - 2 * zeta * omega * v;
              v += acc * h;
              x += v * h;
            }
          }
          if (cycle === cycles - 1) at[f] = x;
        }
      }
      // Its own turn: how far it trails where it is carried, growing toward the tip, capped.
      const change = new Float64Array(frames + 1);
      const grown = grow ** (k + 1);
      for (let f = 0; f <= frames; f++) {
        change[f] = cap * Math.tanh((((at[f] ?? 0) - goal(f)) * grown) / cap);
      }
      if (loop) change[0] = change[frames] ?? 0;
      const most = Math.max(...change.map(Math.abs));
      const name = motion.joints[j]?.name ?? "";
      const end = Math.abs(change[frames] ?? 0);
      if (most < 0.05) notes.push(`${name}: the joint before it hardly turns here, so no lag`);
      else {
        curves[name] = {
          rotate: thin(change, Math.max(0.3, most * 0.03)).map(
            (key) => [toWritten(key[0]), key[1], "smooth"] as CurveKey,
          ),
        };
        if (!loop && end > Math.max(0.5, most * 0.1))
          notes.push(
            `${name}: still ${end.toFixed(1)}° off at the end (a smaller --delay or --overshoot settles sooner)`,
          );
      }
      extra = Float64Array.from(
        { length: frames + 1 },
        (_, f) => (extra[f] ?? 0) + (change[f] ?? 0),
      );
    });
    return { layer, curves, notes };
  });
}
