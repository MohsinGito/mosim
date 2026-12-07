/**
 * The fast model (doc 22): player types as numbers playing the levels in order, day by day, many
 * seeded runs. It compares (B keeps Impatient players two levels longer than A); it never predicts
 * a D1. Results are ranges across runs (10th–90th percentile).
 *
 * One simulated day is one session: the player plays levels in order until their minutes run out,
 * they fail `patience` times in a row, or boredom wins while nothing new happens. Passing an
 * attempt has the chance `sigmoid(SLOPE × (skill − difficulty))`; each attempt closes `learns` of
 * the gap to full skill. After the day they return with `returnDrive`, raised by new levels and
 * steps reached that day. A player who doesn't return is lost at the level they were on.
 */
import { num, str } from "./funnel";
import { quantile, rng } from "./stats";
import type { Row, Source } from "./types";

/** How sharply skill against difficulty decides a pass. */
export const SLOPE = 8;
/** Leave chance per attempt with nothing new, per unit of boredom, growing with each such attempt. */
export const BOREDOM_RATE = 0.1;
/** How much a day with new things pulls a player back (share of the gap to always returning). */
export const PROGRESS_PULL = 0.5;
/** New things in a day that give the full pull. */
export const PROGRESS_FULL = 2;
/**
 * The skill measured pass rates are read at: until calibration fits the players (doc 22, R5), the
 * people who played count as average.
 */
export const MEASURED_SKILL = 0.5;

export interface PlayerType {
  id: string;
  name: string;
  says?: string;
  skill: number;
  learns: number;
  patience: number;
  sessionMinutes: number;
  boredom: number;
  returnDrive: number;
  mistakes: number;
  reactionMs: number;
}

/** The numbers a player type has. */
export type PlayerNumber = Exclude<keyof PlayerType, "id" | "name" | "says">;

/** The schema's defaults (`schemas/retention-player.schema.json`). */
export const PLAYER_DEFAULTS: Record<PlayerNumber, number> = {
  skill: 0.5,
  learns: 0.05,
  patience: 3,
  sessionMinutes: 10,
  boredom: 0.3,
  returnDrive: 0.5,
  mistakes: 0.1,
  reactionMs: 300,
};
export const LEVEL_DEFAULTS = { difficulty: 0.5, minutes: 2 };

export function playerType(row: Row): PlayerType {
  const id = str(row.id) ?? "player";
  const n = (k: PlayerNumber) => num(row[k]) ?? PLAYER_DEFAULTS[k];
  const says = str(row.says);
  return {
    id,
    name: str(row.name) ?? id,
    ...(says ? { says } : {}),
    skill: n("skill"),
    learns: n("learns"),
    patience: Math.max(1, Math.round(n("patience"))),
    sessionMinutes: n("sessionMinutes"),
    boredom: n("boredom"),
    returnDrive: n("returnDrive"),
    mistakes: n("mistakes"),
    reactionMs: n("reactionMs"),
  };
}

export interface ModelLevel {
  id: string;
  label: string;
  difficulty: number;
  minutes: number;
  /** Where each number came from. */
  from: { difficulty: Source; minutes: Source };
}

export interface ModelStep {
  id: string;
  label: string;
  /** Index of the level it happens in. */
  level: number;
}

export interface ModelSpec {
  levels: ModelLevel[];
  steps: ModelStep[];
  /** Player types with their share of the set. */
  mix: { type: PlayerType; share: number }[];
  runs: number;
  /** Simulated players per run. */
  cohort: number;
  days: number;
  seed: number;
}

/** A value across runs: 10th percentile, median, 90th. */
export interface Band {
  lo: number;
  mid: number;
  hi: number;
}

export interface TypeResult {
  id: string;
  name: string;
  /** Simulated players of this type per run. */
  count: number;
  /** Share that started each level. */
  reach: Band[];
  /** Share that passed the last level. */
  finished: Band;
  /** Share playing on each day (day 0 is everyone). */
  days: Band[];
  /** Share lost at each level, and after the last one (`levels.length`). */
  lost: Band[];
  /** Median furthest level index reached (`levels.length`: passed them all). */
  furthest: number;
}

export interface SimResult {
  spec: ModelSpec;
  types: TypeResult[];
  /** Every type together, by share. */
  all: TypeResult;
}

const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

/** Simulated players per type, by largest remainder, so a run's cohort is exact. */
export function counts(mix: { share: number }[], cohort: number): number[] {
  const total = mix.reduce((a, m) => a + Math.max(0, m.share), 0) || 1;
  const raw = mix.map((m) => (Math.max(0, m.share) / total) * cohort);
  const out = raw.map(Math.floor);
  let left = cohort - out.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => [r - Math.floor(r), i] as const).sort((a, b) => b[0] - a[0]);
  for (const [, i] of order) {
    if (left <= 0) break;
    out[i] = (out[i] ?? 0) + 1;
    left--;
  }
  return out;
}

interface Tally {
  reach: number[];
  finished: number;
  days: number[];
  lost: number[];
  furthest: number[];
}

function playOne(t: PlayerType, spec: ModelSpec, stepsAt: number[], r: () => number, tally: Tally) {
  const L = spec.levels.length;
  let skill = t.skill;
  let level = 0;
  let maxStarted = -1;
  let lostAt: number | null = null;
  for (let day = 0; day < spec.days; day++) {
    tally.days[day] = (tally.days[day] ?? 0) + 1;
    let minutes = 0;
    let failStreak = 0;
    let sinceNew = 0;
    let fresh = 0;
    while (level < L) {
      if (level > maxStarted) {
        maxStarted = level;
        fresh += 1 + (stepsAt[level] ?? 0);
        sinceNew = 0;
      }
      const lv = spec.levels[level] as ModelLevel;
      minutes += lv.minutes;
      const pass = r() < sigmoid(SLOPE * (skill - lv.difficulty));
      skill += t.learns * (1 - skill);
      if (pass) {
        level++;
        failStreak = 0;
      } else {
        failStreak++;
        sinceNew++;
        if (failStreak >= t.patience) break;
      }
      if (minutes >= t.sessionMinutes) break;
      if (sinceNew > 0 && r() < t.boredom * BOREDOM_RATE * sinceNew) break;
    }
    if (day === spec.days - 1) break;
    const pull = PROGRESS_PULL * Math.min(1, fresh / PROGRESS_FULL);
    if (r() >= t.returnDrive + (1 - t.returnDrive) * pull) {
      lostAt = level;
      break;
    }
  }
  for (let i = 0; i <= maxStarted && i < L; i++) tally.reach[i] = (tally.reach[i] ?? 0) + 1;
  if (level >= L) tally.finished++;
  if (lostAt !== null) tally.lost[lostAt] = (tally.lost[lostAt] ?? 0) + 1;
  tally.furthest.push(level >= L ? L : Math.max(0, maxStarted));
}

const band = (values: number[]): Band => ({
  lo: quantile(values, 0.1),
  mid: quantile(values, 0.5),
  hi: quantile(values, 0.9),
});

/** Runs the model. Same spec, same result. */
export function simulate(spec: ModelSpec): SimResult {
  const L = spec.levels.length;
  const stepsAt: number[] = Array.from({ length: L }, () => 0);
  for (const s of spec.steps) if (s.level < L) stepsAt[s.level] = (stepsAt[s.level] ?? 0) + 1;
  const n = counts(spec.mix, spec.cohort);
  const kinds = spec.mix.length + 1;
  // Per kind (each type, then all), per run: shares.
  const reach = Array.from({ length: kinds }, () =>
    Array.from({ length: L }, () => [] as number[]),
  );
  const days = Array.from({ length: kinds }, () =>
    Array.from({ length: spec.days }, () => [] as number[]),
  );
  const lost = Array.from({ length: kinds }, () =>
    Array.from({ length: L + 1 }, () => [] as number[]),
  );
  const finished = Array.from({ length: kinds }, () => [] as number[]);
  const furthest = Array.from({ length: kinds }, () => [] as number[]);
  const empty = (): Tally => ({ reach: [], finished: 0, days: [], lost: [], furthest: [] });
  for (let run = 0; run < spec.runs; run++) {
    const r = rng(spec.seed * 1_000_003 + run);
    const all = empty();
    spec.mix.forEach((m, k) => {
      const count = n[k] ?? 0;
      const tally = empty();
      for (let p = 0; p < count; p++) playOne(m.type, spec, stepsAt, r, tally);
      const record = (kind: number, t: Tally, size: number) => {
        if (size === 0) return;
        for (let i = 0; i < L; i++) reach[kind]?.[i]?.push((t.reach[i] ?? 0) / size);
        for (let d = 0; d < spec.days; d++) days[kind]?.[d]?.push((t.days[d] ?? 0) / size);
        for (let i = 0; i <= L; i++) lost[kind]?.[i]?.push((t.lost[i] ?? 0) / size);
        finished[kind]?.push(t.finished / size);
      };
      record(k, tally, count);
      furthest[k]?.push(...tally.furthest);
      for (let i = 0; i < L; i++) all.reach[i] = (all.reach[i] ?? 0) + (tally.reach[i] ?? 0);
      for (let d = 0; d < spec.days; d++) all.days[d] = (all.days[d] ?? 0) + (tally.days[d] ?? 0);
      for (let i = 0; i <= L; i++) all.lost[i] = (all.lost[i] ?? 0) + (tally.lost[i] ?? 0);
      all.finished += tally.finished;
      furthest[kinds - 1]?.push(...tally.furthest);
      if (k === spec.mix.length - 1) record(kinds - 1, all, spec.cohort);
    });
  }
  const result = (kind: number, id: string, name: string, count: number): TypeResult => ({
    id,
    name,
    count,
    reach: (reach[kind] ?? []).map(band),
    finished: band(finished[kind] ?? []),
    days: (days[kind] ?? []).map(band),
    lost: (lost[kind] ?? []).map(band),
    furthest: Math.round(quantile(furthest[kind] ?? [], 0.5)),
  });
  return {
    spec,
    types: spec.mix.map((m, k) => result(k, m.type.id, m.type.name, n[k] ?? 0)),
    all: result(kinds - 1, "all", "All players", spec.cohort),
  };
}

/** Where a furthest index lands, in words. */
export function placeName(spec: ModelSpec, index: number): string {
  if (index >= spec.levels.length) return "the end";
  return spec.levels[index]?.label ?? `level ${index + 1}`;
}
