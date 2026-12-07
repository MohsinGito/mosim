/**
 * Calibration (doc 22): once there are real players, fit the player types' numbers and the level
 * difficulties to what they did, with a plain numeric fit (no model of their minds). The result is
 * a proposal: changes to the player files and `levels.json` the user keeps or drops. After keeping
 * it, simulations say "calibrated on N players".
 *
 * Real players aren't labelled by type, so the set is fitted as a whole: one shift of skill and
 * return, one scale of patience and session length, applied to every type. The targets are the
 * measured share of players starting each level and, once players are old enough, day-1 return.
 */
import { meanSkill, modelLevels, setRow } from "./analyze";
import { measure, num, str } from "./funnel";
import { type ModelSpec, type PlayerNumber, playerType, SLOPE, simulate } from "./model";
import type { RetentionInput, Row } from "./types";

export interface FieldChange {
  field: PlayerNumber;
  from: number;
  to: number;
}

export interface CalibrationProposal {
  /** Real players fitted to. */
  players: number;
  types: { id: string; name: string; changes: FieldChange[] }[];
  /** Level difficulties read from real pass rates at the fitted skill. */
  levels: { id: string; label: string; from: number | null; to: number }[];
  /** Mean squared gap between simulated and measured shares, before and after. */
  error: { before: number; after: number };
}

export type Calibration = { proposal: CalibrationProposal } | { missing: string };

interface Params {
  skill: number;
  patience: number;
  returnDrive: number;
  session: number;
}

const BOUNDS: Record<keyof Params, [number, number]> = {
  skill: [-0.3, 0.3],
  patience: [0.5, 3],
  returnDrive: [-0.4, 0.4],
  session: [0.5, 3],
};
const START: Params = { skill: 0, patience: 1, returnDrive: 0, session: 1 };
const STEP: Params = { skill: 0.1, patience: 0.5, returnDrive: 0.1, session: 0.5 };
const ROUNDS = 5;
/** Runs per evaluation: enough for a stable median, fast enough to search. */
const FIT_RUNS = 40;

const r2 = (v: number) => Math.round(v * 100) / 100;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

function applyParams(row: Row, p: Params): Row {
  const t = playerType(row);
  return {
    ...row,
    skill: r2(clamp(t.skill + p.skill, 0, 1)),
    patience: Math.max(1, Math.round(t.patience * p.patience)),
    returnDrive: r2(clamp(t.returnDrive + p.returnDrive, 0, 1)),
    sessionMinutes: Math.max(1, Math.round(t.sessionMinutes * p.session)),
  };
}

/** Fits the set to the real players in `input`; `missing` says why it can't. */
export function calibrate(
  input: RetentionInput,
  options: { now: number; set?: string },
): Calibration {
  const real: RetentionInput = { ...input, origin: "real", calibrated: null };
  const measured = measure(real, options.now);
  if (measured.players === 0)
    return { missing: "No real players yet: calibration needs a playtest's players" };
  if (input.files.players.length === 0) return { missing: "No player types to calibrate" };
  if (input.files.levels.length === 0) return { missing: "No levels to fit to" };
  const reachTargets = measured.levels.map((p) => ({ value: p.share.value, n: p.share.n }));
  const d1 = measured.days.find((d) => d.day === 1)?.share;
  const set = setRow(input, options.set);
  const mix = (set?.mix ?? null) as Record<string, unknown> | null;

  const evaluate = (p: Params): number => {
    const players = input.files.players.map((row) => applyParams(row, p));
    const fitted: RetentionInput = { ...real, files: { ...input.files, players } };
    const skill = meanSkill(fitted, options.set);
    const { levels } = modelLevels(fitted, measured, {}, [], skill);
    const types = players.map(playerType);
    const spec: ModelSpec = {
      levels,
      steps: [],
      mix: mix
        ? types.flatMap((type) => {
            const share = num(mix[type.id]);
            return share && share > 0 ? [{ type, share }] : [];
          })
        : types.map((type) => ({ type, share: 1 / types.length })),
      runs: FIT_RUNS,
      cohort: 100,
      days: 7,
      seed: 7,
    };
    if (spec.mix.length === 0) return Number.POSITIVE_INFINITY;
    const sim = simulate(spec);
    let err = 0;
    let weight = 0;
    reachTargets.forEach((t, i) => {
      const got = sim.all.reach[i]?.mid ?? 0;
      err += t.n * (got - t.value) ** 2;
      weight += t.n;
    });
    if (d1 && d1.n > 0) {
      err += d1.n * ((sim.all.days[1]?.mid ?? 0) - d1.value) ** 2;
      weight += d1.n;
    }
    return weight > 0 ? err / weight : 0;
  };

  let best = { ...START };
  let bestErr = evaluate(best);
  const before = bestErr;
  const step = { ...STEP };
  for (let round = 0; round < ROUNDS; round++) {
    for (const key of Object.keys(BOUNDS) as (keyof Params)[]) {
      for (const dir of [-1, 1]) {
        const [lo, hi] = BOUNDS[key];
        const tryP = { ...best, [key]: clamp(best[key] + dir * step[key], lo, hi) };
        if (tryP[key] === best[key]) continue;
        const e = evaluate(tryP);
        if (e < bestErr - 1e-9) {
          best = tryP;
          bestErr = e;
        }
      }
    }
    for (const key of Object.keys(step) as (keyof Params)[]) step[key] /= 2;
  }

  const players = input.files.players.map((row) => applyParams(row, best));
  const fields: PlayerNumber[] = ["skill", "patience", "returnDrive", "sessionMinutes"];
  const types = input.files.players.map((row, i) => {
    const was = playerType(row);
    const now = playerType(players[i] as Row);
    return {
      id: was.id,
      name: was.name,
      changes: fields
        .filter((f) => was[f] !== now[f])
        .map((f) => ({ field: f, from: was[f], to: now[f] })),
    };
  });
  const skill = meanSkill({ ...input, files: { ...input.files, players } }, options.set);
  const levels = measured.rates.flatMap((rate) => {
    const row = input.files.levels.find((r) => r.id === rate.id);
    if (!row || rate.pass.wide) return [];
    const p = clamp(rate.pass.value, 0.02, 0.98);
    const to = r2(clamp(skill - Math.log(p / (1 - p)) / SLOPE, 0, 1));
    const from = num(row.difficulty) ?? null;
    return from === to ? [] : [{ id: rate.id, label: str(row.name) ?? rate.id, from, to }];
  });
  return {
    proposal: {
      players: measured.players,
      types,
      levels,
      error: { before, after: bestErr },
    },
  };
}
