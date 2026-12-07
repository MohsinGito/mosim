import type { EditDoc } from "@/generated/EditDoc";
import type { ExportFit } from "@/generated/ExportFit";
import type { ExportJob } from "@/generated/ExportJob";
import type { MediaIndexView } from "@/generated/MediaIndexView";
import type { Lut } from "./compositor";

/* Messages between the editor's thread and the export worker (`export.worker.ts`). */

/** A file the edit uses: a picture, or a video or sound with its sample index. */
export interface ExportMedia {
  path: string;
  url: string;
  picture?: boolean;
  index?: MediaIndexView;
  /** Where the hero was in a recording (`focus.bin`), when there may be one. */
  focusUrl?: string;
}

/** Everything the worker needs to draw an edit. */
export interface ExportInput {
  project: string;
  doc: EditDoc;
  media: ExportMedia[];
  texts: { key: string; bitmap: ImageBitmap }[];
  /** Color tables the edit's effects read. */
  luts?: Lut[];
  /** The edit height titles were drawn for (their `textKey`). */
  textHeight: number;
}

export interface PreviewRequest extends ExportInput {
  output: { width: number; height: number; fit: ExportFit };
  /** Timeline time (µs). */
  t: number;
  maxWidth: number;
}

export type ToExport =
  | ({ type: "render"; job: ExportJob; base: string; token: string } & ExportInput)
  | { type: "cancel" }
  | ({ type: "preview"; id: number } & PreviewRequest)
  | { type: "reply"; id: number; result?: unknown; error?: string };

export type FromExport =
  | { type: "rpc"; id: number; method: string; params: unknown }
  | { type: "progress"; job: string; done: number }
  | { type: "done"; job: string }
  | { type: "failed"; job: string; cancelled: boolean; error: string }
  | { type: "preview"; id: number; blob?: Blob; error?: string };
