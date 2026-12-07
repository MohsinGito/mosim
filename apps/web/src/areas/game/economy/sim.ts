/**
 * The economy simulator (doc 17, E3): one deterministic player, 0 tokens, run on every edit. It
 * reads the same files the game does through `@mosim/runtime`'s `Economy`, so a reward means the
 * same thing here and in the game.
 */
import type { Amounts, Economy, JsonObject } from "@mosim/runtime";

/** How the simulated player plays. Overridden by `sim.*` knobs in `tuning.json`. */
export interface SimSettings {
  days: number;
  sessionsPerDay: number;
  minutesPerSession: number;
  /** Levels (stages) played per session: `per: "level"` sources fire this often. */
  levelsPerSession: number;
  /** The curve that turns total XP into the player level (`sim.xpCurve`, else guessed). */
  xpCurve?: string | undefined;
}

export const DEFAULT_SIM: SimSettings = {
  days: 30,
  sessionsPerDay: 3,
  minutesPerSession: 8,
  levelsPerSession: 3,
};

export interface SimDay {
  day: number;
  /** Balance per currency at the end of the day. */
  balance: Amounts;
  earned: Amounts;
  spent: Amounts;
  level: number;
}

export interface Reached {
  id: string;
  name: string;
  /** Session number (1-based) it happened in, or null when it never did. */
  session: number | null;
  day: number | null;
}

export interface SinkResult {
  id: string;
  name: string;
  /** Times bought (tiers for curve sinks). */
  bought: number;
  /** Highest tier the curve has (null for one-off sinks). */
  tiers: number | null;
  first: Reached;
}

export interface SimWarning {
  kind: "inflation" | "unaffordable" | "unreached" | "skipped" | "dry";
  message: string;
  ref?: string;
}

export interface SimResult {
  settings: SimSettings;
  days: SimDay[];
  /** Player level by session (index 0 = after session 1). */
  levels: number[];
  unlocks: Reached[];
  sinks: SinkResult[];
  /** Sources the simulator can't place in time (no `per`, or a track it doesn't know). */
  skipped: string[];
  warnings: SimWarning[];
  /** Whether the level comes from an XP curve (else it counts levels played). */
  xpCurve: string | null;
}

const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const idOf = (row: JsonObject) => (typeof row.id === "number" ? String(row.id) : str(row.id));
const nameOf = (row: JsonObject, id: string) => str(row.name) ?? id;

function add(into: Amounts, from: Amounts, sign = 1) {
  for (const [c, n] of Object.entries(from)) into[c] = (into[c] ?? 0) + sign * n;
}

/** Settings from `sim.*` knobs, over the defaults. */
export function simSettings(economy: Economy): SimSettings {
  const knob = (id: string) => {
    const row = economy.rows("tuning").find((r) => r.id === id);
    return row ? num(row.value) : undefined;
  };
  const xp = economy.rows("tuning").find((r) => r.id === "sim.xpCurve");
  return {
    days: Math.min(Math.max(Math.round(knob("sim.days") ?? DEFAULT_SIM.days), 1), 365),
    sessionsPerDay: Math.max(knob("sim.sessionsPerDay") ?? DEFAULT_SIM.sessionsPerDay, 1),
    minutesPerSession: Math.max(knob("sim.minutesPerSession") ?? DEFAULT_SIM.minutesPerSession, 1),
    levelsPerSession: Math.max(knob("sim.levelsPerSession") ?? DEFAULT_SIM.levelsPerSession, 0),
    xpCurve: xp ? str(xp.value) : undefined,
  };
}

/** The XP curve: `sim.xpCurve`, else a curve with a column named for an `xp` currency or "xp". */
function findXpCurve(economy: Economy, curves: string[], settings: SimSettings) {
  const xpIds = economy
    .currencies()
    .filter((c) => c.kind === "xp" || c.id === "xp")
    .map((c) => c.id);
  if (xpIds.length === 0) return null;
  const pick =
    (settings.xpCurve && curves.includes(settings.xpCurve) ? settings.xpCurve : undefined) ??
    curves.find((id) => economy.curve(id).columns.some((c) => xpIds.includes(c))) ??
    curves.find((id) => /xp|exp|level/i.test(id));
  if (!pick) return null;
  const curve = economy.curve(pick);
  const column = curve.columns.find((c) => xpIds.includes(c));
  return { id: pick, currency: xpIds[0] ?? "xp", column };
}

const SOURCE_PERIODS = new Set(["level", "session", "day", "action", "once"]);

/** Runs the simulated player through `settings.days` days. */
export function simulate(
  economy: Economy,
  curves: string[],
  settings: SimSettings = simSettings(economy),
): SimResult {
  const balance: Amounts = { ...economy.start() };
  const caps = new Map<string, number>();
  for (const c of economy.currencies()) {
    const cap = num(c.cap);
    if (cap !== undefined) caps.set(c.id, cap);
  }
  const xp = findXpCurve(economy, curves, settings);
  let totalXp = 0;
  let played = 0;
  const levelNow = () =>
    xp ? Math.max(economy.curve(xp.id).find(totalXp, xp.column) + 1, 1) : played + 1;

  const sources = economy.rows("sources");
  const sinks = economy.rows("sinks");
  const skipped = new Set<string>();
  const sourceIds = [...new Set(sources.flatMap((r) => idOf(r) ?? []))];
  // The first row of each id says how often it happens: looked up once, not per play.
  const firstRows = (rows: JsonObject[]) => {
    const out = new Map<string, JsonObject>();
    for (const r of rows) {
      const id = idOf(r);
      if (id !== undefined && !out.has(id)) out.set(id, r);
    }
    return out;
  };
  const perOf = (id: string, rows: Map<string, JsonObject>) => {
    const row = rows.get(id);
    return { per: str(row?.per), times: num(row?.times) ?? 1, row };
  };
  const sourceRows = firstRows(sources);
  const sinkRows = firstRows(sinks);
  const sourcePlan = sourceIds.map((id) => ({ id, ...perOf(id, sourceRows) }));
  const perLevel = sourcePlan.filter((s) => s.per === "level");

  // Sinks: curve sinks are tiers bought in order; others are bought `times` per `per` (default once).
  const sinkIds = [...new Set(sinks.flatMap((r) => idOf(r) ?? []))];
  const sinkState = sinkIds.map((id) => {
    const { per, times, row } = perOf(id, sinkRows);
    const curveId = str(row?.curve);
    const tiers = curveId ? economy.curve(curveId).last : null;
    return {
      id,
      name: row ? nameOf(row, id) : id,
      per: per ?? "once",
      times,
      tiers,
      bought: 0,
      boughtThisPeriod: 0,
      first: null as { session: number; day: number } | null,
    };
  });

  const unlocks = economy.allUnlocks().map((u) => ({
    id: u.id,
    name: nameOf(u, u.id),
    track: u.track,
    at: u.at,
    reached: null as { session: number; day: number } | null,
  }));

  const days: SimDay[] = [];
  const levels: number[] = [];
  let session = 0;
  const cap = () => {
    for (const [c, n] of caps) if ((balance[c] ?? 0) > n) balance[c] = n;
  };

  for (let day = 1; day <= settings.days; day++) {
    const earned: Amounts = {};
    const spent: Amounts = {};
    const sessions = Math.round(settings.sessionsPerDay);
    for (const s of sinkState) if (s.per === "day") s.boughtThisPeriod = 0;
    for (let k = 0; k < sessions; k++) {
      session++;
      for (const s of sinkState) if (s.per === "session") s.boughtThisPeriod = 0;
      const give = (id: string) => {
        const amounts = economy.reward(id, { level: levelNow() });
        add(balance, amounts);
        add(earned, amounts);
        if (xp) totalXp += amounts[xp.currency] ?? 0;
        cap();
      };
      for (const { id, per, times } of sourcePlan) {
        if (!per || !SOURCE_PERIODS.has(per)) {
          skipped.add(id);
          continue;
        }
        const count =
          per === "once"
            ? session === 1
              ? 1
              : 0
            : per === "day"
              ? k === 0
                ? times
                : 0
              : per === "session" || per === "action"
                ? times
                : 0;
        for (let i = 0; i < count; i++) give(id);
      }
      // Levels played this session.
      const plays = Math.round(settings.levelsPerSession);
      for (let p = 0; p < plays; p++) {
        played++;
        for (const { id, times } of perLevel) for (let i = 0; i < times; i++) give(id);
      }
      // Spend: cheapest-first is hard to read; sinks.json order is the designer's priority.
      for (const s of sinkState) {
        for (let guard = 0; guard < 1000; guard++) {
          const isTier = s.tiers !== null;
          if (isTier && s.bought >= (s.tiers ?? 0)) break;
          if (!isTier && s.boughtThisPeriod >= s.times) break;
          const level = isTier ? s.bought + 1 : levelNow();
          const cost = economy.cost(s.id, { level });
          if (Object.keys(cost).length === 0) break;
          if (!economy.afford(s.id, balance, { level })) break;
          add(balance, cost, -1);
          add(spent, cost);
          s.bought++;
          s.boughtThisPeriod++;
          s.first ??= { session, day };
        }
      }
      const level = levelNow();
      levels.push(level);
      for (const u of unlocks) {
        const value = u.track === "day" ? day : u.track === "session" ? session : level;
        if (!u.reached && ["level", "day", "session"].includes(u.track) && value >= u.at) {
          u.reached = { session, day };
        }
      }
    }
    days.push({ day, balance: { ...balance }, earned, spent, level: levelNow() });
  }

  const result: SimResult = {
    settings,
    days,
    levels,
    unlocks: unlocks.map((u) => ({
      id: u.id,
      name: u.name,
      session: u.reached?.session ?? null,
      day: u.reached?.day ?? null,
    })),
    sinks: sinkState.map((s) => ({
      id: s.id,
      name: s.name,
      bought: s.bought,
      tiers: s.tiers,
      first: {
        id: s.id,
        name: s.name,
        session: s.first?.session ?? null,
        day: s.first?.day ?? null,
      },
    })),
    skipped: [...skipped],
    warnings: [],
    xpCurve: xp?.id ?? null,
  };
  result.warnings = warnings(economy, result, unlocks);
  return result;
}

function warnings(
  economy: Economy,
  r: SimResult,
  unlocks: { id: string; name: string; track: string }[],
): SimWarning[] {
  const out: SimWarning[] = [];
  const last = r.days[r.days.length - 1];
  const middle = r.days[Math.floor((r.days.length - 1) / 2)];
  // "Late" is the last third of the run.
  const late = r.days.slice(-Math.max(2, Math.floor(r.days.length / 3)));
  for (const c of economy.currencies()) {
    if (c.kind === "xp" || !last || !middle) continue;
    const end = last.balance[c.id] ?? 0;
    const mid = middle.balance[c.id] ?? 0;
    const spentLate = late.reduce((n, d) => n + (d.spent[c.id] ?? 0), 0);
    const earnedLate = late.reduce((n, d) => n + (d.earned[c.id] ?? 0), 0);
    const name = str(c.name) ?? c.id;
    if (earnedLate > 0 && spentLate < earnedLate * 0.25 && end > mid * 2 && end > 0) {
      out.push({
        kind: "inflation",
        message: `${name} piles up: by day ${last.day} players spend under a quarter of what they earn`,
        ref: `currency:${c.id}`,
      });
    }
    if (earnedLate === 0 && end === 0 && (economy.start()[c.id] ?? 0) > 0) {
      out.push({
        kind: "dry",
        message: `${name} runs out and nothing refills it`,
        ref: `currency:${c.id}`,
      });
    }
  }
  for (const s of r.sinks) {
    if (s.bought === 0) {
      out.push({
        kind: "unaffordable",
        message: `${s.name} is never affordable in ${r.settings.days} days`,
        ref: `sink:${s.id}`,
      });
    }
  }
  for (const u of r.unlocks) {
    const track = unlocks.find((x) => x.id === u.id)?.track ?? "";
    if (u.session === null && ["level", "day", "session"].includes(track)) {
      out.push({
        kind: "unreached",
        message: `${u.name} isn't reached in ${r.settings.days} days`,
        ref: `unlock:${u.id}`,
      });
    }
  }
  if (r.skipped.length > 0) {
    out.push({
      kind: "skipped",
      message: `${r.skipped.length === 1 ? "1 source has" : `${r.skipped.length} sources have`} no per (level, session, day, action, once), so the simulator leaves ${r.skipped.length === 1 ? "it" : "them"} out: ${r.skipped.slice(0, 4).join(", ")}`,
    });
  }
  return out;
}

/** Minutes of play to reach a level, or null when the simulated player never gets there. */
export function minutesToLevel(r: SimResult, level: number): number | null {
  const i = r.levels.findIndex((l) => l >= level);
  return i < 0 ? null : (i + 1) * r.settings.minutesPerSession;
}

/** "about 3 h", "about 25 min", "about 2 days". */
export function playTime(minutes: number | null, r: SimResult): string {
  if (minutes === null) return `more than ${r.settings.days} days`;
  if (minutes < 60) return `about ${Math.max(1, Math.round(minutes))} min of play`;
  const hours = minutes / 60;
  return `about ${hours < 10 ? hours.toFixed(1).replace(/\.0$/, "") : Math.round(hours)} h of play`;
}

function whenText(x: { day: number | null; session: number | null }, r: SimResult): string {
  if (x.day === null || x.session === null) return `not within ${r.settings.days} days`;
  return x.day === 1 ? `on day 1 (session ${x.session})` : `on day ${x.day}`;
}

export const fmt = (n: number) =>
  Math.abs(n) >= 10_000
    ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, "")}k`
    : Math.abs(n) < 100 && !Number.isInteger(n)
      ? String(Math.round(n * 100) / 100)
      : Math.round(n).toLocaleString("en-US");

/** One plain sentence per currency for the Economy tab. */
export function currencySentence(economy: Economy, r: SimResult, id: string): string {
  const c = economy.currencies().find((x) => x.id === id);
  const name = str(c?.name) ?? id;
  const first = r.days.slice(0, 7);
  const avg = (key: "earned" | "spent") =>
    first.reduce((n, d) => n + (d[key][id] ?? 0), 0) / Math.max(first.length, 1);
  const earn = avg("earned");
  const spend = avg("spent");
  const start = economy.start()[id] ?? 0;
  const parts: string[] = [];
  if (start > 0) parts.push(`${fmt(start)} to start`);
  if (earn > 0) parts.push(`players earn about ${fmt(earn)} a day`);
  if (spend > 0) parts.push(`spend about ${fmt(spend)}`);
  if (parts.length === 0) return `${name}: nothing earns or spends it yet.`;
  const w = r.warnings.find((x) => x.ref === `currency:${id}`);
  const sentence = `${parts.join(", ")}.`;
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}${w ? ` ${w.message}.` : ""}`;
}

/** When a sink's first purchase happens, in words. */
export function sinkSentence(r: SimResult, id: string): string {
  const s = r.sinks.find((x) => x.id === id);
  if (!s) return "";
  const first = `First bought ${whenText(s.first, r)}`;
  if (s.tiers !== null)
    return `${first}; ${s.bought} of ${s.tiers} tiers by day ${r.settings.days}.`;
  return `${first}.`;
}

export function unlockSentence(r: SimResult, id: string): string {
  const u = r.unlocks.find((x) => x.id === id);
  return u ? `Reached ${whenText(u, r)}` : "";
}

/** "Level 10 takes about 1 h of play, level 20 about 3 h". */
export function levelSentence(r: SimResult, max: number): string {
  const marks = [5, 10, 20, 30, 50].filter((l) => l <= max);
  if (marks.length === 0) return "";
  const bits = marks.slice(0, 3).map((l, i) => {
    const t = playTime(minutesToLevel(r, l), r);
    return i === 0 ? `Level ${l} takes ${t}` : `level ${l} ${t.replace(" of play", "")}`;
  });
  return `${bits.join(", ")}.`;
}
