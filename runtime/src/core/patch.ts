/**
 * JSON Patch (RFC 6902: add, remove, replace, move, copy, test) for live edits. Mosim streams
 * `patch { file, ops }` while the user drags in Scene view; the runtime applies them in memory.
 */
import type { Json } from "./json";

export type PatchOp =
  | { op: "add" | "replace" | "test"; path: string; value: Json }
  | { op: "remove"; path: string }
  | { op: "move" | "copy"; from: string; path: string };

function parsePointer(pointer: string): string[] {
  if (pointer === "") return [];
  if (!pointer.startsWith("/")) throw new Error(`bad JSON pointer ${JSON.stringify(pointer)}`);
  return pointer
    .slice(1)
    .split("/")
    .map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));
}

function get(doc: Json, keys: string[]): Json | undefined {
  let v: Json | undefined = doc;
  for (const k of keys) {
    if (Array.isArray(v)) v = v[Number(k)];
    else if (v && typeof v === "object") v = v[k];
    else return undefined;
  }
  return v;
}

function container(doc: Json, keys: string[]): { parent: Json; key: string } {
  const parent = get(doc, keys.slice(0, -1));
  const key = keys[keys.length - 1];
  if (parent === undefined || parent === null || typeof parent !== "object" || key === undefined) {
    throw new Error(`no parent for /${keys.join("/")}`);
  }
  return { parent, key };
}

function put(doc: Json, keys: string[], value: Json, insert: boolean): Json {
  if (keys.length === 0) return value;
  const { parent, key } = container(doc, keys);
  if (Array.isArray(parent)) {
    const i = key === "-" ? parent.length : Number(key);
    if (!Number.isInteger(i) || i < 0 || i > parent.length) throw new Error(`bad index ${key}`);
    if (insert) parent.splice(i, 0, value);
    else parent[i] = value;
  } else {
    (parent as { [k: string]: Json })[key] = value;
  }
  return doc;
}

function del(doc: Json, keys: string[]): Json | undefined {
  const { parent, key } = container(doc, keys);
  if (Array.isArray(parent)) return parent.splice(Number(key), 1)[0];
  const o = parent as { [k: string]: Json };
  const v = o[key];
  delete o[key];
  return v;
}

/** Applies `ops` to a copy of `doc` and returns it. Throws on a bad op (nothing is changed). */
export function applyPatch(doc: Json, ops: PatchOp[]): Json {
  let out = structuredClone(doc);
  for (const op of ops) {
    const keys = parsePointer(op.path);
    switch (op.op) {
      case "add":
        out = put(out, keys, structuredClone(op.value), true);
        break;
      case "replace":
        if (keys.length > 0 && get(out, keys) === undefined)
          throw new Error(`nothing at ${op.path}`);
        out = put(out, keys, structuredClone(op.value), false);
        break;
      case "remove":
        del(out, keys);
        break;
      case "move": {
        const v = del(out, parsePointer(op.from));
        if (v === undefined) throw new Error(`nothing at ${op.from}`);
        out = put(out, keys, v, true);
        break;
      }
      case "copy": {
        const v = get(out, parsePointer(op.from));
        if (v === undefined) throw new Error(`nothing at ${op.from}`);
        out = put(out, keys, structuredClone(v), true);
        break;
      }
      case "test":
        if (JSON.stringify(get(out, keys)) !== JSON.stringify(op.value)) {
          throw new Error(`test failed at ${op.path}`);
        }
        break;
    }
  }
  return out;
}

/** The value at a JSON pointer, or undefined. */
export function getPointer(doc: Json | undefined, pointer: string): Json | undefined {
  if (doc === undefined) return undefined;
  try {
    return get(doc, parsePointer(pointer));
  } catch {
    return undefined;
  }
}

/** Escapes one JSON pointer segment. */
export function pointerSegment(key: string | number): string {
  return String(key).replace(/~/g, "~0").replace(/\//g, "~1");
}
