/**
 * The economy and progression data (`.mosim/content/economy/`, doc 17) as the game sees it. The game never
 * holds a balance number; it asks by id: `economy.reward(id)`, `economy.cost(id, { level })`,
 * `economy.curve(id).at(level)`, `economy.unlocked(id, { level })`, `economy.tune(id, fallback)`.
 */
import type { Json, JsonObject } from "./json";
import { num, obj, str } from "./json";
import { type RetentionKind, retentionIds } from "./retention";
import type { IssueDetail } from "./runtime";

declare global {
  /**
   * The game's economy ids by ref kind (`source: "level.complete" | …`), written by the Vite plugin
   * to `.mosim/types/mosim-ids.d.ts` (doc 17). Until that file is included every id is a string.
   */
  interface MosimIds {}
}

/** The ref kinds an economy id can be. */
export type EconomyKind = "currency" | "source" | "sink" | "curve" | "unlock" | "tune";

/** An id of one kind: the game's own ids once `mosim-ids.d.ts` is included, else any string. */
export type EconomyId<K extends EconomyKind> = MosimIds extends { [P in K]: infer U extends string }
  ? U
  : string;

/** Currency id → amount. */
export type Amounts = Record<string, number>;

/** What a reward or cost depends on: `level` is the x a curve is read at. */
export interface EconomyContext {
  level?: number;
}

/** Progress counters the game passes to unlock checks (`{ level: 12, chapter: 2 }`). */
export type Progress = Record<string, number>;

export interface Currency extends JsonObject {
  id: string;
}

export interface Unlock extends JsonObject {
  id: string;
  track: string;
  at: number;
}

/** A parsed CSV: the header and the cells of each row (quotes handled, blank lines skipped). */
export function parseCsv(text: string): { columns: string[]; rows: string[][] } {
  const lines: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(cell);
      if (row.some((x) => x.trim() !== "")) lines.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== "")) lines.push(row);
  const [head, ...rest] = lines;
  return { columns: (head ?? []).map((h) => h.trim()), rows: rest };
}

function cellValue(cell: string): Json {
  const t = cell.trim();
  if (t === "") return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : t;
}

/** CSV rows as objects keyed by the header (numbers parsed). */
function csvRows(text: string): JsonObject[] {
  const { columns, rows } = parseCsv(text);
  return rows.map((cells) => {
    const o: JsonObject = {};
    columns.forEach((c, i) => {
      if (c) o[c] = cellValue(cells[i] ?? "");
    });
    return o;
  });
}

/**
 * A curve from `economy/curves/<id>.csv`: the first column is x (level, day, stage), the others
 * are values. Between rows it interpolates linearly; past either end it holds the end value.
 */
export class Curve {
  /** The value columns (every column after the first). */
  readonly columns: string[];
  private readonly xs: number[];
  private readonly values: number[][];

  constructor(
    readonly id: string,
    text: string,
    private readonly warn: (message: string) => void = () => {},
  ) {
    const { columns, rows } = parseCsv(text);
    this.columns = columns.slice(1);
    const parsed = rows
      .map((cells) => cells.map((c) => Number(c.trim())))
      .filter((cells) => cells.length > 0 && Number.isFinite(cells[0]))
      .sort((a, b) => (a[0] ?? 0) - (b[0] ?? 0));
    this.xs = parsed.map((r) => r[0] ?? 0);
    this.values = parsed.map((r) => r.slice(1).map((v) => (Number.isFinite(v) ? v : 0)));
  }

  /** The first and last x (0 for an empty curve). */
  get first(): number {
    return this.xs[0] ?? 0;
  }

  get last(): number {
    return this.xs[this.xs.length - 1] ?? 0;
  }

  private col(column: string | undefined): number {
    if (column === undefined) return 0;
    const i = this.columns.indexOf(column);
    if (i < 0)
      this.warn(`curve "${this.id}" has no column "${column}" (${this.columns.join(", ")})`);
    return Math.max(i, 0);
  }

  /** The value at x, in `column` (default: the first value column). */
  at(x: number, column?: string): number {
    const c = this.col(column);
    const xs = this.xs;
    const n = xs.length;
    if (n === 0) return 0;
    const v = (i: number) => this.values[i]?.[c] ?? 0;
    if (x <= (xs[0] ?? 0)) return v(0);
    if (x >= (xs[n - 1] ?? 0)) return v(n - 1);
    let hi = 1;
    while ((xs[hi] ?? 0) < x) hi++;
    const x0 = xs[hi - 1] ?? 0;
    const x1 = xs[hi] ?? 0;
    const t = x1 === x0 ? 0 : (x - x0) / (x1 - x0);
    return v(hi - 1) + (v(hi) - v(hi - 1)) * t;
  }

  /** The running total of rows with x up to `to` (total XP to reach a level). */
  sum(to: number, column?: string): number {
    const c = this.col(column);
    let total = 0;
    for (let i = 0; i < this.xs.length && (this.xs[i] ?? 0) <= to; i++) {
      total += this.values[i]?.[c] ?? 0;
    }
    return total;
  }

  /**
   * The reverse of `sum`: the highest x whose running total is within `total` (the level a
   * total XP covers), or one below the first x when even the first row is out of reach.
   */
  find(total: number, column?: string): number {
    const c = this.col(column);
    let running = 0;
    let found = this.first - 1;
    for (let i = 0; i < this.xs.length; i++) {
      running += this.values[i]?.[c] ?? 0;
      if (running > total) break;
      found = this.xs[i] ?? found;
    }
    return found;
  }

  /** `[x, value]` for every row. */
  points(column?: string): [number, number][] {
    const c = this.col(column);
    return this.xs.map((x, i) => [x, this.values[i]?.[c] ?? 0]);
  }
}

/** The file each known list lives in, for warnings. */
const FILES = {
  currency: "economy/currencies.json",
  source: "economy/sources.json",
  sink: "economy/sinks.json",
  unlock: "economy/unlocks.json",
  tune: "economy/tuning.json",
} as const;

type Warn = (message: string, detail: IssueDetail) => void;

export class Economy {
  private lists = new Map<string, JsonObject[]>();
  private currencyById = new Map<string, Currency>();
  private sources = new Map<string, JsonObject[]>();
  private sinks = new Map<string, JsonObject[]>();
  private unlocks = new Map<string, Unlock>();
  private tuning = new Map<string, JsonObject>();
  private curves = new Map<string, Curve>();
  private listeners = new Set<() => void>();
  private rewardListeners = new Set<(id: string, amounts: Amounts) => void>();

  constructor(
    private readonly files: () => Record<string, Json>,
    private readonly curveFiles: () => Record<string, string>,
    private readonly warn: Warn = () => {},
  ) {
    this.reload();
  }

  /** Re-reads the files after a hot reload or a live edit, then tells `onChange` listeners. */
  reload(): void {
    this.lists.clear();
    for (const [file, data] of Object.entries(this.files())) {
      this.lists.set(file, listOf(file, data));
    }
    this.currencyById = new Map();
    for (const row of this.lists.get("currencies") ?? []) {
      const id = idOf(row);
      if (id) this.currencyById.set(id, { ...row, id });
    }
    this.sources = grouped(this.lists.get("sources"));
    this.sinks = grouped(this.lists.get("sinks"));
    this.unlocks = new Map();
    for (const row of this.lists.get("unlocks") ?? []) {
      const id = idOf(row);
      const track = str(row.track);
      const at = num(row.at);
      if (id && track && at !== undefined) this.unlocks.set(id, { ...row, id, track, at });
    }
    this.tuning = new Map();
    for (const row of this.lists.get("tuning") ?? []) {
      const id = idOf(row);
      if (id) this.tuning.set(id, row);
    }
    this.curves.clear();
    for (const fn of this.listeners) fn();
  }

  /** Called after the economy files change, for values a game cached at boot. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Called with every reward the game asks for (bot runs time the first reward, doc 22). */
  onReward(fn: (id: string, amounts: Amounts) => void): () => void {
    this.rewardListeners.add(fn);
    return () => this.rewardListeners.delete(fn);
  }

  private missing(kind: keyof typeof FILES, id: string, what: string): void {
    this.warn(`economy has no ${what} "${id}" (${FILES[kind]})`, {
      code: "economy.missing",
      ref: `${kind}:${id}`,
      file: FILES[kind],
    });
  }

  currency(id: EconomyId<"currency">): Currency | undefined {
    const c = this.currencyById.get(id);
    if (!c) this.missing("currency", id, "currency");
    return c;
  }

  currencies(): Currency[] {
    return [...this.currencyById.values()];
  }

  /** What a new player starts with, from each currency's `start`. */
  start(): Amounts {
    const out: Amounts = {};
    for (const c of this.currencyById.values()) {
      const n = num(c.start);
      if (n !== undefined) out[c.id] = n;
    }
    return out;
  }

  /** What a source gives (`{ gold: 50, xp: 120 }`); empty when the id is unknown. */
  reward(id: EconomyId<"source">, context: EconomyContext = {}): Amounts {
    const rows = this.sources.get(id);
    if (!rows) {
      this.missing("source", id, "source");
      return {};
    }
    const amounts = this.amounts(rows, "gives", context);
    for (const fn of this.rewardListeners) fn(id, amounts);
    return amounts;
  }

  /** What a sink costs (`{ gold: 340 }`); empty when the id is unknown. */
  cost(id: EconomyId<"sink">, context: EconomyContext = {}): Amounts {
    const rows = this.sinks.get(id);
    if (!rows) {
      this.missing("sink", id, "sink");
      return {};
    }
    return this.amounts(rows, "costs", context);
  }

  /** Whether `balance` covers the sink's cost (false when the sink is unknown). */
  afford(id: EconomyId<"sink">, balance: Amounts, context: EconomyContext = {}): boolean {
    if (!this.sinks.has(id)) {
      this.missing("sink", id, "sink");
      return false;
    }
    return Object.entries(this.cost(id, context)).every(([c, n]) => (balance[c] ?? 0) >= n);
  }

  /** A curve; an unknown id gives a flat zero curve (and warns). */
  curve(id: EconomyId<"curve">): Curve {
    let c = this.curves.get(id);
    if (c) return c;
    const text = this.curveFiles()[id];
    if (text === undefined) {
      this.warn(`economy has no curve "${id}" (economy/curves/${id}.csv)`, {
        code: "economy.missing",
        ref: `curve:${id}`,
        file: `economy/curves/${id}.csv`,
      });
    }
    c = new Curve(id, text ?? "", (m) =>
      this.warn(m, { code: "economy.curve", ref: `curve:${id}`, file: `economy/curves/${id}.csv` }),
    );
    if (text !== undefined) this.curves.set(id, c);
    return c;
  }

  unlock(id: EconomyId<"unlock">): Unlock | undefined {
    const u = this.unlocks.get(id);
    if (!u) this.missing("unlock", id, "unlock");
    return u;
  }

  /** Whether the unlock is open for this progress (`{ level: 12 }`); false when unknown. */
  unlocked(id: EconomyId<"unlock">, progress: Progress): boolean {
    const u = this.unlock(id);
    if (!u) return false;
    const v = progress[u.track];
    return v !== undefined && v >= u.at;
  }

  /** What opens exactly at this value of a track ("what's new at level 12"). */
  unlocksAt(track: string, value: number): Unlock[] {
    return [...this.unlocks.values()].filter((u) => u.track === track && u.at === value);
  }

  allUnlocks(): Unlock[] {
    return [...this.unlocks.values()];
  }

  /** A knob from `tuning.json`; the fallback when it's missing or of another type. */
  tune<T extends number | boolean | string>(id: EconomyId<"tune">, fallback: T): T {
    const row = this.tuning.get(id);
    if (!row) {
      this.missing("tune", id, "tuning knob");
      return fallback;
    }
    const v = row.value;
    if (typeof v !== typeof fallback) {
      this.warn(
        `tuning "${id}" is ${JSON.stringify(v)}, but the code expects a ${typeof fallback}`,
        {
          code: "economy.type",
          ref: `tune:${id}`,
          file: FILES.tune,
        },
      );
      return fallback;
    }
    return v as T;
  }

  /** Any economy list by file (`rows("skus")` for `economy/skus.csv`). */
  rows(file: string): JsonObject[] {
    const list = this.lists.get(file);
    if (!list) {
      this.warn(`economy has no file "${file}" (economy/${file}.json or .csv)`, {
        code: "economy.missing",
        file: `economy/${file}.json`,
      });
    }
    return list ?? [];
  }

  row(file: string, id: string | number): JsonObject | undefined {
    const r = this.rows(file).find((x) => x.id === id || String(x.id) === String(id));
    if (!r) {
      this.warn(`economy/${file} has no row "${id}"`, {
        code: "economy.missing",
        file: `economy/${file}.json`,
      });
    }
    return r;
  }

  /**
   * Amounts from rows of one source or sink, summed. Each row may say them as a map (`gives`,
   * `costs`), a `currency` + `amount` pair, columns named after currencies, or a `curve`.
   */
  private amounts(rows: JsonObject[], key: "gives" | "costs", context: EconomyContext): Amounts {
    const out: Amounts = {};
    const add = (c: string, n: number | undefined) => {
      if (n !== undefined) out[c] = (out[c] ?? 0) + n;
    };
    for (const row of rows) {
      for (const [c, n] of Object.entries(obj(row[key]) ?? {})) add(c, num(n));
      const currency = str(row.currency);
      if (currency) add(currency, num(row.amount));
      for (const [k, n] of Object.entries(row)) {
        if (this.currencyById.has(k)) add(k, num(n));
      }
      const curveId = str(row.curve);
      if (curveId) {
        // A row may name any curve, typed ids or not.
        const curve = this.curve(curveId as EconomyId<"curve">);
        const level = context.level ?? curve.first;
        const cols = curve.columns.filter((c) => this.currencyById.has(c));
        if (cols.length > 0) for (const c of cols) add(c, curve.at(level, c));
        else if (currency) add(currency, curve.at(level));
      }
    }
    return out;
  }
}

function idOf(row: JsonObject): string | undefined {
  const id = row.id;
  return typeof id === "number" ? String(id) : str(id);
}

/** A file's rows: CSV text, or the list named for the file (else its first list). */
function listOf(file: string, data: Json): JsonObject[] {
  if (typeof data === "string") return csvRows(data);
  const o = obj(data);
  if (!o) return [];
  const list =
    o[file] ?? Object.entries(o).find(([k, v]) => !k.startsWith("$") && Array.isArray(v))?.[1];
  return Array.isArray(list) ? list.flatMap((r) => (obj(r) ? [obj(r) as JsonObject] : [])) : [];
}

/** Rows by id; rows with the same id add up to one source or sink. */
function grouped(rows: JsonObject[] | undefined): Map<string, JsonObject[]> {
  const out = new Map<string, JsonObject[]>();
  for (const row of rows ?? []) {
    const id = idOf(row);
    if (!id) continue;
    const list = out.get(id);
    if (list) list.push(row);
    else out.set(id, [row]);
  }
  return out;
}

/**
 * `mosim-ids.d.ts` for a game's economy files: one union of ids per kind, so a misspelt id in
 * `economy.reward("levle.complete")` is a type error. Kinds with no ids stay plain strings.
 */
export function idsDeclaration(
  files: Record<string, Json>,
  curves: Record<string, string>,
  retention: Record<string, Json> = {},
): string {
  const ids = (file: string) => [
    ...new Set(listOf(file, files[file] ?? null).flatMap((r) => idOf(r) ?? [])),
  ];
  const marks = (list: "steps" | "levels") => [...retentionIds(retention[list], list)];
  const kinds: [EconomyKind | RetentionKind, string[]][] = [
    ["currency", ids("currencies")],
    ["source", ids("sources")],
    ["sink", ids("sinks")],
    ["curve", Object.keys(curves)],
    ["unlock", ids("unlocks")],
    ["tune", ids("tuning")],
    ["step", marks("steps")],
    ["level", marks("levels")],
  ];
  const lines = kinds
    .filter(([, list]) => list.length > 0)
    .map(
      ([kind, list]) =>
        `  ${kind}: ${list
          .sort()
          .map((id) => JSON.stringify(id))
          .join(" | ")};`,
    );
  return [
    "// Generated by @mosim/runtime/vite from .mosim/content/economy and retention (docs 17, 22). Do not edit.",
    '// Add ".mosim/types" to tsconfig "include" so economy and retention ids are checked.',
    "interface MosimIds {",
    ...lines,
    "}",
    "",
  ].join("\n");
}
