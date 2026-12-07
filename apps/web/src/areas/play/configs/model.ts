/**
 * Play's Configs model (doc 18): grouping knobs into key knobs, folders and "More", search by
 * words over knobs and the other tabs' values (0 tokens), the knob-first dock match, and the job a
 * request needs. Mirrors `crates/engine/src/configs.rs` where both sides must agree.
 */
import type { Json, PatchOp } from "@mosim/runtime";
import type { ConfigFile } from "@/generated/ConfigFile";
import type { ElsewhereGroup } from "@/generated/ElsewhereGroup";
import type { ElsewhereItem } from "@/generated/ElsewhereItem";
import type { Knob } from "@/generated/Knob";

/** A table's cell (`waves.2.count`): edited in its table, not listed on its own. */
export function isCell(knob: Pick<Knob, "path">): boolean {
  return knob.path.split(".").some((s) => /^\d+$/.test(s));
}

/** `player.jump.height`: how the CLI, the brief and refs name a knob. */
export function fullPath(knob: Pick<Knob, "config" | "path">): string {
  return `${knob.config}.${knob.path}`;
}

/** A file's knobs as the tab lists them: the main ones, and the `advanced` ones under More. */
export function folder(file: ConfigFile): { main: Knob[]; more: Knob[] } {
  const listed = file.knobs.filter((k) => !isCell(k));
  return { main: listed.filter((k) => !k.advanced), more: listed.filter((k) => k.advanced) };
}

/** `floatier` → `float`: enough stemming for knob words (as in Rust). */
export function stem(word: string): string {
  const w = word.toLowerCase();
  for (const suffix of ["iest", "ier", "ness", "ing", "est", "ed", "er", "ly", "y", "s"]) {
    if (w.endsWith(suffix) && w.length - suffix.length >= 3) return w.slice(0, -suffix.length);
  }
  return w;
}

export function words(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .map(stem);
}

const STOP = new Set([
  "the",
  "a",
  "an",
  "it",
  "make",
  "more",
  "less",
  "feel",
  "feels",
  "too",
  "bit",
  "littl",
  "much",
  "very",
  "is",
  "of",
  "to",
  "and",
  "when",
  "on",
  "in",
  "game",
  "player",
  "should",
]);

interface Wordy {
  name: string;
  low?: string;
  high?: string;
  tags: string[];
  path?: string;
  says?: string;
  key?: boolean;
}

/** How well a query matches: name, low/high and tags count 4, path 2, says and group 1. */
export function score(item: Wordy, group: string, query: string): number {
  const q = words(query).filter((w) => w.length > 1 && !STOP.has(w));
  if (q.length === 0) return 0;
  const fields: [number, string[]][] = [
    [4, words(item.name)],
    [4, [item.low ?? "", item.high ?? "", ...item.tags].flatMap(words)],
    [2, words(item.path ?? "")],
    [1, words(item.says ?? "")],
    [1, words(group)],
  ];
  let total = 0;
  for (const w of q) {
    let best = 0;
    for (const [weight, ws] of fields) {
      if (ws.some((x) => x === w || (w.length >= 4 && x.startsWith(w))))
        best = Math.max(best, weight);
    }
    total += best;
  }
  return total > 0 && item.key ? total + 1 : total;
}

export type Hit =
  | { kind: "knob"; file: ConfigFile; knob: Knob; score: number }
  | { kind: "elsewhere"; group: ElsewhereGroup; item: ElsewhereItem; score: number };

/** Search by words over every knob and the other tabs' values, best first. */
export function search(
  files: readonly ConfigFile[],
  elsewhere: readonly ElsewhereGroup[],
  query: string,
): Hit[] {
  const hits: Hit[] = [];
  for (const file of files)
    for (const knob of file.knobs) {
      if (isCell(knob)) continue;
      const s = score(
        {
          ...knob,
          ...(knob.low !== undefined ? { low: knob.low } : {}),
          ...(knob.high !== undefined ? { high: knob.high } : {}),
          ...(knob.says !== undefined ? { says: knob.says } : {}),
        },
        file.name,
        query,
      );
      if (s > 0) hits.push({ kind: "knob", file, knob, score: s });
    }
  for (const group of elsewhere)
    for (const item of group.items) {
      const s = score(
        { name: item.name, tags: item.tags, ...(item.says ? { says: item.says } : {}) },
        group.name,
        query,
      );
      if (s > 0) hits.push({ kind: "elsewhere", group, item, score: s });
    }
  return hits.sort((a, b) => b.score - a.score);
}

/** The config job a dock request needs: words, extraction, a new knob, or tuning values. */
export function pickConfigJob(text: string): "tune" | "knob" | "extract" | "describe" {
  const t = text.toLowerCase();
  if (/\b(find|extract|pull out|move)\b.*\b(numbers?|literals?|values|tunables?)\b/.test(t))
    return "extract";
  if (/\b(write|fill|add)\b.*\bwords\b|\bdescribe\b/.test(t)) return "describe";
  if (
    /\b(make (it|this|that) a knob|new knob|add (a )?knob|expose|let me (tune|tweak|change))\b/.test(
      t,
    )
  )
    return "knob";
  return "tune";
}

/** A value for display: numbers trimmed to the step, `[x, y]`, `n rows`. */
export function formatValue(value: unknown, knob?: Pick<Knob, "step" | "unit" | "view">): string {
  if (typeof value === "number") {
    const decimals = decimalsOf(knob?.step);
    const n = Number(value.toFixed(Math.min(decimals, 6)));
    return `${n}${knob?.unit ? ` ${knob.unit}` : ""}`;
  }
  if (typeof value === "boolean") return value ? "on" : "off";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    if (knob?.view === "table") return `${value.length} rows`;
    return `[${value.map((v) => (typeof v === "number" ? Number(v.toFixed(3)) : String(v))).join(", ")}]`;
  }
  return value === null || value === undefined ? "–" : JSON.stringify(value);
}

/** A slider knob's range: its written `min`/`max`, else 0 to twice the value (at least 1). */
export function sliderRange(knob: Pick<Knob, "min" | "max">, value: unknown): [number, number] {
  const v = typeof value === "number" ? value : 0;
  return [knob.min ?? 0, knob.max ?? Math.max(1, v * 2)];
}

/** Where a number sits in its slider's range, 0 to 1 (clamped); null for other knobs. */
export function sliderFraction(
  knob: Pick<Knob, "min" | "max" | "view">,
  value: unknown,
  range: unknown = value,
): number | null {
  if (knob.view !== "slider" || typeof value !== "number") return null;
  const [min, max] = sliderRange(knob, range);
  if (max <= min) return 0;
  return Math.min(1, Math.max(0, (value - min) / (max - min)));
}

/** Decimal places a step needs (`0.05` → 2, `1` → 0). */
export function decimalsOf(step: number | undefined): number {
  if (step === undefined || step >= 1) return 0;
  return Math.min(6, Math.max(0, Math.ceil(-Math.log10(step) - 1e-9)));
}

/** ▲ or ▼ for a watch against its value before the last change, or "". */
export function delta(before: unknown, now: unknown): "▲" | "▼" | "" {
  if (typeof before !== "number" || typeof now !== "number" || before === now) return "";
  return now > before ? "▲" : "▼";
}

/** Whether a knob's control is a slider that can be held to compare. */
export function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The knobs a "Knobs for this" answer covers: whole files, or the paths read and under them. */
export function knobsForReads(files: readonly ConfigFile[], reads: readonly string[]): Knob[] {
  const out: Knob[] = [];
  for (const file of files)
    for (const knob of file.knobs) {
      if (isCell(knob)) continue;
      const full = fullPath(knob);
      if (
        reads.some((r) => r === knob.config || full === r || full.startsWith(`${r}.`)) &&
        !out.includes(knob)
      )
        out.push(knob);
    }
  return out;
}

/** Every listed knob's value now, by full path: what a Tune turn is compared against later. */
export function valuesNow(files: readonly ConfigFile[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const f of files) for (const k of f.knobs) if (!isCell(k)) out[fullPath(k)] = k.value;
  return out;
}

/** One knob an agent changed, in words. */
export interface KnobChange {
  path: string;
  name: string;
  from: string;
  to: string;
  /** The end it moved toward, in the knob's words (`floaty`), when it has them. */
  toward?: string;
}

/** A knob changed and not saved yet: what it was and what it is now. */
export interface Change {
  knob: Pick<Knob, "pointer" | "name" | "step" | "unit" | "view">;
  /** The config file, relative to the content folder. */
  file: string;
  was: unknown;
  now: unknown;
}

/**
 * The patches that put the old values in one copy of the game and the new ones in the other
 * (side by side), one list of ops per file.
 */
export function comparePatches(changes: readonly Change[]): {
  old: Record<string, PatchOp[]>;
  new: Record<string, PatchOp[]>;
} {
  const out = { old: {} as Record<string, PatchOp[]>, new: {} as Record<string, PatchOp[]> };
  for (const c of changes) {
    const path = c.knob.pointer;
    out.old[c.file] = [...(out.old[c.file] ?? []), { op: "replace", path, value: c.was as Json }];
    out.new[c.file] = [...(out.new[c.file] ?? []), { op: "replace", path, value: c.now as Json }];
  }
  return out;
}

/**
 * Names for a vector's boxes: `Min`/`Max` for a two-number range (its words say "range", or it
 * is named like one), else `X`, `Y`, `Z`, `W`.
 */
export function axisLabels(knob: Pick<Knob, "name" | "path" | "says">, count: number): string[] {
  const words = `${knob.name} ${knob.path} ${knob.says ?? ""}`.toLowerCase();
  if (count === 2 && /\b(range|min|max|between)\b/.test(words)) return ["Min", "Max"];
  return Array.from({ length: count }, (_, i) => ["X", "Y", "Z", "W"][i] ?? String(i + 1));
}
