/**
 * Skill sets (doc 20, C6): the reference's 451 moves are ~15 base moves × weapon classes × skill
 * variants. A skill table row retimes a base move (wind-up, strike, hold), scales its reach, and
 * puts the punch in beats beside it (moment, flash, camera, fx, sound), as the reference does.
 * The `set` job writes the table; this turns rows into moves, 0 tokens.
 */

import type { Beat, Feel, MoveFile, PoseFile } from "./move";

export interface SkillRow {
  name: string;
  /** Base move (a character move or a library move, already loaded). */
  from: string;
  /** Frames from ready to the anticipation pose. */
  windup?: number;
  /** Frames from anticipation to contact (combat: 1–5). */
  strike?: number;
  /** Frames the contact holds before the next pose. */
  hold?: number;
  /** Size of the move's change from stance (1 = as is). */
  reach?: number;
  /** Hits: contact beats this many times, `every` frames apart (default 1). */
  hits?: number;
  every?: number;
  /** Total length in frames (default: the retimed base move's). */
  length?: number;
  /** On each hit: a Feel moment (default `<name>.hit`), flash, camera punch, fx, sound. */
  moment?: string;
  flash?: string;
  camera?: number;
  fx?: string;
  on?: string;
  sound?: string;
  feel?: Feel;
  notes?: string;
}

export interface SkillTable {
  /** Weapon class or character the table is for (`sword`, `staff`). */
  class?: string;
  skills: SkillRow[];
}

const sorted = (poses: PoseFile[]) => [...poses].sort((a, b) => a.at - b.at);

/** A move from a row and its base move. */
export function skillMove(base: MoveFile, row: SkillRow): MoveFile {
  const poses = sorted(base.poses).map((p) => ({ ...p }));
  const ant = poses.findIndex((p) => p.role === "anticipation");
  const con = poses.findIndex((p, i) => i > ant && (p.role === "contact" || p.role === "extreme"));
  // Retime: each gap keeps its length unless the row sets it.
  const old = poses.map((p) => p.at);
  const gaps = old.slice(1).map((t, i) => t - (old[i] ?? 0));
  if (ant > 0 && row.windup !== undefined) {
    // Spread the wind-up over the gaps before the anticipation, keeping their proportions.
    const total = (old[ant] ?? 0) - (old[0] ?? 0);
    for (let i = 0; i < ant; i++) {
      gaps[i] = total > 0 ? ((gaps[i] ?? 0) / total) * row.windup : row.windup / ant;
    }
  }
  if (ant >= 0 && con > ant && row.strike !== undefined) {
    const total = (old[con] ?? 0) - (old[ant] ?? 0);
    for (let i = ant; i < con; i++) {
      gaps[i] = total > 0 ? ((gaps[i] ?? 0) / total) * row.strike : row.strike / (con - ant);
    }
  }
  if (con >= 0 && con < gaps.length && row.hold !== undefined) gaps[con] = row.hold;
  let t = old[0] ?? 0;
  poses.forEach((p, i) => {
    if (i > 0) t += gaps[i - 1] ?? 0;
    p.at = Math.round(t * 10) / 10;
  });
  const lastAt = poses[poses.length - 1]?.at ?? 0;
  const tail = Math.max(0, base.length - (old[old.length - 1] ?? 0));
  const length = Math.max(row.length ?? Math.round(lastAt + tail), Math.ceil(lastAt) + 1);

  // Beats on each hit; the base move's own beats move with its poses.
  const contactAt = con >= 0 ? (poses[con]?.at ?? 0) : Math.round(length / 2);
  const shift = (frame: number) => {
    // Map an old frame through the retiming (piecewise linear between poses).
    for (let i = 0; i + 1 < old.length; i++) {
      const a = old[i] ?? 0;
      const b = old[i + 1] ?? 0;
      if (frame >= a && frame <= b) {
        const u = b > a ? (frame - a) / (b - a) : 0;
        return (poses[i]?.at ?? 0) + u * ((poses[i + 1]?.at ?? 0) - (poses[i]?.at ?? 0));
      }
    }
    return frame + (lastAt - (old[old.length - 1] ?? 0));
  };
  const beats: Beat[] = (base.beats ?? []).map((b) => ({ ...b, at: Math.round(shift(b.at)) }));
  const hits = Math.max(1, row.hits ?? 1);
  const every = row.every ?? 4;
  for (let h = 0; h < hits; h++) {
    const at = Math.min(length - 1, Math.round(contactAt + h * every));
    beats.push({ at, moment: row.moment ?? `${row.name}.hit` });
    if (row.flash) beats.push({ at, flash: row.flash });
    if (row.camera) beats.push({ at, camera: row.camera });
    if (row.fx) beats.push({ at, fx: row.fx, ...(row.on ? { on: row.on } : {}) });
    if (row.sound) beats.push({ at, sound: row.sound });
  }
  const feel: Feel = {
    ...(base.feel ?? {}),
    ...(row.feel ?? {}),
    ...(row.reach !== undefined
      ? { size: Math.max(0, Math.min(1, 0.5 + (row.reach - 1) / 1.2)) }
      : {}),
  };
  return {
    ...base,
    name: row.name,
    kind: "action",
    length,
    ...(Object.keys(feel).length ? { feel } : {}),
    poses,
    beats: beats.sort((a, b) => a.at - b.at),
    notes: row.notes ?? `Skill from ${row.from} (table): polish the strike pose and the hit beats.`,
  };
}

/** Moves for every row whose base move exists; rows it can't build say why. */
export function skillMoves(
  table: SkillTable,
  base: (name: string) => MoveFile | undefined,
): { moves: MoveFile[]; skipped: string[] } {
  const moves: MoveFile[] = [];
  const skipped: string[] = [];
  for (const row of table.skills) {
    const b = base(row.from);
    if (!b) {
      skipped.push(`${row.name}: no base move "${row.from}"`);
      continue;
    }
    moves.push(skillMove(b, row));
  }
  return { moves, skipped };
}
