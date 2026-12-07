import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

/**
 * Undo and redo, the same everywhere: a list of past states, the present and the undone ones.
 * States are plain values that are never changed in place, so a step is just the value before it.
 *
 * - `record` adds a step. A `merge` key folds quick repeats of the same change (a slider dragged,
 *   a key held) into one step.
 * - `preview` shows a change without a step (a drag in progress); the drag's start is kept, and the
 *   next `record`, `settle` or `undo` turns the whole drag into one step.
 * - `adopt` takes a new present from outside (the file changed) without a step.
 */
export interface History<T> {
  past: T[];
  present: T;
  future: T[];
  /** While a drag is shown: the state it started from. */
  start?: { value: T };
  /** The last step's merge key and time, so a run of the same change is one step. */
  last?: { key: string; at: number };
}

/** How many steps are kept. */
export const LIMIT = 100;
/** A change with the same merge key within this many ms joins the step before it. */
const MERGE_MS = 800;

export function initial<T>(present: T): History<T> {
  return { past: [], present, future: [] };
}

/** A new state as one step (or joined to the last one with the same `merge` key). */
export function record<T>(
  h: History<T>,
  next: T,
  options: { merge?: string; now?: number } = {},
): History<T> {
  const from = h.start ? h.start.value : h.present;
  if (next === from) return { past: h.past, present: next, future: h.future };
  const now = options.now ?? Date.now();
  const merge =
    options.merge !== undefined &&
    !h.start &&
    h.past.length > 0 &&
    h.last?.key === options.merge &&
    now - h.last.at < MERGE_MS;
  return {
    past: merge ? h.past : [...h.past, from].slice(-LIMIT),
    present: next,
    future: [],
    ...(options.merge !== undefined ? { last: { key: options.merge, at: now } } : {}),
  };
}

/** Shows a state without a step; the drag's start is kept for the step that ends it. */
export function preview<T>(h: History<T>, next: T): History<T> {
  return { past: h.past, present: next, future: h.future, start: h.start ?? { value: h.present } };
}

/** Ends a drag: the present becomes one step from where the drag started. */
export function settle<T>(h: History<T>): History<T> {
  return h.start ? record(h, h.present) : h;
}

export function undo<T>(h: History<T>): History<T> {
  const s = settle(h);
  const prev = s.past[s.past.length - 1];
  if (!s.past.length) return s;
  return { past: s.past.slice(0, -1), present: prev as T, future: [s.present, ...s.future] };
}

export function redo<T>(h: History<T>): History<T> {
  const s = settle(h);
  if (!s.future.length) return s;
  const [next, ...rest] = s.future;
  return { past: [...s.past, s.present], present: next as T, future: rest };
}

/** A present from outside (the file was written by someone else): no step, the steps stay. */
export function adopt<T>(h: History<T>, present: T): History<T> {
  return h.present === present ? h : { past: h.past, present, future: h.future };
}

/**
 * A change from outside applied to every state, past and future included: undo then takes back
 * only this user's own steps and never undoes what someone else (an agent) changed.
 */
export function rebase<T>(h: History<T>, fix: (state: T) => T): History<T> {
  return {
    ...h,
    past: h.past.map(fix),
    present: fix(h.present),
    future: h.future.map(fix),
    ...(h.start ? { start: { value: fix(h.start.value) } } : {}),
  };
}

export const canUndo = <T>(h: History<T>) => h.past.length > 0 || Boolean(h.start);
export const canRedo = <T>(h: History<T>) => h.future.length > 0;

type Next<T> = T | ((present: T) => T);
const resolve = <T>(next: Next<T>, present: T): T =>
  typeof next === "function" ? (next as (p: T) => T)(present) : next;

export interface HistoryKit<T> {
  present: T;
  /** A change as one undo step; `merge` joins quick repeats of the same change. */
  record: (next: Next<T>, options?: { merge?: string }) => void;
  /** A change shown while dragging; the next `record` or `settle` makes the drag one step. */
  preview: (next: Next<T>) => void;
  settle: () => void;
  undo: () => void;
  redo: () => void;
  /** A present from outside, with no step. */
  adopt: (present: T) => void;
  /** Forget every step (another document opened). */
  reset: (present: T) => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Whether a drag is being shown (not a step yet). */
  dragging: boolean;
}

/** Undo history in React state. Every update is a pure function, so nothing doubles or drops. */
export function useHistory<T>(start: T | (() => T)): HistoryKit<T> {
  const [h, setH] = useState<History<T>>(() =>
    initial(typeof start === "function" ? (start as () => T)() : start),
  );
  const actions = useMemo(
    () => ({
      record: (next: Next<T>, options?: { merge?: string }) =>
        setH((x) => record(x, resolve(next, x.present), options)),
      preview: (next: Next<T>) => setH((x) => preview(x, resolve(next, x.present))),
      settle: () => setH(settle),
      undo: () => setH(undo),
      redo: () => setH(redo),
      adopt: (present: T) => setH((x) => adopt(x, present)),
      reset: (present: T) => setH(initial(present)),
    }),
    [],
  );
  return {
    present: h.present,
    ...actions,
    canUndo: canUndo(h),
    canRedo: canRedo(h),
    dragging: Boolean(h.start),
  };
}

// ── keys ──────────────────────────────────────────────────────────────────

interface UndoTarget {
  undo: () => void;
  redo: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
}

/** Everything that listens for undo keys; the last one switched on gets them. */
const targets: { current: UndoTarget }[] = [];
/** Bumped when the target on top (or what it can do) changes, for `useUndoTop`. */
let version = 0;
const listeners = new Set<() => void>();
function changed() {
  version++;
  for (const l of listeners) l();
}
function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Whether a key event belongs to a text field (it keeps its own undo) or a dialog. */
function typing(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return Boolean(el?.closest?.("input, textarea, select, [contenteditable=true], [role=dialog]"));
}

/** Mod+Z undoes; Mod+Shift+Z and Mod+Y redo. */
export function undoKey(
  e: Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey" | "altKey">,
) {
  if (!(e.metaKey || e.ctrlKey) || e.altKey) return null;
  const k = e.key.toLowerCase();
  if (k === "z") return e.shiftKey ? "redo" : "undo";
  if (k === "y" && !e.shiftKey) return "redo";
  return null;
}

function onKey(e: KeyboardEvent) {
  const top = targets[targets.length - 1];
  const which = undoKey(e);
  if (!top || !which || typing(e.target)) return;
  e.preventDefault();
  top.current[which]();
}

/**
 * Sends Mod+Z / Mod+Shift+Z / Mod+Y to `target` while `on`. When several are on (a brush inside
 * the scene), the one switched on last wins, so one key press is only ever one undo.
 */
export function useUndoKeys(target: UndoTarget, on = true) {
  const ref = useRef(target);
  ref.current = target;
  useEffect(() => {
    if (!on) return;
    const entry = ref;
    if (!targets.length) window.addEventListener("keydown", onKey);
    targets.push(entry);
    changed();
    return () => {
      const i = targets.lastIndexOf(entry);
      if (i >= 0) targets.splice(i, 1);
      if (!targets.length) window.removeEventListener("keydown", onKey);
      changed();
    };
  }, [on]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: tells toolbars what the target can do
  useEffect(() => {
    if (on) changed();
  }, [on, target.canUndo, target.canRedo]);
}

/**
 * Undo and redo for whatever has the keys now (the editor on screen), for toolbar buttons that
 * sit outside it.
 */
export function useUndoTop() {
  useSyncExternalStore(subscribe, () => version);
  const top = targets[targets.length - 1]?.current;
  return {
    canUndo: Boolean(top?.canUndo),
    canRedo: Boolean(top?.canRedo),
    undo: () => targets[targets.length - 1]?.current.undo(),
    redo: () => targets[targets.length - 1]?.current.redo(),
  };
}
