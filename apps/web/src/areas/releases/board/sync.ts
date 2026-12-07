import type { BoardItem } from "@/generated/BoardItem";

/**
 * The board's items as the user sees them are the present of its undo history; the files follow.
 * These pure helpers say what to send to make the files match a new present, and which changes
 * on the files came from someone else (the agent), so they go into every undo state.
 */

/** One change to send to the board's files. */
export type Op =
  | { kind: "write"; item: BoardItem }
  | { kind: "move"; id: string; at?: [number, number] }
  | { kind: "delete"; id: string };

/** A value with its keys in order and unset ones dropped, for comparing. */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = canon(x);
    }
    return out;
  }
  return v;
}

/** Whether two items say the same (key order and unset fields don't count). */
export function same(a: BoardItem | undefined, b: BoardItem | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return JSON.stringify(canon(a)) === JSON.stringify(canon(b));
}

const withoutAt = (i: BoardItem): BoardItem => {
  const { at: _at, ...rest } = i;
  return rest;
};

/** What to send so the files go from `prev` to `next`: writes, moves (place only) and deletes. */
export function diffItems(prev: readonly BoardItem[], next: readonly BoardItem[]): Op[] {
  const before = new Map(prev.map((i) => [i.id, i]));
  const after = new Map(next.map((i) => [i.id, i]));
  const ops: Op[] = [];
  for (const item of next) {
    const was = before.get(item.id);
    if (was === item) continue;
    if (!was || !same(withoutAt(was), withoutAt(item))) {
      ops.push({ kind: "write", item });
      // A write keeps a place it's given; one taken away is said apart.
      if (was?.at && !item.at) ops.push({ kind: "move", id: item.id });
    } else if (!same(was, item)) {
      ops.push({ kind: "move", id: item.id, ...(item.at ? { at: item.at } : {}) });
    }
  }
  for (const item of prev) if (!after.has(item.id)) ops.push({ kind: "delete", id: item.id });
  return ops;
}

/**
 * Items without a place are laid out around the placed ones, so placing one would shift all the
 * rest. When a change places or moves an item, the others still without one keep where they're
 * shown (`shownAt`).
 */
export function pinLoose(
  before: readonly BoardItem[],
  after: BoardItem[],
  shownAt: ReadonlyMap<string, [number, number]>,
): BoardItem[] {
  const was = new Map(before.map((i) => [i.id, i]));
  const placing = after.some((i) => {
    const old = was.get(i.id)?.at;
    return i.at && (!old || old[0] !== i.at[0] || old[1] !== i.at[1]);
  });
  if (!placing) return after;
  return after.map((i) => {
    const at = shownAt.get(i.id);
    return !i.at && at && i.type !== "arrow" ? { ...i, at } : i;
  });
}

/**
 * One outside change to an item, for every undo state: `add` puts a new item in every state,
 * `set` puts the files' version in the states that have the item, `fields` takes only the fields
 * someone else changed (so the user's own steps on the other fields stay undoable), `gone` takes
 * it off.
 */
export type Fix =
  | { kind: "add"; item: BoardItem }
  | { kind: "set"; item: BoardItem }
  | { kind: "fields"; item: BoardItem; keys: string[] }
  | { kind: "gone" };
export type Patch = Map<string, Fix>;

const keysOf = (a: BoardItem, b: BoardItem) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (k) =>
      JSON.stringify(canon((a as Record<string, unknown>)[k])) !==
      JSON.stringify(canon((b as Record<string, unknown>)[k])),
  );

/**
 * What changed on the files that isn't the user's own doing. `last` is the files as they were
 * read before; items with the user's changes still on their way (`busy`) wait. A read that shows
 * nothing new about an item is a late one (the user's change is saved but not in it yet), so it
 * never takes the user's change back, unless sending that change `failed`.
 */
export function outsideChanges(
  files: readonly BoardItem[],
  present: readonly BoardItem[],
  last: ReadonlyMap<string, BoardItem>,
  busy: (id: string) => boolean,
  failed: (id: string) => boolean = () => false,
): Patch {
  const patch: Patch = new Map();
  const mine = new Map(present.map((i) => [i.id, i]));
  const theirs = new Map(files.map((i) => [i.id, i]));
  for (const item of files) {
    if (busy(item.id)) continue;
    const own = mine.get(item.id);
    if (same(own, item)) continue;
    const before = last.get(item.id);
    if (!own) {
      patch.set(item.id, { kind: "add", item });
      continue;
    }
    if (!before) {
      patch.set(item.id, { kind: "set", item });
      continue;
    }
    // The fields that differ from the user's and that someone else changed since the last read;
    // none: a late read keeps the user's, a failed send gives the files' fields back.
    const differ = keysOf(own, item);
    const theirsNow = new Set(keysOf(before, item));
    const keys = failed(item.id) ? differ : differ.filter((k) => theirsNow.has(k));
    if (keys.length > 0) patch.set(item.id, { kind: "fields", item, keys });
  }
  for (const item of present) {
    if (busy(item.id) || theirs.has(item.id)) continue;
    // Not read yet (the user just added it, and this read is late): it stays.
    if (!last.has(item.id) && !failed(item.id)) continue;
    patch.set(item.id, { kind: "gone" });
  }
  return patch;
}

/** A patch applied to one undo state. */
export function applyPatch(items: readonly BoardItem[], patch: Patch): BoardItem[] {
  if (patch.size === 0) return items as BoardItem[];
  const seen = new Set<string>();
  const out: BoardItem[] = [];
  for (const item of items) {
    seen.add(item.id);
    const fix = patch.get(item.id);
    if (!fix) out.push(item);
    else if (fix.kind === "set" || fix.kind === "add") out.push(fix.item);
    else if (fix.kind === "fields") {
      const next: Record<string, unknown> = { ...item };
      for (const k of fix.keys) {
        const v = (fix.item as Record<string, unknown>)[k];
        if (v === undefined) delete next[k];
        else next[k] = v;
      }
      out.push(next as BoardItem);
    }
  }
  // New items join every state; an item someone else changed stays out of states it wasn't in
  // (undoing the user's adding it still takes it off).
  for (const [id, fix] of patch) if (fix.kind === "add" && !seen.has(id)) out.push(fix.item);
  return out;
}

/** An item and everything pinned to it (arrows to or from it, questions about it). */
export function withPinned(items: readonly BoardItem[], ids: readonly string[]): Set<string> {
  const out = new Set(ids);
  for (const i of items)
    if ((i.from && out.has(i.from)) || (i.to && out.has(i.to)) || (i.about && out.has(i.about)))
      out.add(i.id);
  return out;
}
