import { create } from "zustand";

/** Why something is news: it wasn't there before, or it changed since the user saw it. */
export type Change = "new" | "updated";

/** One thing a source lists. Its `stamp` changes when the thing itself does. */
export interface Stamped {
  id: string;
  stamp?: string | undefined;
}

/** What the user hasn't looked at yet, per game (see `index.tsx`). Kept in local storage. */
interface Saved {
  /** Every id seen so far with its stamp ("" without one), per kind: other ids count as new. */
  known: Record<string, Record<string, string>>;
  /** What hasn't been looked at yet, per kind, and why. */
  fresh: Record<string, Record<string, Change>>;
  /** How many things each agent session had made when its Made panel was last opened. */
  looked: Record<string, number>;
}

interface News extends Saved {
  project: string | null;
  open: (project: string) => void;
  /** Takes a kind's list as it is now. `updates` off: changes to known things aren't news. */
  sync: (kind: string, things: readonly Stamped[], updates?: boolean) => void;
  seen: (kind: string, id: string) => void;
  /** Everything counts as looked at. */
  clear: () => void;
  /** A session's Made panel was opened on `count` things. */
  look: (session: string, count: number) => void;
}

const keyOf = (project: string) => `mosim.news.${project}`;

/** What was saved before stamps: lists of ids. */
function byId<T>(saved: unknown, fill: T): Record<string, Record<string, T>> {
  const out: Record<string, Record<string, T>> = {};
  for (const [kind, v] of Object.entries((saved ?? {}) as Record<string, unknown>))
    out[kind] = Array.isArray(v)
      ? Object.fromEntries(v.map((id) => [id, fill]))
      : (v as Record<string, T>);
  return out;
}

function load(project: string): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(project)) ?? "{}") as Partial<Saved>;
    return {
      known: byId(saved.known, ""),
      fresh: byId<Change>(saved.fresh, "new"),
      looked: saved.looked ?? {},
    };
  } catch {
    return { known: {}, fresh: {}, looked: {} };
  }
}

export const useNewsStore = create<News>()((set, get) => {
  const save = (patch: Partial<Saved>) => {
    set(patch);
    const { project, known, fresh, looked } = get();
    if (!project) return;
    try {
      localStorage.setItem(keyOf(project), JSON.stringify({ known, fresh, looked }));
    } catch {
      // storage unavailable: news lasts for this visit
    }
  };
  return {
    project: null,
    known: {},
    fresh: {},
    looked: {},
    open: (project) => {
      if (get().project !== project) set({ project, ...load(project) });
    },
    sync: (kind, things, updates = true) => {
      const { known, fresh } = get();
      const before = known[kind];
      const now = Object.fromEntries(things.map((t) => [t.id, t.stamp ?? ""]));
      // The first list of a kind is what was already there.
      if (!before) return save({ known: { ...known, [kind]: now } });
      const was = fresh[kind] ?? {};
      const nextKnown = { ...before };
      const nextFresh: Record<string, Change> = {};
      let changed = false;
      for (const [id, stamp] of Object.entries(now)) {
        const old = before[id];
        if (was[id]) nextFresh[id] = was[id];
        if (old === stamp) continue;
        changed = true;
        nextKnown[id] = stamp;
        if (old === undefined) nextFresh[id] = "new";
        // A thing known from before stamps just gets its first one.
        else if (old !== "" && updates && !was[id]) nextFresh[id] = "updated";
      }
      // What was removed is no news any more.
      if (Object.keys(nextFresh).length !== Object.keys(was).length) changed = true;
      if (!changed) return;
      save({ known: { ...known, [kind]: nextKnown }, fresh: { ...fresh, [kind]: nextFresh } });
    },
    seen: (kind, id) => {
      const { fresh } = get();
      if (!fresh[kind]?.[id]) return;
      const { [id]: _, ...rest } = fresh[kind];
      save({ fresh: { ...fresh, [kind]: rest } });
    },
    clear: () => {
      if (Object.values(get().fresh).some((f) => Object.keys(f).length > 0)) save({ fresh: {} });
    },
    look: (session, count) => {
      const { looked } = get();
      if (looked[session] !== count) save({ looked: { ...looked, [session]: count } });
    },
  };
});
