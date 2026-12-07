import { create } from "zustand";

/** What the user hasn't looked at yet, per game (see `index.tsx`). Kept in local storage. */
interface Saved {
  /** Every id seen so far, per kind: only ids not in here count as new. */
  known: Record<string, string[]>;
  /** Ids not looked at yet, per kind. */
  fresh: Record<string, string[]>;
}

interface News extends Saved {
  project: string | null;
  open: (project: string) => void;
  sync: (kind: string, ids: string[]) => void;
  seen: (kind: string, id: string) => void;
}

const keyOf = (project: string) => `mosim.news.${project}`;

function load(project: string): Saved {
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(project)) ?? "{}") as Partial<Saved>;
    return { known: saved.known ?? {}, fresh: saved.fresh ?? {} };
  } catch {
    return { known: {}, fresh: {} };
  }
}

export const useNewsStore = create<News>()((set, get) => {
  const save = (patch: Saved) => {
    set(patch);
    const { project } = get();
    if (!project) return;
    try {
      localStorage.setItem(keyOf(project), JSON.stringify(patch));
    } catch {
      // storage unavailable: news lasts for this visit
    }
  };
  return {
    project: null,
    known: {},
    fresh: {},
    open: (project) => {
      if (get().project !== project) set({ project, ...load(project) });
    },
    sync: (kind, ids) => {
      const { known, fresh } = get();
      const before = known[kind];
      // The first list of a kind is what was already there.
      if (!before) return save({ known: { ...known, [kind]: ids }, fresh });
      const had = new Set(before);
      const added = ids.filter((id) => !had.has(id));
      const now = new Set(ids);
      const stillFresh = (fresh[kind] ?? []).filter((id) => now.has(id));
      const gone = stillFresh.length !== (fresh[kind]?.length ?? 0);
      if (added.length === 0 && !gone) return;
      save({
        known: { ...known, [kind]: [...before, ...added] },
        fresh: { ...fresh, [kind]: [...stillFresh, ...added] },
      });
    },
    seen: (kind, id) => {
      const { known, fresh } = get();
      if (!fresh[kind]?.includes(id)) return;
      save({ known, fresh: { ...fresh, [kind]: fresh[kind].filter((x) => x !== id) } });
    },
  };
});
