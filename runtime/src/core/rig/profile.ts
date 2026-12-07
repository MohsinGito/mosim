/**
 * Genre profiles (doc 20, C7): what a game's characters need, as data. A profile names the
 * template, facings, the action set and feel targets ("strike 2–5 frames", "land squash ≥ 3");
 * the lint reads the targets. Built-in profiles live in `crates/engine/library/profiles/`; a
 * project's own is `.mosim/characters/profile.json` (Intake fills it from a reference game:
 * structure and numbers only, never its art or keys). A new genre is a new file, not new code.
 */

import type { MoveFile } from "./move";
import type { AnimIssue } from "./tool";

/** Frames at 30 fps, inclusive. */
export type Range = [number, number];

export interface ProfileAction {
  /** Move name, or a prefix ending in `*` (`skill_*`). */
  name: string;
  kind?: "loop" | "action" | "reaction";
  length?: Range;
  /** How many moves match a prefix at least (default 1). */
  count?: number;
  /** Not every character has it (a pet has no `block`). */
  optional?: boolean;
}

export interface ProfileTargets {
  /** Anticipation → contact, frames. */
  strike?: Range;
  /** Contact → next pose (an overshoot doesn't end it), frames. Only a short one is flagged: a
   * long gap is usually an eased settle, which pose times can't tell from a hold. */
  contactHold?: Range;
  /** Ready → anticipation, frames. */
  windup?: Range;
  /** Every action's contact pose has a beat. */
  contactBeat?: boolean;
  /** Frames from a `land`/`down` pose's contact to its settle (squash time). */
  landSquash?: Range;
  /** Loops: frames, inclusive. */
  loopLength?: Range;
}

export interface Profile {
  id: string;
  name: string;
  about?: string;
  template: string;
  /** `side`, `4`, `8`. */
  facings: "side" | "4" | "8";
  actions: ProfileAction[];
  targets: ProfileTargets;
}

const inRange = (v: number, r: Range) => v >= r[0] && v <= r[1];
const fmt = (r: Range) => (r[0] === r[1] ? `${r[0]}` : `${r[0]}–${r[1]}`);

function matchesName(pattern: string, name: string): boolean {
  return pattern.endsWith("*") ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

/** Written frames at 30 fps. */
const at30 = (move: MoveFile, frame: number) => (frame * 30) / (move.fps ?? 30);

/** The profile's checks for one character's moves. */
export function profileIssues(profile: Profile, moves: MoveFile[]): AnimIssue[] {
  const out: AnimIssue[] = [];
  const code = "anim.profile" as const;
  for (const a of profile.actions) {
    const hits = moves.filter((m) => matchesName(a.name, m.name));
    const need = a.count ?? 1;
    if (hits.length < need && !a.optional) {
      out.push({
        code,
        severity: "info",
        target: a.name,
        message: `${profile.name} wants ${need > 1 ? `${need}× ` : ""}${a.name} (has ${hits.length})`,
      });
    }
    for (const m of hits) {
      const len = at30(m, m.length);
      if (a.length && !inRange(len, a.length)) {
        out.push({
          code,
          severity: "info",
          move: m.name,
          message: `${m.name} is ${Math.round(len)} frames; ${profile.name} ${a.name} runs ${fmt(a.length)}`,
        });
      }
      if (a.kind && m.kind !== a.kind) {
        out.push({
          code,
          severity: "warning",
          move: m.name,
          message: `${m.name} is a ${m.kind}; ${profile.name} plays ${a.name} as a ${a.kind}`,
        });
      }
    }
  }
  const t = profile.targets;
  for (const m of moves) {
    const poses = [...m.poses].sort((p, q) => p.at - q.at);
    if (m.kind === "loop" && t.loopLength && !inRange(at30(m, m.length), t.loopLength)) {
      out.push({
        code,
        severity: "info",
        move: m.name,
        message: `loop ${m.name} is ${Math.round(at30(m, m.length))} frames (target ${fmt(t.loopLength)})`,
      });
    }
    if (m.kind === "loop") continue;
    const ant = poses.findIndex((p) => p.role === "anticipation");
    const con = poses.findIndex((p, i) => i > ant && p.role === "contact");
    const antAt = poses[ant]?.at;
    const conAt = poses[con]?.at;
    if (t.windup && ant > 0 && antAt !== undefined) {
      const w = at30(m, antAt - (poses[0]?.at ?? 0));
      if (!inRange(w, t.windup)) {
        out.push({
          code,
          severity: "warning",
          move: m.name,
          frame: antAt,
          message: `${m.name}: wind-up ${Math.round(w)} frames (target ${fmt(t.windup)})`,
        });
      }
    }
    // A strike is anticipation straight into contact (breakdowns between are fine); a jump's
    // landing after `up`/`extreme` poses is not one.
    const struck =
      ant >= 0 && con > ant && poses.slice(ant + 1, con).every((p) => p.role === "breakdown");
    if (t.strike && struck && antAt !== undefined && conAt !== undefined) {
      const s = at30(m, conAt - antAt);
      if (!inRange(s, t.strike)) {
        out.push({
          code,
          severity: "warning",
          move: m.name,
          frame: conAt,
          message: `${m.name}: strike ${Math.round(s)} frames from anticipation to contact (target ${fmt(t.strike)})`,
        });
      }
    }
    if (t.contactHold && conAt !== undefined) {
      // The overshoot one or two frames after contact is part of the hit (craft.md), not its end.
      const next = poses.slice(con + 1).find((p) => p.role !== "overshoot")?.at;
      const h = next !== undefined ? at30(m, next - conAt) : at30(m, m.length - conAt);
      if (h < t.contactHold[0]) {
        out.push({
          code,
          severity: "warning",
          move: m.name,
          frame: conAt,
          message: `${m.name}: contact holds ${Math.round(h)} frames, too short to read (target ${fmt(t.contactHold)})`,
        });
      }
    }
    if (t.contactBeat && conAt !== undefined) {
      const beat = (m.beats ?? []).some((b) => Math.abs(b.at - conAt) <= 2);
      if (!beat) {
        out.push({
          code,
          severity: "warning",
          move: m.name,
          frame: conAt,
          message: `${m.name}: the contact at ${conAt} has no beat (moment, flash or camera)`,
        });
      }
    }
    if (t.landSquash) {
      const down = poses.findIndex((p) => p.role === "down" || p.label === "land");
      if (down >= 0) {
        const next = poses[down + 1]?.at;
        const dAt = poses[down]?.at ?? 0;
        const sq = next !== undefined ? at30(m, next - dAt) : 0;
        if (!inRange(sq, t.landSquash)) {
          out.push({
            code,
            severity: "warning",
            move: m.name,
            frame: dAt,
            message: `${m.name}: landing squash ${Math.round(sq)} frames (target ${fmt(t.landSquash)})`,
          });
        }
      }
    }
  }
  return out;
}
