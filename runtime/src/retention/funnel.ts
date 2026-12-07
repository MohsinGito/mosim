/**
 * The measured funnel (doc 22): what players did, from their traces. Every number is a count of
 * players with its range; nothing here is estimated.
 */
import { share } from "./stats";
import type { RetentionInput, Row, Share } from "./types";

const DAY_MS = 86_400_000;

export interface FunnelPoint {
  kind: "start" | "step" | "level";
  id: string;
  /** In player words: the step's `says`, the level's name. */
  label: string;
  /** Players who got here. */
  reached: number;
  /** `reached` of all players. */
  share: Share;
  /** Players who got to the point before and not here. */
  lost: number;
  /** `lost` of the players at the point before. */
  lostShare: Share;
}

export interface LevelRate {
  id: string;
  label: string;
  /** Attempts that ended (passed or failed). */
  attempts: number;
  /** Passed of ended attempts. */
  pass: Share;
  /** Mean play minutes per ended attempt; null when none was timed. */
  minutes: number | null;
  /** Players who started it. */
  players: number;
}

export interface DayReturn {
  day: number;
  /** Players who played on that day, of those whose first play is at least that many days old. */
  share: Share;
}

export interface Measured {
  players: number;
  /** Whose plays these are: `real` players (a playtest) or your `dev` plays. */
  origin: "dev" | "real";
  steps: FunnelPoint[];
  levels: FunnelPoint[];
  rates: LevelRate[];
  days: DayReturn[];
  /** Ids marked in code (reached by players) that the files don't list. */
  unlisted: { steps: string[]; levels: string[] };
}

export const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
export const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;

export function idsOf(rows: Row[]): string[] {
  return rows.flatMap((r) => str(r.id) ?? []);
}

/** A step's or level's words. */
export function labelOf(row: Row | undefined, id: string): string {
  return str(row?.says) ?? str(row?.name) ?? id;
}

function chain(
  kind: "step" | "level",
  rows: Row[],
  reached: (id: string) => number,
  players: number,
): FunnelPoint[] {
  const out: FunnelPoint[] = [];
  let before = players;
  for (const row of rows) {
    const id = str(row.id);
    if (!id) continue;
    const n = reached(id);
    const lost = Math.max(0, before - n);
    out.push({
      kind,
      id,
      label: labelOf(row, id),
      reached: n,
      share: share(n, players),
      lost,
      lostShare: share(lost, before),
    });
    before = n;
  }
  return out;
}

/** The plays to measure: real players when there are any (or as asked), else dev plays. */
export function pickTraces(input: RetentionInput): {
  traces: RetentionInput["traces"];
  origin: "dev" | "real";
} {
  const real = input.traces.filter((t) => t.origin === "real");
  const origin = input.origin ?? (real.length > 0 ? "real" : "dev");
  return {
    traces: origin === "real" ? real : input.traces.filter((t) => t.origin !== "real"),
    origin,
  };
}

/** The funnel, pass rates and returns measured from the plays. `now` is Unix ms. */
export function measure(input: RetentionInput, now: number): Measured {
  const { files } = input;
  const { traces, origin } = pickTraces(input);
  const players = traces.length;
  const steps = chain(
    "step",
    files.steps,
    (id) => traces.filter((t) => t.steps.includes(id)).length,
    players,
  );
  const levels = chain(
    "level",
    files.levels,
    (id) => traces.filter((t) => (t.levels[id]?.starts ?? 0) > 0).length,
    players,
  );
  const listedLevels = new Set(idsOf(files.levels));
  const allLevels = [
    ...idsOf(files.levels),
    ...new Set(traces.flatMap((t) => t.level_order).filter((id) => !listedLevels.has(id))),
  ];
  const rates = allLevels.map((id): LevelRate => {
    let fails = 0;
    let dones = 0;
    let ms = 0;
    let timed = 0;
    let who = 0;
    for (const t of traces) {
      const l = t.levels[id];
      if (!l) continue;
      if (l.starts > 0) who++;
      fails += l.fails;
      dones += l.dones;
      ms += l.attempt_ms;
      timed += l.timed;
    }
    const row = files.levels.find((r) => r.id === id);
    return {
      id,
      label: labelOf(row, id),
      attempts: fails + dones,
      pass: share(dones, fails + dones),
      minutes: timed > 0 ? ms / timed / 60_000 : null,
      players: who,
    };
  });
  const days = [1, 7].flatMap((day): DayReturn[] => {
    const eligible = traces.filter((t) => now - t.first >= day * DAY_MS);
    if (eligible.length === 0) return [];
    const back = eligible.filter((t) => t.days.includes(day)).length;
    return [{ day, share: share(back, eligible.length) }];
  });
  const listedSteps = new Set(idsOf(files.steps));
  return {
    players,
    origin,
    steps,
    levels,
    rates,
    days,
    unlisted: {
      steps: [...new Set(traces.flatMap((t) => t.steps))].filter((id) => !listedSteps.has(id)),
      levels: allLevels.filter((id) => !listedLevels.has(id)),
    },
  };
}
