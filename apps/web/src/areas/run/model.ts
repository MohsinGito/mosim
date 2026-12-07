// Pure helpers for the Run area (doc 09): value formats, JSON pointers, JSON Schema walking.

import type { Column } from "@/generated/Column";
import type { ValueFormat } from "@/generated/ValueFormat";

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonSchema = { [key: string]: unknown };

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** Formats a value the way a widget column asks for. */
export function formatValue(value: unknown, format?: ValueFormat, currency = "USD"): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "number") {
    switch (format) {
      case "int":
        return Math.round(value).toLocaleString("en-US");
      case "money":
        return value.toLocaleString("en-US", { style: "currency", currency });
      case "percent":
        return `${(value * 100).toLocaleString("en-US", { maximumFractionDigits: 1 })}%`;
      case "duration":
        return formatDuration(value);
      default:
        return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
    }
  }
  if (format === "date" && typeof value === "string") {
    const d = new Date(value.length === 10 ? `${value}T00:00:00Z` : value);
    if (!Number.isNaN(d.getTime())) {
      return d.toLocaleDateString("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: value.length === 10 ? "UTC" : undefined,
      });
    }
  }
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

/** Seconds as `1h 5m`, `3m 20s`, `45s`. */
export function formatDuration(seconds: number): string {
  const s = Math.round(seconds);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return s % 60 ? `${m}m ${s % 60}s` : `${m}m`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}

/** Compact axis ticks: 950, 1,000 → 1K when the axis reaches 10,000. */
export function formatTick(value: number, max: number): string {
  if (max >= 10_000) {
    const units: [number, string][] = [
      [1e9, "B"],
      [1e6, "M"],
      [1e3, "K"],
    ];
    for (const [n, suffix] of units) {
      if (Math.abs(value) >= n) return `${+(value / n).toFixed(1)}${suffix}`;
    }
  }
  return value.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

/** Round ticks from 0 (or the min) to at least `max`. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const lo = Math.min(0, min);
  const span = max - lo || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const start = Math.floor(lo / step) * step;
  const out: number[] = [];
  for (let v = start; v < max + step * 0.999; v += step) out.push(+v.toFixed(10));
  return out;
}

/** RFC 6901 pointer lookup; `""` or undefined is the whole value. */
export function getPointer(value: unknown, pointer: string | undefined): unknown {
  if (!pointer) return value;
  let cur: unknown = value;
  for (const raw of pointer.split("/").slice(1)) {
    const key = raw.replace(/~1/g, "/").replace(/~0/g, "~");
    if (Array.isArray(cur)) cur = cur[Number(key)];
    else if (isObject(cur)) cur = cur[key];
    else return undefined;
  }
  return cur;
}

export const escapePointer = (key: string) => key.replace(/~/g, "~0").replace(/\//g, "~1");

/** Splits `path#/pointer`. */
export function splitRef(ref: string): { path: string; pointer: string } {
  const i = ref.indexOf("#");
  return i < 0 ? { path: ref, pointer: "" } : { path: ref.slice(0, i), pointer: ref.slice(i + 1) };
}

/** Follows local `$ref`s (`#/$defs/product`) against the root schema. */
export function resolveSchema(schema: unknown, root: unknown, depth = 0): JsonSchema {
  if (!isObject(schema)) return {};
  const ref = schema.$ref;
  if (typeof ref === "string" && ref.startsWith("#") && depth < 20) {
    const target = getPointer(root, ref.slice(1));
    const { $ref: _ignored, ...rest } = schema;
    return { ...resolveSchema(target, root, depth + 1), ...rest };
  }
  return schema;
}

/** For `anyOf`/`oneOf`: the branch matching the value's type, else the first. */
export function pickBranch(schema: JsonSchema, value: unknown, root: unknown): JsonSchema {
  const branches = (schema.anyOf ?? schema.oneOf) as unknown;
  if (!Array.isArray(branches) || branches.length === 0) return schema;
  const { anyOf: _a, oneOf: _o, ...rest } = schema;
  const resolved = branches.map((b) => resolveSchema(b, root));
  const valueType = Array.isArray(value)
    ? "array"
    : value === null || value === undefined
      ? undefined
      : typeof value;
  const match =
    resolved.find((b) => {
      const t = schemaType(b);
      return t === valueType || (valueType === "number" && t === "integer");
    }) ?? resolved[0];
  return { ...rest, ...match };
}

/** The JSON type a schema describes (first of a list, `null` skipped). */
export function schemaType(schema: JsonSchema, value?: unknown): string {
  const t = schema.type;
  if (typeof t === "string") return t;
  if (Array.isArray(t)) return (t.find((x) => x !== "null") as string | undefined) ?? "string";
  if (Array.isArray(schema.enum)) return typeof schema.enum[0] === "number" ? "number" : "string";
  if (isObject(schema.properties)) return "object";
  if (schema.items) return "array";
  if (value !== undefined) {
    if (Array.isArray(value)) return "array";
    if (value === null) return "string";
    return typeof value === "object" ? "object" : typeof value;
  }
  return "string";
}

/** A new value for a schema: its default, else an empty value of its type. */
export function defaultFor(schema: JsonSchema, root: unknown): Json {
  const s = resolveSchema(schema, root);
  if (s.default !== undefined) return s.default as Json;
  switch (schemaType(s)) {
    case "object": {
      const out: { [key: string]: Json } = {};
      const props = isObject(s.properties) ? s.properties : {};
      const required = Array.isArray(s.required) ? (s.required as string[]) : [];
      for (const key of required) out[key] = defaultFor((props[key] ?? {}) as JsonSchema, root);
      return out;
    }
    case "array":
      return [];
    case "number":
    case "integer":
      return typeof s.minimum === "number" ? s.minimum : 0;
    case "boolean":
      return false;
    default:
      return Array.isArray(s.enum) ? (s.enum[0] as Json) : "";
  }
}

/** Fields a value misses that the schema requires, as `path: message`. */
export function requiredProblems(
  schema: JsonSchema,
  value: unknown,
  root: unknown,
  at = "",
): string[] {
  const s = resolveSchema(schema, root);
  const out: string[] = [];
  if (isObject(value)) {
    const props = isObject(s.properties) ? s.properties : {};
    for (const key of Array.isArray(s.required) ? (s.required as string[]) : []) {
      const v = value[key];
      if (v === undefined || v === "" || v === null) out.push(`${at}/${key}: required`);
    }
    for (const [key, sub] of Object.entries(props)) {
      if (value[key] !== undefined)
        out.push(...requiredProblems(sub as JsonSchema, value[key], root, `${at}/${key}`));
    }
  } else if (Array.isArray(value) && s.items) {
    value.forEach((v, i) => {
      out.push(...requiredProblems(s.items as JsonSchema, v, root, `${at}/${i}`));
    });
  }
  return out;
}

/** RFC 6902 ops turning `before` into `after` at `pointer`, one per changed top-level key. */
export function patchOps(before: unknown, after: unknown, pointer = ""): object[] {
  if (isObject(before) && isObject(after)) {
    const ops: object[] = [];
    for (const key of Object.keys(before)) {
      if (!(key in after)) ops.push({ op: "remove", path: `${pointer}/${escapePointer(key)}` });
    }
    for (const [key, v] of Object.entries(after)) {
      if (JSON.stringify(before[key]) === JSON.stringify(v)) continue;
      ops.push({
        op: key in before ? "replace" : "add",
        path: `${pointer}/${escapePointer(key)}`,
        value: v,
      });
    }
    return ops;
  }
  if (JSON.stringify(before) === JSON.stringify(after)) return [];
  return [{ op: "replace", path: pointer, value: after }];
}

export function columnKey(c: Column): string {
  return typeof c === "string" ? c : c.key;
}

export function columnLabel(c: Column): string {
  if (typeof c !== "string" && c.label) return c.label;
  const key = columnKey(c);
  const spaced = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]/g, " ");
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A stat's value from what its function returned. */
export function statOf(value: unknown): { value: unknown; delta?: number; spark?: number[] } {
  if (isObject(value)) {
    const spark = Array.isArray(value.spark)
      ? value.spark.filter((n): n is number => typeof n === "number")
      : undefined;
    return {
      value: value.value,
      ...(typeof value.delta === "number" ? { delta: value.delta } : {}),
      ...(spark ? { spark } : {}),
    };
  }
  return { value };
}

/** Rows (objects) out of a value; anything else is no rows. */
export function rowsOf(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.filter(isObject) : [];
}

/** A preview's summary and details. */
export function previewOf(value: unknown): { summary: string; details: unknown } {
  if (typeof value === "string") return { summary: value, details: undefined };
  if (isObject(value)) {
    const { summary, ...rest } = value;
    return {
      summary: typeof summary === "string" ? summary : "Ready to apply.",
      details: Object.keys(rest).length ? rest : undefined,
    };
  }
  return { summary: "Ready to apply.", details: value ?? undefined };
}

/** `.mosim/content/ops/events.json` → `.mosim/content/ops/events.schema.json`. */
export const schemaBeside = (path: string) => path.replace(/\.json$/, ".schema.json");

export { isObject };
