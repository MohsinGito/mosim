/**
 * Curve shapes for the Progression tab (doc 17): a curve starts from a preset with a start and an
 * end value; the CSV is what the game reads, the preset isn't stored.
 */
import { parseCsv } from "@mosim/runtime";

export type Shape = "gentle" | "steady" | "steep" | "s-curve";

export const SHAPES: { value: Shape; label: string; hint: string }[] = [
  { value: "gentle", label: "Gentle", hint: "Grows a little faster later on" },
  { value: "steady", label: "Steady", hint: "The same step every level" },
  { value: "steep", label: "Steep", hint: "Each level costs a fixed % more (exponential)" },
  { value: "s-curve", label: "S-curve", hint: "Slow start, fast middle, flat top" },
];

/** Rounds to a number a designer would write: 2–3 significant digits, ending in 0 or 5. */
export function niceRound(v: number): number {
  if (!Number.isFinite(v)) return 0;
  const a = Math.abs(v);
  if (a < 10) return Math.round(v * 10) / 10;
  if (a < 100) return Math.round(v);
  const step = 10 ** (Math.floor(Math.log10(a)) - 1) / 2;
  return Math.round(v / step) * step;
}

/** `count` values from `start` to `end` in a shape. */
export function shapeValues(shape: Shape, count: number, start: number, end: number): number[] {
  const n = Math.max(2, Math.round(count));
  return Array.from({ length: n }, (_, i) => {
    const t = i / (n - 1);
    let v: number;
    switch (shape) {
      case "steady":
        v = start + (end - start) * t;
        break;
      case "gentle":
        v = start + (end - start) * t ** 1.6;
        break;
      case "steep":
        v = start > 0 && end > 0 ? start * (end / start) ** t : start + (end - start) * t ** 3;
        break;
      case "s-curve":
        v = start + (end - start) * (t * t * (3 - 2 * t));
        break;
    }
    return i === 0 || i === n - 1 ? v : niceRound(v);
  });
}

export interface CurveTable {
  /** The x column's name (`level`). */
  x: string;
  columns: string[];
  xs: number[];
  /** `values[c][i]`: column `c`, row `i`. */
  values: number[][];
}

export function readCurve(text: string): CurveTable {
  const { columns, rows } = parseCsv(text);
  const good = rows.map((r) => r.map((c) => Number(c.trim()))).filter((r) => Number.isFinite(r[0]));
  const cols = columns.slice(1);
  return {
    x: columns[0] ?? "level",
    columns: cols,
    xs: good.map((r) => r[0] ?? 0),
    values: cols.map((_, c) => good.map((r) => (Number.isFinite(r[c + 1]) ? (r[c + 1] ?? 0) : 0))),
  };
}

export function writeCurve(t: CurveTable): string {
  const head = [t.x, ...t.columns].join(",");
  const rows = t.xs.map((x, i) => [x, ...t.values.map((col) => col[i] ?? 0)].join(","));
  return `${[head, ...rows].join("\n")}\n`;
}

/** A new curve: levels 1..count in one column. */
export function newCurve(column: string, count: number, start: number, end: number): CurveTable {
  const xs = Array.from({ length: count }, (_, i) => i + 1);
  return { x: "level", columns: [column], xs, values: [shapeValues("steep", count, start, end)] };
}

/** Which preset a column is closest to (for the selected chip), or null when it's hand-made. */
export function closestShape(values: number[]): Shape | null {
  const n = values.length;
  const first = values[0];
  const last = values[n - 1];
  if (n < 3 || first === undefined || last === undefined || first === last) return null;
  let best: { shape: Shape; err: number } | null = null;
  for (const { value } of SHAPES) {
    const ref = shapeValues(value, n, first, last);
    const err =
      ref.reduce((s, v, i) => s + Math.abs(v - (values[i] ?? 0)), 0) / (n * Math.abs(last - first));
    if (!best || err < best.err) best = { shape: value, err };
  }
  return best && best.err < 0.02 ? best.shape : null;
}

/** A family of curves: ids that share a first word (`gear-level`, `gear-rank`). */
export type CurveFamily = { key: string; label: string | null; items: string[] };

/**
 * Curves grouped by their first word. Families of one go under "Other"; a short list (or one with
 * no families) stays one group with no label.
 */
export function curveFamilies(ids: string[]): CurveFamily[] {
  const head = (id: string) => id.split(/[-_.]/)[0] ?? id;
  const byHead = new Map<string, string[]>();
  for (const id of [...ids].sort()) {
    const h = head(id);
    byHead.set(h, [...(byHead.get(h) ?? []), id]);
  }
  const families = [...byHead].filter(([, list]) => list.length > 1);
  if (ids.length <= 8 || families.length === 0) return [{ key: "", label: null, items: ids }];
  const other = [...byHead].filter(([, list]) => list.length === 1).flatMap(([, list]) => list);
  return [
    ...families.map(([key, items]) => ({
      key,
      label: key.charAt(0).toUpperCase() + key.slice(1),
      items,
    })),
    ...(other.length > 0 ? [{ key: "~other", label: "Other", items: other }] : []),
  ];
}

/** `gear-level` in the Gear family reads as `level`. */
export function inFamily(id: string, family: CurveFamily): string {
  return family.label && id.length > family.key.length + 1 && family.key !== "~other"
    ? id.slice(family.key.length + 1)
    : id;
}
