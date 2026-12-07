import { useJsonFile } from "@/data/files";
import { useSections } from "@/data/project";
import type { IconType } from "@/kit/icons";
import type { AreaId } from "@/stores/app";
import { SHOWN_AREAS } from "./areas";
import { sectionIcon } from "./sectionIcon";

/** Where a game lays out its own tabs (agents edit it; the rail follows live). */
export const TABS_FILE = ".mosim/tabs.json";

/** `.mosim/tabs.json`: headings with tab ids in order, tabs to hide, new names for built-in tabs. */
interface TabsFile {
  groups?: { name?: string; tabs?: string[] }[];
  hidden?: string[];
  names?: Record<string, string>;
}

export interface GameTab {
  /** A built-in tab's area id, or a game section's id. */
  id: string;
  label: string;
  icon: IconType;
  /** A built-in tab (Economy, Live ops…); otherwise a game section (`#/section/<id>`). */
  area?: AreaId;
}

export interface GameTabGroup {
  name: string;
  tabs: GameTab[];
}

/** Without a tabs file: Mosim's starting layout, one "Grow" heading; the game's own tabs join it. */
const DEFAULT: TabsFile = {
  groups: [
    { name: "Grow", tabs: ["economy", "progression", "liveops", "monetization", "retention"] },
  ],
};

/**
 * The game's tabs as the rail shows them: the file's headings in order, each tab once. A tab the
 * file doesn't place (a new game section) joins the last heading; ids it doesn't know are skipped.
 */
export function useGameTabs(): GameTabGroup[] {
  const file = useJsonFile<TabsFile>(TABS_FILE);
  const sections = (useSections() ?? []).filter((s) => !s.builtin);
  const layout = file.data && Array.isArray(file.data.groups) ? file.data : DEFAULT;
  const hidden = new Set(Array.isArray(layout.hidden) ? layout.hidden : []);
  const names = layout.names ?? {};

  const all = new Map<string, GameTab>();
  for (const a of SHOWN_AREAS.filter((a) => a.group === "game")) {
    all.set(a.id, { id: a.id, label: names[a.id] ?? a.label, icon: a.icon, area: a.id });
  }
  for (const s of sections) {
    if (!all.has(s.id))
      all.set(s.id, { id: s.id, label: names[s.id] ?? s.name, icon: sectionIcon(s.icon) });
  }

  const placed = new Set<string>();
  const groups: GameTabGroup[] = (layout.groups ?? []).map((g) => ({
    name: typeof g.name === "string" ? g.name : "",
    tabs: (Array.isArray(g.tabs) ? g.tabs : []).flatMap((id) => {
      const tab = all.get(id);
      if (!tab || placed.has(id) || hidden.has(id)) return [];
      placed.add(id);
      return [tab];
    }),
  }));
  const rest = [...all.values()].filter((t) => !placed.has(t.id) && !hidden.has(t.id));
  if (rest.length) {
    const last = groups.at(-1);
    if (last) last.tabs.push(...rest);
    else groups.push({ name: "Grow", tabs: rest });
  }
  return groups.filter((g) => g.tabs.length > 0);
}

/** A tab's name: what `.mosim/tabs.json` renamed it to, else its own. */
export function useTabName(id: string, name: string): string {
  const file = useJsonFile<TabsFile>(TABS_FILE);
  return file.data?.names?.[id] ?? name;
}
