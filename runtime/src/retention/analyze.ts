/**
 * Retention in one call (doc 22): the measured funnel, the fast model fed by the best source per
 * level (players, then bot runs, then the declared guess), and the leaks, ranked by players lost.
 * The rule: measured, never judged. A simulation that used any guess is a what-if (labelled "with
 * your numbers") and never makes a leak.
 */
import { type FunnelPoint, idsOf, labelOf, type Measured, measure, num, str } from "./funnel";
import {
  type Band,
  LEVEL_DEFAULTS,
  MEASURED_SKILL,
  type ModelLevel,
  type ModelSpec,
  placeName,
  playerType,
  type SimResult,
  SLOPE,
  simulate,
} from "./model";
import { hashOf, pct, share, shareText } from "./stats";
import type { BotRun, RetentionInput, Row, Share } from "./types";

export const DEFAULT_RUNS = 200;
export const DEFAULT_COHORT = 100;
export const DEFAULT_DAYS = 7;
export const DEFAULT_SEED = 1;

/** Bot attempts a level needs before its pass rate stands in for a difficulty. */
export const MIN_BOT_ATTEMPTS = 6;

/** Where a simulation's numbers came from: the weakest input decides. */
export type Label =
  | { kind: "real"; players: number }
  /** Some level numbers come from bot runs. */
  | { kind: "measured"; runs: number; players: number }
  /** Measured inputs, and player types fitted to real players (doc 22, calibration). */
  | { kind: "calibrated"; players: number; runs: number }
  | {
      kind: "what-if";
      /** The guesses used, per level: "Forest 1: difficulty, minutes". */
      guesses: string[];
    };

export interface Leak {
  /**
   * `real` from plays; `bots` from bot runs (a level no bot finished); `simulated` from the model
   * on measured inputs only.
   */
  source: "real" | "bots" | "simulated";
  kind: FunnelPoint["kind"] | "day" | "end";
  id: string;
  label: string;
  /** Real: players lost there. Simulated: of every 100 simulated players. */
  lost: number;
  /** Real: the share of players at the point before who were lost here. */
  share?: Share;
  /** Simulated: the share lost across runs. */
  band?: Band;
  /** Which player types are lost here (simulated), most first. */
  types: { id: string; name: string; share: number }[];
  /** One line: "Starts level 2: 4 of 10 players lost (40%, 17–69%)". */
  text: string;
}

export interface Overrides {
  /** Level difficulty to try instead (a what-if in Simulate). */
  difficulty?: Record<string, number>;
}

export interface AnalyzeOptions {
  /** Unix ms, for day returns. */
  now: number;
  set?: string;
  runs?: number;
  cohort?: number;
  days?: number;
  seed?: number;
  overrides?: Overrides;
}

/** What the bot runs measured on one level, every run together. */
export interface BotLevel {
  id: string;
  label: string;
  runs: number;
  attempts: number;
  passes: number;
  fails: number;
  deadEnds: number;
  timeouts: number;
  /** Mean minutes of the attempts that passed or failed; null when none did. */
  minutes: number | null;
  /** Runs that got the level running, and that found its driver. */
  reached: number;
  driver: number;
  scenario: boolean;
  /** Passes of attempts. */
  pass: Share;
  byType: { id: string; attempts: number; passes: number }[];
  /** Why there is no number: "no driver", "not reached", "never ended". */
  notMeasured?: string;
}

export interface Analysis {
  measured: Measured;
  /** Bot runs per level (empty without runs). */
  bots: BotLevel[];
  /** Bot runs used. */
  botRuns: number;
  /** Null with why: no levels, no player types, no set. */
  sim: SimResult | null;
  simMissing?: string;
  label: Label;
  setId: string | null;
  leaks: Leak[];
  /** Points where players were lost but too few played to tell. */
  notEnough: number;
  /** Cache key of the inputs (files, measured rates, set, seed, overrides). */
  key: string;
}

/** Every bot run of each level, together. */
export function botLevels(input: RetentionInput): BotLevel[] {
  const runs: BotRun[] = input.bots ?? [];
  if (runs.length === 0) return [];
  const listed = idsOf(input.files.levels);
  const ids = [
    ...listed,
    ...new Set(runs.flatMap((r) => Object.keys(r.levels)).filter((id) => !listed.includes(id))),
  ];
  return ids.flatMap((id): BotLevel[] => {
    const row = input.files.levels.find((r) => r.id === id);
    const lv: BotLevel = {
      id,
      label: labelOf(row, id),
      runs: 0,
      attempts: 0,
      passes: 0,
      fails: 0,
      deadEnds: 0,
      timeouts: 0,
      minutes: null,
      reached: 0,
      driver: 0,
      scenario: false,
      pass: share(0, 0),
      byType: [],
    };
    let ms = 0;
    let timed = 0;
    const byType = new Map<string, { attempts: number; passes: number }>();
    for (const run of runs) {
      const l = run.levels[id];
      if (!l) continue;
      lv.runs++;
      lv.attempts += l.attempts;
      lv.passes += l.passes;
      lv.fails += l.fails;
      lv.deadEnds += l.deadEnds;
      lv.timeouts += l.timeouts;
      if (l.reached) lv.reached++;
      if (l.driver) lv.driver++;
      if (l.scenario) lv.scenario = true;
      ms += l.attemptMs;
      timed += l.timed;
      const t = byType.get(run.type) ?? { attempts: 0, passes: 0 };
      t.attempts += l.attempts;
      t.passes += l.passes;
      byType.set(run.type, t);
    }
    if (lv.runs === 0) return [];
    lv.minutes = timed > 0 ? ms / timed / 60_000 : null;
    lv.pass = share(lv.passes, lv.attempts);
    lv.byType = [...byType].map(([type, t]) => ({ id: type, ...t }));
    if (lv.reached === 0) lv.notMeasured = "not reached (add a scenario with the level's id)";
    else if (lv.driver === 0) lv.notMeasured = "no driver";
    else if (lv.passes + lv.fails + lv.deadEnds === 0) lv.notMeasured = "never ended";
    return [lv];
  });
}

/** Whether bot runs measured a level well enough to stand in for its difficulty. */
export function botMeasured(b: BotLevel | undefined): b is BotLevel {
  return !!b && !b.notMeasured && b.attempts >= MIN_BOT_ATTEMPTS;
}

const logit = (p: number) => {
  const c = Math.min(0.98, Math.max(0.02, p));
  return Math.log(c / (1 - c));
};
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** The levels as the model plays them, each number from the best source there is. */
export function modelLevels(
  input: RetentionInput,
  measured: Measured,
  overrides: Overrides = {},
  bots: BotLevel[] = botLevels(input),
  readSkill = MEASURED_SKILL,
): { levels: ModelLevel[]; label: Label } {
  const guesses: string[] = [];
  let fromBots = false;
  const players = measured.players;
  const skills = new Map(input.files.players.map((r) => [str(r.id) ?? "", playerType(r).skill]));
  const levels = input.files.levels.flatMap((row): ModelLevel[] => {
    const id = str(row.id);
    if (!id) return [];
    const label = labelOf(row, id);
    const rate = measured.rates.find((r) => r.id === id);
    const bot = bots.find((b) => b.id === id);
    const tried = overrides.difficulty?.[id];
    const guessed: string[] = [];
    let difficulty: number;
    let dFrom: ModelLevel["from"]["difficulty"] = "declared";
    if (tried !== undefined) {
      difficulty = tried;
      guessed.push("difficulty tried");
    } else if (rate && !rate.pass.wide) {
      // The pass rate the plays measured, read at the skill measured players count as.
      difficulty = clamp01(readSkill - logit(rate.pass.value) / SLOPE);
      dFrom = "real";
    } else if (botMeasured(bot)) {
      // Each type's bot pass rate, read at that type's skill, weighted by attempts.
      let sum = 0;
      let weight = 0;
      for (const t of bot.byType) {
        if (t.attempts === 0) continue;
        const skill = skills.get(t.id) ?? MEASURED_SKILL;
        sum += t.attempts * (skill - logit(t.passes / t.attempts) / SLOPE);
        weight += t.attempts;
      }
      difficulty = clamp01(weight > 0 ? sum / weight : bot.pass.value);
      dFrom = "bots";
      fromBots = true;
    } else {
      difficulty = num(row.difficulty) ?? LEVEL_DEFAULTS.difficulty;
      guessed.push("difficulty");
    }
    let minutes: number;
    let mFrom: ModelLevel["from"]["minutes"] = "declared";
    if (rate && !rate.pass.wide && rate.minutes !== null) {
      minutes = rate.minutes;
      mFrom = "real";
    } else if (botMeasured(bot) && bot.minutes !== null) {
      minutes = bot.minutes;
      mFrom = "bots";
      fromBots = true;
    } else {
      minutes = num(row.minutes) ?? LEVEL_DEFAULTS.minutes;
      guessed.push("minutes");
    }
    if (guessed.length > 0) guesses.push(`${label}: ${guessed.join(", ")}`);
    return [{ id, label, difficulty, minutes, from: { difficulty: dFrom, minutes: mFrom } }];
  });
  const runs = (input.bots ?? []).length;
  let label: Label;
  if (guesses.length > 0) label = { kind: "what-if", guesses };
  else if (input.calibrated)
    label = { kind: "calibrated", players: input.calibrated.players, runs };
  else if (fromBots) label = { kind: "measured", runs, players };
  else label = { kind: "real", players };
  return { levels, label };
}

/** The set a simulation plays: the named one, else the first. */
export function setRow(input: RetentionInput, set?: string): Row | undefined {
  return set ? input.files.sets.find((s) => s.id === set) : input.files.sets[0];
}

/** The mean starting skill of a set's types (every type equally without a set). */
export function meanSkill(input: RetentionInput, set?: string): number {
  const types = new Map(input.files.players.map((r) => [str(r.id) ?? "", playerType(r)]));
  if (types.size === 0) return MEASURED_SKILL;
  const mix = setRow(input, set)?.mix as Record<string, unknown> | undefined;
  let sum = 0;
  let weight = 0;
  for (const [id, t] of types) {
    const w = mix ? (num(mix[id]) ?? 0) : 1;
    sum += w * t.skill;
    weight += w;
  }
  return weight > 0 ? sum / weight : MEASURED_SKILL;
}

function specFor(
  input: RetentionInput,
  levels: ModelLevel[],
  options: AnalyzeOptions,
): { spec: ModelSpec | null; setId: string | null; missing?: string } {
  if (levels.length === 0)
    return { spec: null, setId: null, missing: "No levels yet: list them in levels.json" };
  const types = new Map(input.files.players.map((row) => [str(row.id) ?? "", playerType(row)]));
  if (types.size === 0) return { spec: null, setId: null, missing: "No player types yet" };
  const sets = input.files.sets;
  const set = options.set ? sets.find((s) => s.id === options.set) : sets[0];
  if (options.set && !set) return { spec: null, setId: null, missing: `No set "${options.set}"` };
  const mixRow = (set?.mix ?? null) as Record<string, unknown> | null;
  // No set yet: every type, equally.
  const mix = mixRow
    ? Object.entries(mixRow).flatMap(([id, share]) => {
        const type = types.get(id);
        return type && typeof share === "number" && share > 0 ? [{ type, share }] : [];
      })
    : [...types.values()].map((type) => ({ type, share: 1 / types.size }));
  if (mix.length === 0)
    return { spec: null, setId: null, missing: "The set names no player type that exists" };
  const index = new Map(levels.map((l, i) => [l.id, i]));
  const steps = input.files.steps.flatMap((row) => {
    const id = str(row.id);
    const level = index.get(str(row.level) ?? "");
    return id && level !== undefined ? [{ id, label: labelOf(row, id), level }] : [];
  });
  return {
    setId: set ? (str(set.id) ?? null) : null,
    spec: {
      levels,
      steps,
      mix,
      runs: options.runs ?? DEFAULT_RUNS,
      cohort: options.cohort ?? DEFAULT_COHORT,
      days: options.days ?? DEFAULT_DAYS,
      seed: options.seed ?? DEFAULT_SEED,
    },
  };
}

function realLeaks(m: Measured): { leaks: Leak[]; notEnough: number } {
  const leaks: Leak[] = [];
  let notEnough = 0;
  const points = [...m.steps, ...m.levels];
  for (const p of points) {
    if (p.lost === 0) continue;
    if (p.lostShare.wide) {
      notEnough++;
      continue;
    }
    leaks.push({
      source: "real",
      kind: p.kind,
      id: p.id,
      label: p.label,
      lost: p.lost,
      share: p.lostShare,
      types: [],
      text: `${p.label}: ${p.lost} of ${p.lostShare.n} players lost, ${shareText(p.lostShare)}`,
    });
  }
  for (const d of m.days) {
    const lost = d.share.n - d.share.k;
    if (lost === 0) continue;
    const s = share(lost, d.share.n);
    if (s.wide) {
      notEnough++;
      continue;
    }
    leaks.push({
      source: "real",
      kind: "day",
      id: `d${d.day}`,
      label: `Day ${d.day}`,
      lost,
      share: s,
      types: [],
      text: `Day ${d.day}: ${lost} of ${d.share.n} players didn't return, ${shareText(s)}`,
    });
  }
  return { leaks, notEnough };
}

/** Levels bots measured and never finished: every player of those types is lost there. */
function botLeaks(bots: BotLevel[], input: RetentionInput, setId: string | null): Leak[] {
  const types = new Map(input.files.players.map((r) => [str(r.id) ?? "", playerType(r)]));
  const mix = (setRow(input, setId ?? undefined)?.mix ?? null) as Record<string, unknown> | null;
  return bots.flatMap((b): Leak[] => {
    if (!botMeasured(b) || b.passes > 0) return [];
    const total = b.byType.reduce((a, t) => a + (mix ? (num(mix[t.id]) ?? 0) : 1), 0);
    const all = mix
      ? Object.values(mix).reduce<number>((a, v) => a + (num(v) ?? 0), 0)
      : b.byType.length;
    const extra = [
      b.deadEnds > 0 ? `${b.deadEnds} dead end${b.deadEnds === 1 ? "" : "s"}` : "",
      b.timeouts > 0 ? `${b.timeouts} never ended` : "",
    ].filter(Boolean);
    return [
      {
        source: "bots",
        kind: "level",
        id: b.id,
        label: b.label,
        lost: Math.round((all > 0 ? total / all : 1) * 100),
        types: b.byType.map((t) => ({
          id: t.id,
          name: types.get(t.id)?.name ?? t.id,
          share: 1,
        })),
        text: `${b.label}: no bot finished it (0 of ${b.attempts} attempts${extra.length > 0 ? `; ${extra.join(", ")}` : ""})`,
      },
    ];
  });
}

function simLeaks(sim: SimResult): Leak[] {
  const { spec } = sim;
  return sim.all.lost.flatMap((b, i): Leak[] => {
    if (b.mid <= 0) return [];
    const end = i >= spec.levels.length;
    const types = sim.types
      .map((t) => ({ id: t.id, name: t.name, share: t.lost[i]?.mid ?? 0 }))
      .filter((t) => t.share > 0)
      .sort((a, b) => b.share - a.share);
    const label = end ? "After the last level" : placeName(spec, i);
    const who = types
      .slice(0, 2)
      .map((t) => t.name)
      .join(", ");
    return [
      {
        source: "simulated",
        kind: end ? "end" : "level",
        id: end ? "end" : (spec.levels[i]?.id ?? ""),
        label,
        lost: Math.round(b.mid * 100),
        band: b,
        types,
        text: `${label}: ${pct(b.mid)} of simulated players lost (${Math.round(b.lo * 100)}–${pct(b.hi)})${who ? `, mostly ${who}` : ""}`,
      },
    ];
  });
}

/** Everything the tab, `mosim sim` and the done-nudge show. */
export function analyze(input: RetentionInput, options: AnalyzeOptions): Analysis {
  const measured = measure(input, options.now);
  const bots = botLevels(input);
  // Once the types are fitted to real players, their pass rates are read at the set's skill.
  const readSkill = input.calibrated ? meanSkill(input, options.set) : MEASURED_SKILL;
  const { levels, label } = modelLevels(input, measured, options.overrides, bots, readSkill);
  const { spec, setId, missing } = specFor(input, levels, options);
  const sim = spec ? simulate(spec) : null;
  const real = realLeaks(measured);
  // A what-if never makes a leak.
  const simulated = sim && label.kind !== "what-if" ? simLeaks(sim) : [];
  const leaks = [
    ...real.leaks.sort((a, b) => b.lost - a.lost),
    ...botLeaks(bots, input, setId).sort((a, b) => b.lost - a.lost),
    ...simulated.sort((a, b) => b.lost - a.lost),
  ];
  return {
    measured,
    bots,
    botRuns: (input.bots ?? []).length,
    sim,
    ...(missing ? { simMissing: missing } : {}),
    label,
    setId,
    leaks,
    notEnough: real.notEnough,
    key: hashOf({
      spec,
      setId,
      overrides: options.overrides ?? {},
      label,
      leaks: leaks.map((l) => l.text),
    }),
  };
}

/** What a run is remembered by, to say what changed next time (`mosim sim`, the done-nudge). */
export interface Fingerprint {
  key: string;
  label: Label["kind"];
  /** Type id → furthest level index and its words. */
  furthest: Record<string, { index: number; place: string; name: string }>;
  /** Type id → whole percent of that type starting each level (median of runs). */
  reach?: Record<string, number[]>;
  /** Level words, in order. */
  places?: string[];
  top?: string;
}

export function fingerprint(a: Analysis): Fingerprint {
  const furthest: Fingerprint["furthest"] = {};
  const reach: Record<string, number[]> = {};
  if (a.sim)
    for (const t of a.sim.types) {
      furthest[t.id] = {
        index: t.furthest,
        place: placeName(a.sim.spec, t.furthest),
        name: t.name,
      };
      reach[t.id] = t.reach.map((b) => Math.round(b.mid * 100));
    }
  const places = a.sim?.spec.levels.map((l) => l.label) ?? [];
  const top = a.leaks[0]?.text;
  return { key: a.key, label: a.label.kind, furthest, reach, places, ...(top ? { top } : {}) };
}

/**
 * "Impatient players reach Forest 3 instead of Forest 2; Grinders unchanged". When the typical
 * furthest level stays, the level whose reach moved most: "31% of Impatient players reach Forest 4
 * (was 18%)".
 */
export function compare(before: Fingerprint, after: Fingerprint): string[] {
  const moved: string[] = [];
  const same: string[] = [];
  for (const [id, now] of Object.entries(after.furthest)) {
    const was = before.furthest[id];
    if (!was) continue;
    if (was.index !== now.index) {
      moved.push(`${now.name} players reach ${now.place} instead of ${was.place}`);
      continue;
    }
    const a = before.reach?.[id] ?? [];
    const b = after.reach?.[id] ?? [];
    let at = -1;
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const d = Math.abs((b[i] ?? 0) - (a[i] ?? 0));
      if (d > 0 && (at < 0 || d > Math.abs((b[at] ?? 0) - (a[at] ?? 0)))) at = i;
    }
    if (at < 0) same.push(now.name);
    else
      moved.push(
        `${b[at]}% of ${now.name} players reach ${after.places?.[at] ?? `level ${at + 1}`} (was ${a[at]}%)`,
      );
  }
  if (moved.length === 0 && same.length === 0) return [];
  if (moved.length === 0) return ["Every player type gets as far as before"];
  return [...moved, ...(same.length > 0 ? [`${same.join(", ")} unchanged`] : [])];
}

export function labelText(label: Label): string {
  if (label.kind === "real") return `from real plays (${label.players} players)`;
  if (label.kind === "measured")
    return `measured (bot runs: ${label.runs}${label.players > 0 ? `, plays: ${label.players} players` : ""})`;
  if (label.kind === "calibrated")
    return `calibrated on ${label.players} players${label.runs > 0 ? `, bot runs: ${label.runs}` : ""}`;
  const shown = label.guesses.slice(0, 2).join("; ");
  const more = label.guesses.length > 2 ? `; +${label.guesses.length - 2} levels` : "";
  return `what-if with your numbers (${shown}${more})`;
}

/** At most five lines for agents: top leak, what changed since last run, the label. */
export function summaryLines(a: Analysis, previous: Fingerprint | null): string[] {
  const now = fingerprint(a);
  if (previous && previous.key === now.key) return ["unchanged since last run"];
  const lines: string[] = [];
  if (!a.sim && a.simMissing) lines.push(a.simMissing);
  const top = a.leaks[0];
  if (top) lines.push(`Top leak: ${top.text}`);
  else if (a.measured.players === 0 && a.botRuns === 0)
    lines.push("No plays yet: play the game in Play to measure");
  else if (a.notEnough > 0) lines.push("Leaks: not enough players yet");
  else lines.push("No leaks measured");
  if (previous) {
    const changes = compare(previous, now);
    if (changes.length > 0) lines.push(`vs last run: ${changes.slice(0, 2).join("; ")}`);
  }
  lines.push(`Label: ${labelText(a.label)}`);
  return lines.slice(0, 5);
}

export { idsOf };
