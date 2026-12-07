import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { StudioMedia } from "@/generated/StudioMedia";
import type { StudioProject } from "@/generated/StudioProject";

/*
 * Studio's library (plan `studio-video`, Phase 2): every picture, video and sound in Studio in one
 * list, grouped by where it came from, and the files open as tabs beside it.
 */

export type Group = "play" | "imported" | "exported" | "made";
export type Filter = "all" | "video" | "image" | "audio";

export interface LibraryItem {
  media: StudioMedia;
  /** The Studio folder it lives in (Play captures, imports, a screenshot set…). */
  set: StudioProject;
  group: Group;
  name: string;
  /** "Clip", "Screenshot", "Picture", "Video", "Sound". */
  tag: string;
}

export const GROUP_LABEL: Record<Group, string> = {
  made: "Made in Studio",
  play: "Recorded in Play",
  imported: "Imported",
  exported: "Exported",
};
const GROUP_ORDER: Group[] = ["made", "play", "imported", "exported"];

const CAPTURE = /^(.*?)-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})(?:-(\d+))?$/;

/**
 * A file's name for people: `game-2026-11-24-19-55-06` → "Game · 19:55", `boss-run` → "Boss run".
 */
export function displayName(path: string): string {
  const stem = (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "");
  const m = CAPTURE.exec(stem);
  const words = (s: string) => {
    const t = s.replace(/[-_]+/g, " ").trim();
    return t ? t[0]?.toUpperCase() + t.slice(1) : "";
  };
  if (m) {
    const where = words(m[1] ?? "") || "Capture";
    return `${where} · ${m[5]}:${m[6]}${m[8] ? ` (${m[8]})` : ""}`;
  }
  return words(stem) || stem;
}

function groupOf(set: StudioProject): Group {
  if (set.id === "captures") return "play";
  if (set.id === "imports") return "imported";
  if (set.id === "exports") return "exported";
  return "made";
}

function tagOf(m: StudioMedia, group: Group, set: StudioProject): string {
  if (m.kind === "audio") return "Sound";
  if (set.kind === "design" && m.kind === "image") return "Design";
  if (group === "play") return m.kind === "video" ? "Clip" : "Screenshot";
  if (group === "exported") return "Export";
  return m.kind === "video" ? "Video" : "Picture";
}

/** Every file in Studio, newest first. */
export function libraryItems(studio: readonly StudioProject[]): LibraryItem[] {
  return studio
    .flatMap((set) =>
      set.media.map((media) => {
        const group = groupOf(set);
        return { media, set, group, name: displayName(media.path), tag: tagOf(media, group, set) };
      }),
    )
    .sort((a, b) => b.media.modified - a.media.modified);
}

const stemOf = (path: string) => (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "");

/**
 * A design work's pictures (a set of store screenshots, one per screen) in tab order: by name,
 * numbers counted (`shot-2` before `shot-10`).
 */
export function pagesOf(set: StudioProject): StudioMedia[] {
  return set.media
    .filter((m) => m.kind === "image" && (m.design || m.edited))
    .sort((a, b) => stemOf(a.path).localeCompare(stemOf(b.path), undefined, { numeric: true }));
}

/** How many items each filter shows. */
export function counts(items: readonly LibraryItem[]): Record<Filter, number> {
  const n = (k: string) => items.filter((i) => i.media.kind === k).length;
  return { all: items.length, video: n("video"), image: n("image"), audio: n("audio") };
}

/** The items a filter and search show, in their groups (empty groups left out). */
export function grouped(
  items: readonly LibraryItem[],
  filter: Filter,
  query: string,
): { group: Group; items: LibraryItem[] }[] {
  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (i) =>
      (filter === "all" || i.media.kind === filter) &&
      (!q || `${i.name} ${i.media.path} ${i.set.name}`.toLowerCase().includes(q)),
  );
  return GROUP_ORDER.map((group) => ({
    group,
    items: shown.filter((i) => i.group === group),
  })).filter((g) => g.items.length > 0);
}

/** `0:42`, `1:05:09`. */
export function clock(ms: number): string {
  const s = Math.round(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}

/** `1080p60`, `720p`, `1290×2796`: a video by its short side and frame rate, a picture by size. */
export function sizeLabel(m: StudioMedia): string | undefined {
  if (!m.width || !m.height) return undefined;
  if (m.kind !== "video") return `${m.width}×${m.height}`;
  const p = `${Math.min(m.width, m.height)}p`;
  return m.fps ? `${p}${Math.round(m.fps)}` : p;
}

/**
 * A tab beside the library: a picture (in the picture editor), a video or sound (in the player),
 * a video edit or a playable ad (`path` = its id).
 */
export interface OpenFile {
  kind: "picture" | "video" | "sound" | "edit" | "playable";
  path: string;
}

export function openKind(m: Pick<StudioMedia, "kind">): OpenFile["kind"] {
  return m.kind === "image" ? "picture" : m.kind === "video" ? "video" : "sound";
}

interface TabsState {
  /** Open files per project, in the order they were opened. */
  open: Record<string, OpenFile[]>;
  add: (project: string, file: OpenFile) => void;
  remove: (project: string, path: string) => void;
  /** A file was renamed or saved under a new name: its tab follows. */
  replace: (project: string, from: string, to: string) => void;
}

/** Studio's open-file tabs, kept per project across restarts. */
export const useStudioTabs = create<TabsState>()(
  persist(
    (set) => ({
      open: {},
      add: (project, file) =>
        set((s) => {
          const list = s.open[project] ?? [];
          if (list.some((f) => f.path === file.path)) return s;
          return { open: { ...s.open, [project]: [...list, file] } };
        }),
      remove: (project, path) =>
        set((s) => ({
          open: { ...s.open, [project]: (s.open[project] ?? []).filter((f) => f.path !== path) },
        })),
      replace: (project, from, to) =>
        set((s) => ({
          open: {
            ...s.open,
            [project]: (s.open[project] ?? [])
              .map((f) => (f.path === from ? { ...f, path: to } : f))
              .filter((f, i, all) => all.findIndex((g) => g.path === f.path) === i),
          },
        })),
    }),
    { name: "mosim.studio.tabs" },
  ),
);

interface LastPageState {
  /** Per project, the picture each design work was last on (work id → picture). */
  last: Record<string, Record<string, string>>;
  set: (project: string, work: string, path: string) => void;
}

/** The picture a design work was last on, so it opens there again; kept across restarts. */
export const useLastPage = create<LastPageState>()(
  persist(
    (set) => ({
      last: {},
      set: (project, work, path) =>
        set((s) =>
          s.last[project]?.[work] === path
            ? s
            : { last: { ...s.last, [project]: { ...s.last[project], [work]: path } } },
        ),
    }),
    { name: "mosim.studio.lastPage" },
  ),
);
