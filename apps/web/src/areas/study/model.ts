import type { AreaLight } from "@/generated/AreaLight";
import type { GameXray } from "@/generated/GameXray";
import type { Source } from "@/generated/Source";
import type { XrayArea } from "@/generated/XrayArea";

/** The nine areas of a game, in X-ray order, in plain words. Ids are the backend's (`bank.rs`). */
export const AREAS = [
  { id: "loop", name: "Core loop" },
  { id: "economy", name: "Economy" },
  { id: "progression", name: "Progression" },
  { id: "look", name: "Look" },
  { id: "ui", name: "Screens & UI" },
  { id: "feel", name: "Feel" },
  { id: "audio", name: "Sound" },
  { id: "story", name: "Story & world" },
  { id: "monetization", name: "Making money" },
] as const;

export type AreaId = (typeof AREAS)[number]["id"];

export function areaName(id: string): string {
  return AREAS.find((a) => a.id === id)?.name ?? id;
}

/** The game page's tabs (`#/study/game/<source>/<tab>`). */
export const TABS = [
  { value: "xray", label: "X-ray" },
  { value: "screens", label: "Screens" },
  { value: "characters", label: "Characters" },
  { value: "systems", label: "Systems" },
  { value: "numbers", label: "Numbers" },
  { value: "feel", label: "Feel" },
] as const;

export type GameTab = (typeof TABS)[number]["value"] | "copy";

/** Where Study is, from its route path. */
export type StudyRoute =
  | { page: "shelf" }
  | { page: "bring" }
  | { page: "ours" }
  | { page: "game"; source: string; tab: GameTab; area?: string };

export function parseRoute(path: readonly string[]): StudyRoute {
  const [first, source, tab, area] = path;
  if (first === "bring" || first === "ours") return { page: first };
  if (first === "game" && source) {
    const known = tab === "copy" || TABS.some((t) => t.value === tab);
    return {
      page: "game",
      source,
      tab: known ? (tab as GameTab) : "xray",
      ...(area ? { area } : {}),
    };
  }
  return { page: "shelf" };
}

/** The games Study shows: everything brought but the user's own words. */
export function gamesOf(sources: readonly Source[]): Source[] {
  return sources.filter((s) => s.kind !== "idea");
}

/** How many of the nine areas are learned. */
export function learned(x: GameXray | undefined): number {
  return x ? x.areas.filter((a) => a.light === "learned").length : 0;
}

/** A game's one-line state on the shelf. */
export function shelfLine(
  source: Source,
  x: GameXray | undefined,
  studying: boolean,
): { text: string; live: boolean; tone: "warn" | "muted" | "ok" } {
  const waiting = source.steps.find((s) => s.status !== "ok" && s.needs.length > 0);
  if (waiting) return { text: "Waiting for you to install a tool", live: false, tone: "warn" };
  if (studying && x?.now) return { text: x.now, live: true, tone: "muted" };
  if (studying && x?.areas.some((a) => a.light === "reading")) {
    return { text: "Being read now", live: true, tone: "muted" };
  }
  const n = learned(x);
  if (n === AREAS.length) return { text: "Fully studied", live: false, tone: "ok" };
  if (n > 0) return { text: `${n} of ${AREAS.length} known`, live: false, tone: "muted" };
  if (x?.areas.some((a) => a.light === "found")) {
    return { text: "Tools found things to read", live: false, tone: "muted" };
  }
  return { text: "Not studied yet", live: false, tone: "muted" };
}

/** How an area's light reads. */
export function lightWord(a: Pick<XrayArea, "light" | "facts">): string {
  const words: Record<AreaLight, string> = {
    learned: a.facts.length
      ? `${a.facts.length} fact${a.facts.length === 1 ? "" : "s"}`
      : "learned",
    reading: "reading now",
    found: "found, not read yet",
    none: "not found yet",
  };
  return words[a.light];
}

/** The short tag a store type shows on a shelf card. */
export function kindTag(source: Source): string {
  if (source.kind === "link") {
    return { store: "Store page", video: "Video", wiki: "Wiki", web: "Web game" }[
      source.link ?? "web"
    ];
  }
  return {
    idea: "Idea",
    doc: "Doc",
    image: "Pictures",
    video: "Video",
    link: "Link",
    app: source.engine ? `App · ${source.engine}` : "App",
    folder: "Folder",
    other: "File",
  }[source.kind];
}

/** `12.4` → `0:12`. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** `280` → `0.28s`; `1450` → `1.45s`. */
export function secs(ms: number): string {
  return `${Number((ms / 1000).toFixed(2))}s`;
}

/** The table a find line names (`table TbHat (…)`, `columns TbHat.price`, `TbHat.name row 3: …`). */
export function foundTable(line: string): string | undefined {
  return line.replace(/^(table|columns) /, "").split(/[.\s(]/)[0] || undefined;
}
