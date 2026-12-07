import { create } from "zustand";

export type AreaId =
  | "play"
  | "code"
  | "directions"
  | "releases"
  | "study"
  | "design"
  | "economy"
  | "progression"
  | "characters"
  | "studio"
  | "reskin"
  | "liveops"
  | "monetization"
  | "retention"
  | "build"
  | "settings"
  | "section";

export const AREA_IDS: readonly AreaId[] = [
  "play",
  "code",
  "directions",
  "releases",
  "study",
  "design",
  "economy",
  "progression",
  "characters",
  "studio",
  "reskin",
  "liveops",
  "monetization",
  "retention",
  "build",
  "settings",
  "section",
];

/** Where the user is: `#/ui/shop?state=long&device=iphone-se`. */
export interface Route {
  area: AreaId;
  /** Area-specific path segments (`["direction", "ui"]` in Game). */
  path: string[];
  params: Record<string, string>;
}

/** Something selected in an area, attached to the Make dock as a context chip. */
export interface Selection {
  /** `kind:id[@state]` when it is indexed content. */
  ref: string;
  label: string;
  /** Extra detail on the chip (device, lint count). */
  detail?: string;
  /**
   * What exactly is selected inside the item, in words for the agent ("frames 6–12 (poses 2–3:
   * anticipation, contact), joints hand.r, chest"). The dock adds it to the ask.
   */
  context?: string;
  /** The dock chat it opens, when not its ref's (a task request has its own, not the task's). */
  chat?: string;
  /** The section whose agent the dock runs for it (`animation` for an `[animation]` item). */
  section?: string;
  /** The release task a new session makes something for (a task request's `forTask`). */
  forTask?: string;
}

/** A view inside an area, for the dock: its path line and the note the agent gets. */
export interface Where {
  /** Shown after the area in the dock's path line (`Task requests · 22 not made yet`). */
  label: string;
  /** Added to the ask, in words for the agent. */
  note: string;
}

export function parseHash(hash: string): Route {
  const [pathPart = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const segments = pathPart.split("/").filter(Boolean).map(decodeURIComponent);
  const [first, ...rest] = segments;
  const area = AREA_IDS.includes(first as AreaId) ? (first as AreaId) : "play";
  const params: Record<string, string> = {};
  for (const [k, v] of new URLSearchParams(query)) params[k] = v;
  return { area, path: area === first ? rest : [], params };
}

export function formatHash(route: Route): string {
  const path = [route.area, ...route.path].map(encodeURIComponent).join("/");
  const query = new URLSearchParams(route.params).toString();
  return `#/${path}${query ? `?${query}` : ""}`;
}

interface AppState {
  projectId: string | null;
  /** Folder of the current project, to reopen it after the core restarts. */
  projectPath: string | null;
  route: Route;
  /** Area each sub-route was last on, so coming back restores it. */
  lastPaths: Partial<Record<AreaId, { path: string[]; params: Record<string, string> }>>;
  dockOpen: boolean;
  /** The left rail shows icons only (the logo toggles it), kept across launches. */
  railCollapsed: boolean;
  paletteOpen: boolean;
  paletteMode: "all" | "items";
  openProjectDialog: boolean;
  /** Folder being opened (the core indexes it first, which can take a while), or `null`. */
  opening: string | null;
  selection: Selection | null;
  /** Where the user is, in words for the agent, when a view knows more than its area (a tab's Task requests). The dock adds it to the ask. */
  where: Where | null;
  /** The art request open in the overlay panel (over any area), and the image on it. */
  art: { id: string; img?: string } | null;
  setProject: (id: string | null, path?: string | null) => void;
  navigate: (area: AreaId, path?: string[], params?: Record<string, string>) => void;
  setParams: (params: Record<string, string | undefined>) => void;
  /** Sets an area's params whether or not it is open (the Game view's device, from anywhere). */
  setAreaParams: (area: AreaId, params: Record<string, string | undefined>) => void;
  setRouteFromHash: (hash: string) => void;
  toggleDock: (open?: boolean) => void;
  toggleRail: () => void;
  openPalette: (mode?: "all" | "items") => void;
  closePalette: () => void;
  setOpenProjectDialog: (open: boolean) => void;
  setOpening: (path: string | null) => void;
  select: (selection: Selection | null) => void;
  setWhere: (where: Where | null) => void;
  openArt: (id: string, img?: string) => void;
  closeArt: () => void;
}

const PROJECT_KEY = "mosim.project";
const PATH_KEY = "mosim.projectPath";
const RAIL_KEY = "mosim.rail.iconsOnly";

type StorageKind = "local" | "session";

function storage(kind: StorageKind): Storage | undefined {
  try {
    return kind === "local" ? localStorage : sessionStorage;
  } catch {
    return undefined;
  }
}

function readStored(key: string, kind: StorageKind = "local"): string | null {
  try {
    return storage(kind)?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
    // Session storage is per window (it survives reloads), so each window keeps its own project.
    // "" records "no project" so a reload doesn't fall back to another window's choice.
    sessionStorage.setItem(key, value ?? "");
  } catch {
    // storage unavailable: the choice lasts for this session only
  }
}

/**
 * The project this window starts on: its own (after a reload), else the one the desktop app opened
 * it for (a restored window or New Window), else the last project anywhere.
 */
function initialProject(): { projectId: string | null; projectPath: string | null } {
  const sessionPath = readStored(PATH_KEY, "session");
  if (sessionPath !== null) {
    return {
      projectId: readStored(PROJECT_KEY, "session") || null,
      projectPath: sessionPath || null,
    };
  }
  const desktop = typeof window === "undefined" ? undefined : window.mosim?.initialProject;
  if (desktop !== undefined) return { projectId: null, projectPath: desktop || null };
  return { projectId: readStored(PROJECT_KEY), projectPath: readStored(PATH_KEY) };
}

function startRoute(): { route: Route } {
  return { route: parseHash(typeof window === "undefined" ? "" : window.location.hash) };
}

export const useApp = create<AppState>()((set, get) => ({
  ...initialProject(),
  ...startRoute(),
  lastPaths: {},
  dockOpen: false,
  railCollapsed: readStored(RAIL_KEY) === "1",
  paletteOpen: false,
  paletteMode: "all",
  openProjectDialog: false,
  opening: null,
  selection: null,
  where: null,
  art: null,
  setProject: (id, path) => {
    const projectPath = id ? (path ?? get().projectPath) : null;
    writeStored(PROJECT_KEY, id);
    writeStored(PATH_KEY, projectPath);
    void window.mosim?.showProject(projectPath);
    set({ projectId: id, projectPath, selection: null, art: null });
  },
  navigate: (area, path, params) => {
    // One art request (`art=<id>`) opens in the overlay panel wherever it's asked from.
    if (params?.art) {
      get().openArt(params.art, params.img);
      return;
    }
    const { route, lastPaths } = get();
    const remembered = lastPaths[area];
    const next: Route = {
      area,
      path: path ?? remembered?.path ?? [],
      params: params ?? (path ? {} : (remembered?.params ?? {})),
    };
    set({
      route: next,
      art: null,
      lastPaths: { ...lastPaths, [route.area]: { path: route.path, params: route.params } },
      selection: area === route.area ? get().selection : null,
    });
    const hash = formatHash(next);
    if (window.location.hash !== hash) window.history.pushState(null, "", hash);
  },
  setAreaParams: (area, params) => {
    if (get().route.area === area) {
      get().setParams(params);
      return;
    }
    const { lastPaths } = get();
    const merged: Record<string, string> = { ...(lastPaths[area]?.params ?? {}) };
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === "") delete merged[k];
      else merged[k] = v;
    }
    set({
      lastPaths: { ...lastPaths, [area]: { path: lastPaths[area]?.path ?? [], params: merged } },
    });
  },
  setParams: (params) => {
    const { route } = get();
    const merged: Record<string, string> = { ...route.params };
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === "") delete merged[k];
      else merged[k] = v;
    }
    const next = { ...route, params: merged };
    set({ route: next });
    window.history.replaceState(null, "", formatHash(next));
  },
  setRouteFromHash: (hash) => {
    set({ route: parseHash(hash) });
  },
  openArt: (id, img) => set({ art: img ? { id, img } : { id } }),
  closeArt: () => set({ art: null }),
  toggleDock: (open) => set((s) => ({ dockOpen: open ?? !s.dockOpen })),
  toggleRail: () => {
    const railCollapsed = !get().railCollapsed;
    try {
      if (railCollapsed) localStorage.setItem(RAIL_KEY, "1");
      else localStorage.removeItem(RAIL_KEY);
    } catch {
      // storage unavailable: the choice lasts for this visit
    }
    set({ railCollapsed });
  },
  openPalette: (mode = "all") => set({ paletteOpen: true, paletteMode: mode }),
  closePalette: () => set({ paletteOpen: false }),
  setOpenProjectDialog: (open) => set({ openProjectDialog: open }),
  setOpening: (path) => set({ opening: path }),
  // The same pick again changes nothing: views re-select on every render, and a new object each
  // time would re-render everything that reads it, over and over.
  select: (selection) => {
    if (JSON.stringify(selection) === JSON.stringify(get().selection)) return;
    set({ selection });
  },
  setWhere: (where) => {
    if (JSON.stringify(where) === JSON.stringify(get().where)) return;
    set({ where });
  },
}));
