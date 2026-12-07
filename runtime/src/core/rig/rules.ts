/**
 * Looks by rule (doc 20, C3): a piece picks its look from the pose, written once in the body.
 * The reference keys ~93 hand and sleeve swaps per move; with rules a move keys none and only
 * overrides. Bakes still hold plain stepped swaps, so game players don't change.
 *
 * A rule is `{ when, look }`; the first rule that matches wins, a rule with no `when` always
 * matches. Clauses are joined with ` and `:
 *
 * - `angle <joint> <a>..<b>`: the joint's world angle (degrees, -180..180, y up) is in range.
 *   `a > b` wraps through 180 (`150..-150`).
 * - `bend <joint> <a>..<b>`: the joint's angle relative to its parent (an elbow's bend).
 * - `near <joint> <joint> <px>`: the two joints' origins are closer than `px` (a hand on a
 *   weapon's grip, two hands together).
 * - `pinned <handle>` / `free <handle>`: the handle is pinned (or not) on this frame.
 */

import type { BuiltBody } from "./body";
import type { Rig } from "./pose";
import { wrapDeg } from "./pose";

export interface LookRule {
  when?: string;
  look: string;
}

export type Clause =
  | { kind: "angle" | "bend"; joint: number; lo: number; hi: number }
  | { kind: "near"; a: number; b: number; px: number }
  | { kind: "pinned" | "free"; handle: string };

export interface CompiledRule {
  clauses: Clause[];
  look: string;
}

/** Frames a rule's look must hold before it shows (one-frame flickers are dropped). */
export const MIN_HOLD = 2;

/** Parses one rule; returns why it can't be read instead of throwing. */
export function compileRule(
  rule: LookRule,
  joint: (name: string) => number,
  handles?: Set<string>,
): CompiledRule | string {
  const clauses: Clause[] = [];
  const text = (rule.when ?? "").trim();
  if (text) {
    for (const part of text.split(/\s+and\s+/)) {
      const w = part.trim().split(/\s+/);
      const head = w[0] ?? "";
      if (head === "angle" || head === "bend") {
        const j = joint(w[1] ?? "");
        const range = /^(-?\d+(?:\.\d+)?)\.\.(-?\d+(?:\.\d+)?)$/.exec(w[2] ?? "");
        if (j < 0) return `no joint "${w[1] ?? ""}"`;
        if (!range) return `"${part}": write ${head} <joint> <a>..<b>`;
        clauses.push({ kind: head, joint: j, lo: Number(range[1]), hi: Number(range[2]) });
      } else if (head === "near") {
        const a = joint(w[1] ?? "");
        const b = joint(w[2] ?? "");
        const px = Number(w[3]);
        if (a < 0) return `no joint "${w[1] ?? ""}"`;
        if (b < 0) return `no joint "${w[2] ?? ""}"`;
        if (!Number.isFinite(px) || px <= 0) return `"${part}": write near <joint> <joint> <px>`;
        clauses.push({ kind: "near", a, b, px });
      } else if (head === "pinned" || head === "free") {
        const h = w[1] ?? "";
        if (!h || (handles && !handles.has(h))) return `no handle "${h}"`;
        clauses.push({ kind: head, handle: h });
      } else {
        return `"${part}": a clause starts with angle, bend, near, pinned or free`;
      }
    }
  }
  return { clauses, look: rule.look };
}

const inRange = (a: number, lo: number, hi: number) =>
  lo <= hi ? a >= lo && a <= hi : a >= lo || a <= hi;

function matches(c: Clause, rig: Rig, pinned: (handle: string) => boolean): boolean {
  switch (c.kind) {
    case "angle":
      return inRange(wrapDeg(rig.angle(c.joint)), c.lo, c.hi);
    case "bend": {
      const parent = rig.data.joints[c.joint]?.parent ?? -1;
      const rel = rig.angle(c.joint) - (parent >= 0 ? rig.angle(parent) : 0);
      return inRange(wrapDeg(rel), c.lo, c.hi);
    }
    case "near": {
      const [ax, ay] = rig.origin(c.a);
      const [bx, by] = rig.origin(c.b);
      return Math.hypot(ax - bx, ay - by) < c.px;
    }
    case "pinned":
      return pinned(c.handle);
    case "free":
      return !pinned(c.handle);
  }
}

/** The look each ruled piece picks on the rig's current (updated) pose. */
export function ruleLooks(
  built: BuiltBody,
  rig: Rig,
  pinned: (handle: string) => boolean,
): Map<number, string> {
  const out = new Map<number, string>();
  for (const [piece, rules] of built.rules) {
    for (const r of rules) {
      if (r.clauses.every((c) => matches(c, rig, pinned))) {
        out.set(piece, r.look);
        break;
      }
    }
  }
  return out;
}

/** Drops runs shorter than `MIN_HOLD` frames (they keep the look before them). */
export function steady(values: (string | null)[]): (string | null)[] {
  const out = [...values];
  let i = 0;
  while (i < out.length) {
    let j = i;
    while (j + 1 < out.length && out[j + 1] === out[i]) j++;
    const run = j - i + 1;
    if (i > 0 && run < MIN_HOLD && j < out.length - 1) {
      for (let k = i; k <= j; k++) out[k] = out[i - 1] ?? null;
    }
    i = j + 1;
  }
  return out;
}
