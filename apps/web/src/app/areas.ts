import { type ComponentType, type LazyExoticComponent, lazy } from "react";
import {
  BarChartIcon,
  BoardIcon,
  BookOpenIcon,
  CharactersIcon,
  CodeIcon,
  FileSearchIcon,
  GemIcon,
  HammerIcon,
  type IconType,
  LightbulbIcon,
  LiveOpsIcon,
  MonetizationIcon,
  PaletteIcon,
  PlayIcon,
  SectionsIcon,
  SettingsIcon,
  StudioIcon,
  UsersIcon,
} from "@/kit/icons";
import type { AreaId, Route } from "@/stores/app";

export interface AreaDef {
  id: AreaId;
  label: string;
  icon: IconType;
  /**
   * Where it sits on the rail: Mosim's fixed tools (`top`, `plan`, `make`), or `game`, the tabs
   * each game lays out for itself in `.mosim/tabs.json` (`gameTabs.ts`).
   */
  group: "top" | "plan" | "make" | "game" | "system";
  /** One line for the palette and tooltips. */
  hint: string;
  /** Whether the Make dock shows here (Play, the Plan, Tune and Make areas, game sections and Build, doc 01). */
  dock: boolean;
  /** Not on the rail (still reachable by link): game sections each get one instead, and tabs set aside for now. */
  hidden?: boolean;
  load: () => Promise<{ default: ComponentType }>;
}

function area(def: AreaDef): AreaDef & { Component: LazyExoticComponent<ComponentType> } {
  return { ...def, Component: lazy(def.load) };
}

export const AREAS = [
  area({
    id: "play",
    label: "Play",
    icon: PlayIcon,
    group: "top",
    dock: true,
    hint: "Scene view and Game view",
    load: () => import("@/areas/play/PlayArea"),
  }),
  area({
    id: "code",
    hidden: true,
    label: "Code",
    icon: CodeIcon,
    group: "top",
    dock: true,
    hint: "The game's files, in a code editor",
    load: () => import("@/areas/code/CodeArea"),
  }),
  area({
    id: "build",
    hidden: true,
    label: "Build",
    icon: HammerIcon,
    group: "top",
    dock: true,
    hint: "Targets, builds, size reports",
    load: () => import("@/areas/build/BuildArea"),
  }),
  area({
    id: "study",
    hidden: true,
    label: "Study",
    icon: FileSearchIcon,
    group: "plan",
    dock: true,
    hint: "Bring other games in, decode them, see what they're made of",
    load: () => import("@/areas/study/StudyArea"),
  }),
  area({
    id: "design",
    hidden: true,
    label: "Design",
    icon: BookOpenIcon,
    group: "plan",
    dock: true,
    hint: "What the game is: the brief, the docs, the decisions and the rules",
    load: () => import("@/areas/design/DesignArea"),
  }),
  area({
    id: "directions",
    hidden: true,
    label: "Directions",
    icon: LightbulbIcon,
    group: "plan",
    dock: true,
    hint: "How the game looks, moves and feels: each direction and its recipes",
    load: () => import("@/areas/directions/DirectionsArea"),
  }),
  area({
    id: "releases",
    hidden: true,
    label: "Releases",
    icon: BoardIcon,
    group: "plan",
    dock: true,
    hint: "Plan, build and ship one release at a time",
    load: () => import("@/areas/releases/ReleasesArea"),
  }),
  area({
    id: "characters",
    label: "Animation",
    icon: CharactersIcon,
    group: "make",
    dock: true,
    hint: "Characters, props and UI pieces that move",
    load: () => import("@/areas/characters/CharactersArea"),
  }),
  area({
    id: "studio",
    hidden: true,
    label: "Studio",
    icon: StudioIcon,
    group: "make",
    dock: true,
    hint: "Video, ads, screenshots",
    load: () => import("@/areas/studio/StudioArea"),
  }),
  area({
    id: "reskin",
    hidden: true,
    label: "Reskin",
    icon: PaletteIcon,
    group: "make",
    dock: true,
    hint: "A new look, story or pace for the game",
    load: () => import("@/areas/reskin/ReskinArea"),
  }),
  area({
    id: "economy",
    hidden: true,
    label: "Economy",
    icon: GemIcon,
    group: "game",
    dock: true,
    hint: "Currencies, sources, sinks and prices",
    load: () => import("@/areas/game/EconomyArea"),
  }),
  area({
    id: "progression",
    hidden: true,
    label: "Progression",
    icon: BarChartIcon,
    group: "game",
    dock: true,
    hint: "Curves and unlocks",
    load: () => import("@/areas/game/ProgressionArea"),
  }),
  area({
    id: "liveops",
    hidden: true,
    label: "Live ops",
    icon: LiveOpsIcon,
    group: "game",
    dock: false,
    hint: "The game's operations panels",
    load: () => import("@/areas/run/LiveOpsArea"),
  }),
  area({
    id: "monetization",
    hidden: true,
    label: "Monetization",
    icon: MonetizationIcon,
    group: "game",
    dock: false,
    hint: "Products, placements, triggers",
    load: () => import("@/areas/run/MonetizationArea"),
  }),
  area({
    id: "retention",
    hidden: true,
    label: "Retention",
    icon: UsersIcon,
    group: "game",
    dock: true,
    hint: "Where players are lost, which kind, and what changes that",
    load: () => import("@/areas/retention/RetentionArea"),
  }),
  area({
    id: "settings",
    label: "Settings",
    icon: SettingsIcon,
    group: "system",
    dock: false,
    hint: "Agents, checks, project, appearance",
    load: () => import("@/areas/settings/SettingsArea"),
  }),
  area({
    id: "section",
    label: "Section",
    icon: SectionsIcon,
    group: "game",
    dock: true,
    hidden: true,
    hint: "A section the game defines",
    load: () => import("@/areas/run/SectionArea"),
  }),
] as const;

/** The areas the rail shows, in its order (⌘1–9 follow it). */
export const SHOWN_AREAS: AreaDef[] = AREAS.filter((a) => !("hidden" in a && a.hidden));

export function areaDef(id: AreaId) {
  return AREAS.find((a) => a.id === id) ?? AREAS[0];
}

/** Whether the Make dock shows on this route: its area's. */
export function dockHere(_route: Pick<Route, "area">): boolean {
  // The agent dock is the one home for agent sessions (doc 31), so it can open anywhere.
  return true;
}

/** Preloads an area's code (on hover of its icon), so opening it is instant. */
export function preloadArea(id: AreaId) {
  void areaDef(id).load();
}
