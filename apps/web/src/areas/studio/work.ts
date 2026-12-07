import type { EditSummary } from "@/generated/EditSummary";
import type { PlayableState } from "@/generated/PlayableState";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { StudioMedia } from "@/generated/StudioMedia";
import type { StudioProject } from "@/generated/StudioProject";
import {
  displayName,
  type LibraryItem,
  libraryItems,
  type OpenFile,
  openKind,
  pagesOf,
} from "./items";

/*
 * Studio home: three pages. Make starts something; Projects holds what you're making (one card
 * each, one plain word under it); Files holds what projects are made from: recordings, screenshots,
 * imports, and every exported picture and video.
 */

export type WorkFilter = "all" | "video" | "picture" | "playable" | "sound";
export type FileFilter = Exclude<WorkFilter, "playable">;
export type WorkSort = "recent" | "name";

export interface WorkItem {
  key: string;
  kind: Exclude<WorkFilter, "all">;
  name: string;
  /** What it is, under its name: "Video", "Pictures · 5", a file's "Image · Exported"… */
  tag: string;
  /**
   * A file (recording, screenshot, import or export) nobody has worked on: it sits in Files, not
   * in Projects. A picture changed in the picture editor, a video edit and anything Studio made
   * are projects.
   */
  raw: boolean;
  width: number | undefined;
  height: number | undefined;
  modified: number;
  /** How many files it makes (sizes × versions), when more than one. */
  count: number | undefined;
  /** The Studio folder (or edit folder) it lives in, project-relative, ending in `/`. */
  folder: string;
  open: OpenFile;
  media?: StudioMedia | undefined;
  lib?: LibraryItem | undefined;
  edit?: EditSummary | undefined;
  playable?: PlayableState | undefined;
  /** An agent session is writing into its folder now. */
  making?: SessionRecord | undefined;
}

const KIND_WORD = { video: "Video", picture: "Picture", playable: "Playable", sound: "Sound" };
/** A file's kind and where it came from: "Video · Recorded", "Image · Exported"… */
function fileWord(lib: LibraryItem): string {
  const what = { image: "Image", video: "Video", audio: "Sound" }[lib.media.kind] ?? "File";
  const from = { play: "Recorded", imported: "Imported", exported: "Exported", made: "Made" };
  return `${what} · ${from[lib.group]}`;
}

/** Sessions an agent is still working in. */
export function working(sessions: readonly SessionRecord[] | undefined): SessionRecord[] {
  return (sessions ?? []).filter(
    (s) => !s.removed && (s.status === "running" || s.status === "checking"),
  );
}

/** The running session writing into `folder`, if any. */
function makingIn(folder: string, live: readonly SessionRecord[]): SessionRecord | undefined {
  return live.find((s) => [...s.touched, ...s.targets].some((p) => p.startsWith(folder)));
}

const STUDIO = ".mosim/studio/";

/** Every item of Studio as one list (not yet filtered or sorted). */
export function workItems(
  studio: readonly StudioProject[],
  edits: readonly EditSummary[],
  playables: readonly PlayableState[],
  sessions: readonly SessionRecord[] | undefined,
  /** The picture each design work was last on (work id → picture): it opens there. */
  last: Readonly<Record<string, string>> = {},
): WorkItem[] {
  const live = working(sessions);
  const out: WorkItem[] = [];
  const shown = studio.filter((s) => s.kind !== "playable-ad");
  for (const lib of libraryItems(shown)) {
    const m = lib.media;
    const folder = `${STUDIO}${lib.set.id}/`;
    // A design work with several pictures is one item, opening on its first picture.
    const pages = lib.set.kind === "design" ? pagesOf(lib.set) : [];
    // The pictures a design work is made from (game shots, art) are part of it, not works.
    if (pages.length > 0 && m.kind === "image" && !pages.some((p) => p.path === m.path)) continue;
    const many = pages.length > 1 && pages.some((p) => p.path === m.path);
    if (many && pages[0]?.path !== m.path) continue;
    const design = m.design ?? undefined;
    const files = (p: StudioMedia) => (p.design ? p.design.sizes * p.design.versions : 1);
    const count = many
      ? pages.reduce((n, p) => n + files(p), 0)
      : design
        ? design.sizes * design.versions
        : undefined;
    const kind = m.kind === "image" ? "picture" : m.kind === "video" ? "video" : "sound";
    const raw = lib.group === "exported" || (lib.group !== "made" && !m.edited && !design);
    out.push({
      key: m.path,
      kind,
      name: many ? lib.set.name : lib.name,
      tag: raw ? fileWord(lib) : many ? `Pictures · ${pages.length}` : KIND_WORD[kind],
      raw,
      width: m.width ?? undefined,
      height: m.height ?? undefined,
      modified: many ? Math.max(...pages.map((p) => p.modified)) : m.modified,
      count: count && count > 1 ? count : undefined,
      folder,
      open: {
        kind: openKind(m),
        path:
          many && pages.some((p) => p.path === last[lib.set.id])
            ? (last[lib.set.id] ?? m.path)
            : m.path,
      },
      media: m,
      lib,
      making: makingIn(folder, live),
    });
  }
  for (const e of edits) {
    const folder = `${STUDIO}edits/${e.id}/`;
    out.push({
      key: `edit:${e.id}`,
      kind: "video",
      name: e.name || "Untitled edit",
      tag: KIND_WORD.video,
      raw: !e.changed,
      width: e.width,
      height: e.height,
      modified: e.modified,
      count: undefined,
      folder,
      open: { kind: "edit", path: e.id },
      edit: e,
      making: makingIn(folder, live),
    });
  }
  for (const p of playables) {
    const folder = `${STUDIO}${p.id}/`;
    const wide = p.doc.orientation === "landscape";
    out.push({
      key: `playable:${p.id}`,
      kind: "playable",
      name: p.doc.name || displayName(p.id),
      tag: KIND_WORD.playable,
      raw: false,
      width: wide ? 16 : 9,
      height: wide ? 9 : 16,
      modified: p.packed ?? 0,
      count: p.files.length > 1 ? p.files.length : undefined,
      folder,
      open: { kind: "playable", path: p.id },
      playable: p,
      making: makingIn(folder, live),
    });
  }
  return out;
}

/** Projects: what you're making (not files, not edits nobody changed). */
export const projectsOf = (items: readonly WorkItem[]) => items.filter((i) => !i.raw);

/** Files: recordings, imports and exports. */
export const filesOf = (items: readonly WorkItem[]) => items.filter((i) => i.raw && !i.edit);

/** What a filter and search show, sorted. */
export function shownWork(
  items: readonly WorkItem[],
  filter: WorkFilter | FileFilter,
  query: string,
  sort: WorkSort = "recent",
): WorkItem[] {
  const q = query.trim().toLowerCase();
  const shown = items.filter(
    (i) =>
      (filter === "all" || i.kind === filter) &&
      (!q || `${i.name} ${i.tag}`.toLowerCase().includes(q)),
  );
  return shown.sort((a, b) =>
    sort === "name"
      ? a.name.localeCompare(b.name, undefined, { numeric: true })
      : b.modified - a.modified || a.name.localeCompare(b.name),
  );
}

/** Running Studio sessions not yet writing into anything listed: shown as "Making…" cards. */
export function pendingMakes(
  items: readonly WorkItem[],
  sessions: readonly SessionRecord[] | undefined,
): SessionRecord[] {
  const busy = new Set(items.map((i) => i.making?.id).filter(Boolean));
  return working(sessions).filter((s) => s.section === "studio" && !busy.has(s.id));
}

/** The exported files of a design (`<stem>-<size>[-<version>].<ext>` in Studio's exports). */
export function versionFiles(studio: readonly StudioProject[], picture: string): StudioMedia[] {
  const stem = (picture.split("/").pop() ?? picture).replace(/\.[^.]+$/, "");
  const exports = studio.find((s) => s.id === "exports");
  return (exports?.media ?? [])
    .filter((m) => m.kind === "image" && (m.path.split("/").pop() ?? "").startsWith(`${stem}-`))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
}

/**
 * The ref a work drags into an agent's terminal as (`@work:<path under .mosim/studio/>`): a picture
 * work by its folder (Mosim tells the agent its pictures in tab order), a lone file by its path.
 */
export function workRef(item: WorkItem): string {
  const inStudio = (p: string) => (p.startsWith(STUDIO) ? p.slice(STUDIO.length) : p);
  if (item.edit) return `work:edits/${item.edit.id}`;
  if (item.playable) return `work:${item.playable.id}`;
  if (item.lib?.set.kind === "design") return `work:${item.lib.set.id}`;
  return `work:${inStudio(item.media?.path ?? item.folder).replace(/\/$/, "")}`;
}
