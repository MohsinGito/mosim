import { areaDef } from "@/app/areas";
import { type AgentJobItem, agentJobs, type platformView } from "@/areas/build/model";
import { pickConfigJob } from "@/areas/play/configs/model";
import type { Here } from "@/generated/Here";
import type { AreaId, Selection, Where } from "@/stores/app";
import type { GameAsk } from "./game";
import { pickAnimJob, pickArtJob, pickJob } from "./job";
import { chatKey, type Preset } from "./store";
import { cardForArea } from "./taste";

/** Areas whose section has its own jobs; the rest use Play's. */
const SECTION_FOR_AREA: Record<string, string> = {
  play: "play",
  retention: "retention",
  characters: "characters",
  studio: "studio",
  study: "intake",
};

/**
 * Where the user is, the one thing the dock knows about the place: the chat it belongs to, the
 * line shown over the input, the agent section that answers, and a few short lines for the agent.
 */
export interface Place {
  /** The place's chat key. */
  chat: string;
  /** Shown over the input: `Releases › v0.2 · MVP › Dash attack`. */
  label: string;
  section: string;
  /** The job a view or a picked button already knows; else the words pick one (`jobFor`). */
  job?: string;
  targets: string[];
  attachments: string[];
  /**
   * Where the user is, for Mosim to say in one sentence to the agent ("They're in Play › Level 2,
   * with Spiky (`actor:spiky`) selected."). The terminal's prompt hook adds it when it changes.
   */
  here: Here;
  /** The Direction card a taste line from here belongs on. */
  card: string;
  /** In Build: the target in view and its jobs. */
  build?: { target: string; jobs: AgentJobItem[]; view: NonNullable<BuildView> };
  /** In Art: the request open, and the image on its canvas. */
  art?: { id: string; image?: string };
}

type BuildView = ReturnType<typeof platformView>["current"];

export interface PlaceInput {
  project: string | null;
  area: AreaId;
  selection: Selection | null;
  where: Where | null;
  /** A Game tab, a doc, a release: what `gameAsk` / `releaseAsk` made of the route. */
  game?: GameAsk | undefined;
  preset?: Preset | null;
  /** The game section open (`#/section/<id>`). */
  gameSection?: string | undefined;
  /** In Characters, on a rigged character's Scene, Animate or Outfits tab. */
  rigTab?: boolean;
  build?: BuildView;
  artImage?: string | undefined;
}

/** The place from what is open; pure, so the dock and its tests agree. */
export function placeOf(p: PlaceInput): Place {
  const { area, selection, game, preset, build } = p;
  const animating =
    area === "characters" && (p.rigTab === true || Boolean(selection?.ref.startsWith("move:")));
  // A screen open in Play is the UI section's.
  const screen = area === "play" && Boolean(selection?.ref.startsWith("ui:"));
  // So is a sound open in Play's Audio tab, the Audio section's.
  const sound = area === "play" && Boolean(selection?.ref.startsWith("sound:"));
  const section =
    preset?.section ??
    game?.section ??
    selection?.section ??
    p.gameSection ??
    (animating ? "animation" : screen ? "ui" : sound ? "audio" : SECTION_FOR_AREA[area]) ??
    "play";
  const tail = game?.where ?? p.where?.label ?? (selection ? selection.label : undefined);
  const label = [areaDef(area).label, tail].filter(Boolean).join(" › ");
  const note = game?.note ?? p.where?.note;
  const picked = selection && !game ? selection : null;
  const here: Here = {
    label,
    ...(note ? { note } : {}),
    ...(picked
      ? {
          selection: {
            ref: picked.ref,
            label: picked.label,
            ...(picked.context ? { context: picked.context } : {}),
          },
        }
      : {}),
  };
  const artId =
    section === "art" && selection?.ref.startsWith("art:")
      ? selection.ref.slice(4).split("@")[0]
      : undefined;
  const job = preset?.job ?? game?.job;
  return {
    chat: chatKey(
      p.project,
      build ? `target:${build.target.id}` : (game?.item ?? selection?.chat ?? selection?.ref),
      area,
    ),
    label,
    section,
    ...(job ? { job } : {}),
    targets: [
      ...new Set([
        ...(preset?.targets ?? []),
        ...(game?.targets ?? []),
        ...(selection ? [selection.ref] : []),
      ]),
    ],
    attachments: [...new Set([...(preset?.attachments ?? []), ...(game?.attachments ?? [])])],
    here,
    card: game?.card ?? cardForArea(area),
    ...(build ? { build: { target: build.target.id, jobs: agentJobs(build), view: build } } : {}),
    ...(artId ? { art: { id: artId, ...(p.artImage ? { image: p.artImage } : {}) } } : {}),
  };
}

/** The job for what was typed, when the place doesn't name one. */
export function jobFor(
  place: Place,
  text: string,
  { selection, jobs }: { selection: Selection | null; jobs: readonly string[] },
): string {
  if (place.job) return place.job;
  const ref = selection?.ref ?? "";
  switch (place.section) {
    case "config":
      return pickConfigJob(text);
    case "animation":
      return pickAnimJob(text, {
        move: ref.startsWith("move:"),
        range: Boolean(selection?.context?.startsWith("frames")),
      });
    case "art":
      return pickArtJob(text, { selected: ref.startsWith("art:") });
    default:
      return pickJob(text, { selected: Boolean(selection), jobs });
  }
}

/**
 * What the agent gets beside the short line typed in its terminal: the picked job's task, then
 * the words. Where the user is goes in by the CLI's prompt hook (doc 31), never here.
 */
export function compose({ task, words }: { task?: string | undefined; words: string }): string {
  return [task, words].filter(Boolean).join("\n\n");
}
