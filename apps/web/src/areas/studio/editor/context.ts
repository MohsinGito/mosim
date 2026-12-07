import { createContext, useContext, useSyncExternalStore } from "react";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { Engine } from "../engine/engine";

/*
 * What every part of the video editor shares: the edit, the engine, the picked clips and the one
 * way to change anything (`apply`, an op list that's one undo step).
 */

export type Facet = "frame" | "look" | "sound" | "speed";
export type Tool = "select" | "blade" | "text" | "hand" | "ripple" | "roll" | "slip" | "slide";

/** In and out points on the timeline (pro tools): playback loops between them. */
export interface InOut {
  in: number | null;
  out: number | null;
}
export type ShelfKind = "clips" | "music" | "text" | "transitions" | "effects" | "art" | "looks";

/** Where a file dropped or added from the shelf should go. */
export interface AddOptions {
  /** Timeline time; the playhead when left out. */
  at?: number;
  /** A track to try first. */
  track?: string;
  /** A game picture (outside Studio): it goes on a track above the main video. */
  game?: boolean;
}

export interface EditorApi {
  doc: EditDoc;
  engine: Engine | null;
  project: string;
  selected: ReadonlySet<string>;
  select: (ids: Set<string>) => void;
  apply: (ops: EditOp[]) => void;
  /** Shows ops on the picture without saving them (a slider being dragged); `null` undoes it. */
  preview: (ops: EditOp[] | null) => void;
  facet: Facet;
  setFacet: (f: Facet) => void;
  /** The pro tools are shown (keyframes, scopes, mixer, trim tools): always, now. */
  pro: boolean;
  /** The mixer is open (in the right panel). */
  mixer: boolean;
  setMixer: (on: boolean) => void;
  range: InOut;
  setRange: (r: InOut) => void;
  /** Adds a Studio file or game picture as a clip; answers its id. */
  addFile: (path: string, opts?: AddOptions) => Promise<string | null>;
  /** Adds a text clip in a style at a time (the playhead when left out). */
  addText: (style?: string, at?: number, track?: string) => void;
  /** Holds the picked clip's picture at the playhead for two seconds. */
  freeze: (clip: string) => void;
  /** Saves the frame at the playhead to Studio as a picture. */
  saveFrame: () => void;
  /** The clip's track kind. */
  kindOf: (clip: string) => "video" | "text" | "audio" | undefined;
}

export const EditorContext = createContext<EditorApi | null>(null);

export function useEditor(): EditorApi {
  const v = useContext(EditorContext);
  if (!v) throw new Error("useEditor outside the video editor");
  return v;
}

/** Re-renders when the engine's play state, stats or problems change. */
export function useEngineState(engine: Engine | null) {
  return useSyncExternalStore(
    (fn) => engine?.subscribe(fn) ?? (() => {}),
    () =>
      engine
        ? `${engine.isPlaying}|${engine.isMuted}|${engine.previewQuality}|${engine.backend}|${engine.problems.size}|${[...engine.notes.values()].join()}|${JSON.stringify(engine.stats)}`
        : "",
  );
}

/** MIME type for shelf items dragged onto the timeline. */
export const DRAG_TYPE = "application/x-mosim-studio";

export interface DragItem {
  kind: "file" | "text";
  path?: string;
  game?: boolean;
  style?: string;
}

/** Live slider: previews while dragging, one undo step when let go. */
export function useSlide() {
  const ed = useEditor();
  return {
    change: (ops: EditOp[]) => ed.preview(ops),
    commit: (ops: EditOp[]) => {
      ed.preview(null);
      ed.apply(ops);
    },
  };
}
