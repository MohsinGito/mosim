/**
 * Layout states and the `@repeat(n, path)` shorthand (doc 03). Mirrors
 * `crates/project/src/states.rs`: `"@repeat(8, default.items[0])"` becomes 8 copies of that value.
 * Bad repeats stay as written; lint reports them as `states.bad-repeat`.
 */
import type { Json, JsonObject } from "./json";

const MAX_REPEAT = 500;
const MAX_DEPTH = 16;

type Parsed = { count: number; path: string } | { error: string } | null;

function parseRepeat(s: string): Parsed {
  if (!s.startsWith("@repeat(")) return null;
  const m = /^@repeat\(([^,]*),(.*)\)$/.exec(s);
  if (!m) return { error: "expected @repeat(n, path)" };
  const n = (m[1] ?? "").trim();
  const path = (m[2] ?? "").trim();
  if (!/^\d+$/.test(n)) return { error: `${JSON.stringify(n)} is not a count` };
  const count = Number(n);
  if (count > MAX_REPEAT) return { error: `at most ${MAX_REPEAT} copies` };
  if (!path) return { error: "missing path" };
  return { count, path };
}

function lookup(states: JsonObject, path: string): Json | undefined {
  const parts = path.replace(/\[/g, ".").replace(/\]/g, "").split(".").filter(Boolean);
  let v: Json | undefined = states;
  for (const key of parts) {
    if (Array.isArray(v)) v = v[Number(key)];
    else if (v && typeof v === "object") v = v[key];
    else return undefined;
  }
  return v;
}

/** Expands every `@repeat` in a states file. Keys starting with `$` are dropped. */
export function expandStates(states: JsonObject | undefined): JsonObject {
  if (!states) return {};
  const expand = (value: Json, depth: number): Json => {
    if (typeof value === "string") {
      const parsed = parseRepeat(value);
      if (!parsed || "error" in parsed || depth >= MAX_DEPTH) return value;
      const target = lookup(states, parsed.path);
      if (target === undefined) return value;
      const item = expand(target, depth + 1);
      if (item === target && typeof target === "string" && parseRepeat(target)) return value;
      return Array.from({ length: parsed.count }, () => item);
    }
    if (Array.isArray(value)) return value.map((v) => expand(v, depth));
    if (value && typeof value === "object") {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v, depth)]));
    }
    return value;
  };
  const out: JsonObject = {};
  for (const [name, value] of Object.entries(states)) {
    if (!name.startsWith("$")) out[name] = expand(value, 0);
  }
  return out;
}
