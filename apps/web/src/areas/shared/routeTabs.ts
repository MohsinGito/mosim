import { create } from "zustand";
import { persist } from "zustand/middleware";

/*
 * An area's open tabs, per project (Animation, Design): each item opened from the area's home
 * keeps a tab beside it, remembering the route path it was last on.
 */

export interface RouteTab {
  key: string;
  /** The route path it was last on. */
  path: string[];
}

interface TabsState {
  open: Record<string, RouteTab[]>;
  /** Opens a tab, or moves an open one to `tab.path`. */
  add: (project: string, tab: RouteTab) => void;
  remove: (project: string, key: string) => void;
}

/** A tab store kept under `name` in local storage. */
export function routeTabs(name: string) {
  return create<TabsState>()(
    persist(
      (set) => ({
        open: {},
        add: (project, tab) =>
          set((s) => {
            const list = s.open[project] ?? [];
            const at = list.findIndex((t) => t.key === tab.key);
            if (at >= 0 && list[at]?.path.join("/") === tab.path.join("/")) return s;
            const next = at >= 0 ? list.map((t, i) => (i === at ? tab : t)) : [...list, tab];
            return { open: { ...s.open, [project]: next } };
          }),
        remove: (project, key) =>
          set((s) => ({
            open: { ...s.open, [project]: (s.open[project] ?? []).filter((t) => t.key !== key) },
          })),
      }),
      { name },
    ),
  );
}
