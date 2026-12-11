import { useCallback, useEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import * as H from "@/lib/history";

/**
 * Unsaved edits to a rigged character's files (its scene, body and moves). Nothing is written until
 * Save: each file's draft and undo steps live here, by `project/character/file`, so they survive
 * switching tabs, and one Save writes every changed file of the character.
 */
interface Draft {
  h: H.History<unknown>;
  /** What the file holds, as far as the editor knows. */
  synced: unknown;
  /** Writes a value to the file. */
  write: (value: unknown) => Promise<unknown>;
}

const useDrafts = create<{
  drafts: Record<string, Draft>;
  /** Work not in a draft yet (a picture being painted), by key: Save keeps it first. */
  pending: Record<string, () => Promise<unknown>>;
  saving: boolean;
}>(() => ({
  drafts: {},
  pending: {},
  saving: false,
}));

const dirty = (d: Draft) => d.h.present !== d.synced;

function update(key: string, fn: (d: Draft) => Draft) {
  useDrafts.setState((s) => {
    const d = s.drafts[key];
    return d ? { drafts: { ...s.drafts, [key]: fn(d) } } : s;
  });
}

export type Next<T> = T | ((present: T) => T);
const resolve = <T>(next: Next<T>, present: T): T =>
  typeof next === "function" ? (next as (p: T) => T)(present) : next;

export interface DraftKit<T> extends H.HistoryKit<T> {
  /** The draft differs from the file. */
  dirty: boolean;
  /** Writes the draft to the file. */
  save: () => Promise<void>;
}

/**
 * A file's draft with undo: like `useHistory`, kept in the shared store under `key`. The file's
 * own changes (the agent's) come in while there is nothing unsaved here.
 */
export function useDraft<T>(
  key: string,
  saved: T,
  write: (value: T) => Promise<unknown>,
): DraftKit<T> {
  const stored = useDrafts((s) => s.drafts[key]);
  const writeRef = useRef(write);
  writeRef.current = write;
  const savedRef = useRef(saved);
  savedRef.current = saved;
  // Made on the first edit; until then the file is the draft.
  const ensure = useCallback(() => {
    if (useDrafts.getState().drafts[key]) return;
    const s = savedRef.current;
    useDrafts.setState((x) => ({
      drafts: {
        ...x.drafts,
        [key]: {
          h: H.initial<unknown>(s),
          synced: s,
          write: (v) => writeRef.current(v as T),
        },
      },
    }));
  }, [key]);
  useEffect(() => {
    update(key, (d) => ({ ...d, write: (v) => writeRef.current(v as T) }));
  }, [key]);
  useEffect(() => {
    update(key, (d) =>
      dirty(d) || d.h.start || d.synced === saved
        ? d
        : { ...d, h: H.adopt(d.h, saved), synced: saved },
    );
  }, [key, saved]);

  const actions = useMemo(() => {
    const step = (fn: (h: H.History<T>) => H.History<T>) => {
      ensure();
      update(key, (d) => ({ ...d, h: fn(d.h as H.History<T>) as H.History<unknown> }));
    };
    return {
      record: (next: Next<T>, options?: { merge?: string }) =>
        step((h) => H.record(h, resolve(next, h.present), options)),
      preview: (next: Next<T>) => step((h) => H.preview(h, resolve(next, h.present))),
      settle: () => step(H.settle),
      undo: () => step(H.undo),
      redo: () => step(H.redo),
      adopt: (present: T) => step((h) => H.adopt(h, present)),
      reset: (present: T) => step(() => H.initial(present)),
      save: () => saveDraft(key),
    };
  }, [key, ensure]);

  const h = (stored?.h ?? H.initial(saved)) as H.History<T>;
  return {
    present: h.present,
    ...actions,
    canUndo: H.canUndo(h),
    canRedo: H.canRedo(h),
    dragging: Boolean(h.start),
    dirty: stored ? dirty(stored) : false,
  };
}

async function saveDraft(key: string) {
  const d = useDrafts.getState().drafts[key];
  if (!d || !dirty(d)) return;
  const value = d.h.present;
  await d.write(value);
  update(key, (x) => ({ ...x, synced: value }));
}

/**
 * Work that isn't in a draft yet, under `key` (`project/character/...`): while `keep` is set it
 * counts as unsaved, and Save runs it before writing the files.
 */
export function usePending(key: string, keep: (() => Promise<unknown>) | null) {
  const ref = useRef(keep);
  ref.current = keep;
  const on = keep !== null;
  useEffect(() => {
    if (!on) return;
    useDrafts.setState((s) => ({
      pending: { ...s.pending, [key]: async () => ref.current?.() },
    }));
    return () =>
      useDrafts.setState((s) => {
        const { [key]: _, ...rest } = s.pending;
        return { pending: rest };
      });
  }, [key, on]);
}

/** Whether any file of the character (`project/character`) has unsaved edits. */
export function useUnsaved(prefix: string) {
  return useDrafts(
    (s) =>
      Object.keys(s.pending).some((k) => k.startsWith(`${prefix}/`)) ||
      Object.entries(s.drafts).some(([k, d]) => k.startsWith(`${prefix}/`) && dirty(d)),
  );
}

export const useSaving = () => useDrafts((s) => s.saving);

/** Writes every changed file of the character; a failure is shown and the rest still save. */
export async function saveAll(prefix: string) {
  if (useDrafts.getState().saving) return;
  useDrafts.setState({ saving: true });
  try {
    for (const [k, keep] of Object.entries(useDrafts.getState().pending)) {
      if (!k.startsWith(`${prefix}/`)) continue;
      try {
        await keep();
      } catch (e) {
        toast.error((e as Error).message);
      }
    }
    const keys = Object.keys(useDrafts.getState().drafts).filter((k) => k.startsWith(`${prefix}/`));
    for (const k of keys) {
      try {
        await saveDraft(k);
      } catch (e) {
        toast.error((e as Error).message);
      }
    }
  } finally {
    useDrafts.setState({ saving: false });
  }
}

/** Forgets a file's draft (the file was deleted). */
export function dropDraft(key: string) {
  useDrafts.setState((s) => {
    const { [key]: _, ...rest } = s.drafts;
    return { drafts: rest };
  });
}
