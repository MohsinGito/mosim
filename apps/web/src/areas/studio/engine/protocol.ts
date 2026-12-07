import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { MediaIndexView } from "@/generated/MediaIndexView";
import type { Lut } from "./compositor";
import type { ScopeKind } from "./scopes";

/* Messages between the editor and its engine worker. */

export type ToWorker =
  | { type: "init"; canvas: OffscreenCanvas; budget: number; prefer?: "auto" | "webgl2" }
  | { type: "doc"; doc: EditDoc }
  | { type: "media"; path: string; url: string; index: MediaIndexView }
  | { type: "image"; path: string; url: string }
  | { type: "text"; key: string; bitmap: ImageBitmap }
  | { type: "lut"; lut: Lut }
  | { type: "scopes"; canvas: OffscreenCanvas | null; kind: ScopeKind }
  | { type: "frame"; t: number; playing: boolean }
  | { type: "audio"; port: MessagePort; rate: number }
  | { type: "play"; epoch: number }
  | { type: "pause" }
  | { type: "quality"; scale: number }
  | ({ type: "snapshot"; id: number } & SnapshotRequest);

/** A still of the edit (what's on screen) or of one clip's own picture, as an image file. */
export interface SnapshotRequest {
  /** Timeline time (µs). */
  t: number;
  /** Only this clip, untouched by its frame and look settings, at its own size. */
  clip?: string;
  /** Widest the picture may be (pixels). */
  maxWidth?: number;
  format?: "image/png" | "image/jpeg";
}

export interface EngineStats {
  backend: string;
  /** Frames drawn per second while playing. */
  fps: number;
  /** Frames drawn while playing whose picture wasn't decoded yet. */
  dropped: number;
  decodeQueue: number;
  decoders: number;
  cacheMb: number;
  /** CPU time to build and submit one frame (ms, average). */
  drawMs: number;
  /** Some layer is waiting for its picture. */
  waiting: boolean;
}

export type FromWorker =
  | { type: "ready"; backend: string }
  | { type: "stats"; stats: EngineStats }
  | { type: "problem"; path: string; message: string }
  | { type: "drawn"; t: number }
  | { type: "snapshot"; id: number; blob?: Blob; error?: string };

/** The key a text clip's picture is cached under (the editor draws it with the app's fonts). */
export function textKey(clip: EditClip, height: number): string {
  return `${height}|${JSON.stringify(clip.source)}`;
}
