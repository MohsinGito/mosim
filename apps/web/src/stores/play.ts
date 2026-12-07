import { create } from "zustand";

/** Scene view tools (doc 05). */
export type PlayTool = "hand" | "move" | "rotate" | "scale" | "rect";

export interface Overlays {
  grid: boolean;
  safe: boolean;
  bounds: boolean;
  lint: boolean;
}

/** Play's side panels, shown or hidden from the layout menu. */
/**
 * The Game view's left side: the Scenarios it starts from, its Settings (configs), its Actions,
 * the Devices it's checked on.
 */
export type PlaySide = "scenarios" | "settings" | "actions" | "devices";

export interface Panels {
  hierarchy: boolean;
  inspector: boolean;
  bottom: boolean;
}

interface PlayState {
  tool: PlayTool;
  /** 3D gizmo axes: the object's own or the world's. */
  space: "local" | "world";
  /** Grid snap in design or world pixels; 0 is off. */
  snap: number;
  overlays: Overlays;
  /** The active node (an id from the link tree): the Inspector and canvas follow it. */
  selected: string | null;
  /** Every node selected in the Hierarchy, the active one included. */
  selection: string[];
  timescale: number;
  muted: boolean;
  stats: boolean;
  /** Pause the Game view while it isn't visible. */
  pauseHidden: boolean;
  /** The user pressed Play and not Pause since: the game keeps running while hidden. */
  playing: boolean;
  /** The Audio tab's mixer shows in the inspector (until something is selected). */
  mixer: boolean;
  setMixer: (open: boolean) => void;
  /** The Game view's left side tab. */
  side: PlaySide;
  setSide: (side: PlaySide) => void;
  /**
   * Bottom panel tab: a content kind, audio, art, the console or lint.
   */
  bottom:
    | "scenes"
    | "actors"
    | "screens"
    | "gameplay"
    | "kits"
    | "audio"
    | "art"
    | "console"
    | "lint";
  /** The open folder of each Content section (a content kind, audio or art). */
  folders: Partial<Record<string, string[]>>;
  setFolder: (section: string, at: string[]) => void;
  /** The Content shelf's tile width in pixels (its size slider). */
  tile: number;
  setTile: (tile: number) => void;
  panels: Panels;
  /** Where the floating Scene tools sit, from the canvas's top-left. */
  toolsAt: { x: number; y: number };
  /** The last of the Scene and Game tabs, for going back from Split or Grid. */
  tab: "scene" | "game";
  /** An actor being dragged from the content browser (the canvas takes the drop). */
  dragging: string | null;
  setDragging: (actor: string | null) => void;
  /** Bumped by Frame selection where Mosim frames it (a Scenario's stage). */
  frameTick: number;
  frameSelection: () => void;
  setTool: (tool: PlayTool) => void;
  setSpace: (space: "local" | "world") => void;
  setSnap: (snap: number) => void;
  toggleOverlay: (key: keyof Overlays) => void;
  /** Select one node; kept inside a multi-selection that already holds it. */
  setSelected: (id: string | null) => void;
  setSelection: (ids: string[], active: string | null) => void;
  setTimescale: (s: number) => void;
  setMuted: (m: boolean) => void;
  setStats: (s: boolean) => void;
  setPauseHidden: (p: boolean) => void;
  setPlaying: (p: boolean) => void;
  setBottom: (b: PlayState["bottom"]) => void;
  togglePanel: (key: keyof Panels) => void;
  setToolsAt: (at: { x: number; y: number }) => void;
  setTab: (tab: "scene" | "game") => void;
}

const KEY = "mosim.play";

function load(): Partial<PlayState> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<PlayState>;
  } catch {
    return {};
  }
}

function save(s: PlayState) {
  try {
    const { snap, overlays, stats, pauseHidden, muted, bottom, panels, toolsAt, tile, side } = s;
    localStorage.setItem(
      KEY,
      JSON.stringify({
        snap,
        overlays,
        stats,
        pauseHidden,
        muted,
        bottom,
        panels,
        toolsAt,
        tile,
        side,
      }),
    );
  } catch {
    // storage unavailable: settings last for this session
  }
}

const stored = typeof window === "undefined" ? {} : load();

export const usePlay = create<PlayState>()((set, get) => {
  const change = (patch: Partial<PlayState>) => {
    set(patch);
    save(get());
  };
  return {
    tool: "move",
    space: "world",
    snap: stored.snap ?? 8,
    overlays: { grid: true, safe: true, bounds: false, lint: true, ...stored.overlays },
    selected: null,
    selection: [],
    timescale: 1,
    muted: stored.muted ?? false,
    stats: stored.stats ?? false,
    pauseHidden: true,
    playing: false,
    mixer: false,
    setMixer: (mixer) => set({ mixer }),
    side: (["settings", "actions", "devices"] as const).includes(stored.side as never)
      ? (stored.side as PlaySide)
      : "scenarios",
    setSide: (side) => change({ side }),
    // "content" (the old single tab) opens Scenes; "layouts" and "kit" are now Screens and Kits.
    bottom:
      (stored.bottom as string) === "layouts"
        ? "screens"
        : (stored.bottom as string) === "kit"
          ? "kits"
          : !stored.bottom || (stored.bottom as string) === "content"
            ? "scenes"
            : (stored.bottom as string) === "uses" || (stored.bottom as string) === "steps"
              ? "console"
              : stored.bottom,
    folders: {},
    setFolder: (section, at) => set({ folders: { ...get().folders, [section]: at } }),
    tile: stored.tile ?? 132,
    setTile: (tile) => change({ tile }),
    panels: { hierarchy: true, inspector: true, bottom: true, ...stored.panels },
    toolsAt: stored.toolsAt ?? { x: 12, y: 12 },
    tab: "game",
    dragging: null,
    setDragging: (dragging) => set({ dragging }),
    frameTick: 0,
    frameSelection: () => set({ frameTick: get().frameTick + 1 }),
    setTool: (tool) => set({ tool }),
    setSpace: (space) => set({ space }),
    setSnap: (snap) => change({ snap }),
    toggleOverlay: (key) =>
      change({ overlays: { ...get().overlays, [key]: !get().overlays[key] } }),
    setSelected: (selected) =>
      set((s) => ({
        selected,
        ...(selected ? { mixer: false } : {}),
        selection: selected ? (s.selection.includes(selected) ? s.selection : [selected]) : [],
      })),
    setSelection: (selection, selected) => set({ selection, selected }),
    setTimescale: (timescale) => set({ timescale }),
    setMuted: (muted) => change({ muted }),
    setStats: (stats) => change({ stats }),
    setPauseHidden: (pauseHidden) => change({ pauseHidden }),
    setPlaying: (playing) => set({ playing }),
    setBottom: (bottom) => change({ bottom }),
    togglePanel: (key) => change({ panels: { ...get().panels, [key]: !get().panels[key] } }),
    setToolsAt: (toolsAt) => change({ toolsAt }),
    setTab: (tab) => set({ tab }),
  };
});
