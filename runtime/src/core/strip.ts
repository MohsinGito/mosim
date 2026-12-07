/**
 * Quit strips (doc 22): the last 30 s before a session ended without the player moving on, kept by
 * the runtime itself because canvas games defeat DOM session replay. A ring buffer of inputs, marks
 * and a small frame every 0.5 s (the canvas downscaled). Only dev and playtest builds record;
 * production never keeps frames.
 */

/** How far back a strip reaches. */
export const STRIP_MS = 30_000;
/** One frame per this many ms. */
export const STRIP_FRAME_MS = 500;
/** Frames are downscaled to at most this many CSS px wide. */
export const STRIP_FRAME_WIDTH = 160;

export interface StripFrame {
  /** Unix ms. */
  t: number;
  /** A small JPEG as a data URL. */
  data: string;
}

export interface StripInput {
  t: number;
  kind: "down" | "up" | "key";
  /** Where on the page, 0–1 of its width and height. */
  x?: number;
  y?: number;
  key?: string;
}

export interface StripMark {
  t: number;
  type: "step" | "level";
  id: string;
  outcome?: "start" | "fail" | "done";
}

/** What a session's last seconds looked like (`.mosim/local/retention/strips/`). */
export interface QuitStrip {
  session: string;
  /** When the session ended, Unix ms. */
  t: number;
  /** Pure play time of the session, ms. */
  playMs: number;
  /** The last step or level the player was at (`level:forest-2`). */
  at?: string;
  frames: StripFrame[];
  inputs: StripInput[];
  marks: StripMark[];
}

/** Something that draws a small copy of the game (a canvas in the browser). */
export type FrameGrabber = (source: unknown) => string | undefined;

/** Downscales a canvas into a small JPEG; undefined when the canvas can't be read. */
export function grabCanvas(source: unknown): string | undefined {
  if (typeof document === "undefined") return undefined;
  const canvas = source as HTMLCanvasElement | undefined;
  if (!canvas?.width || !canvas.height) return undefined;
  try {
    const scale = Math.min(1, STRIP_FRAME_WIDTH / canvas.width);
    const out = document.createElement("canvas");
    out.width = Math.max(1, Math.round(canvas.width * scale));
    out.height = Math.max(1, Math.round(canvas.height * scale));
    const ctx = out.getContext("2d");
    if (!ctx) return undefined;
    ctx.drawImage(canvas, 0, 0, out.width, out.height);
    return out.toDataURL("image/jpeg", 0.5);
  } catch {
    // a tainted canvas (cross-origin images) can't be read
    return undefined;
  }
}

export class StripRecorder {
  private frames: StripFrame[] = [];
  private inputs: StripInput[] = [];
  private marks: StripMark[] = [];
  private lastFrame = Number.NEGATIVE_INFINITY;
  private at: string | undefined;

  constructor(
    private readonly now: () => number = () => Date.now(),
    private readonly grab: FrameGrabber = grabCanvas,
  ) {}

  /** Offers a frame (call after the game rendered); kept at most every 0.5 s. */
  frame(source: unknown): void {
    const t = this.now();
    if (t - this.lastFrame < STRIP_FRAME_MS) return;
    this.lastFrame = t;
    const data = this.grab(source);
    if (data) this.frames.push({ t, data });
    this.trim(t);
  }

  input(input: Omit<StripInput, "t">): void {
    const t = this.now();
    this.inputs.push({ ...input, t });
    if (this.inputs.length > 600) this.inputs.splice(0, this.inputs.length - 600);
    this.trim(t);
  }

  mark(mark: Omit<StripMark, "t">): void {
    const t = this.now();
    this.marks.push({ ...mark, t });
    this.at = `${mark.type}:${mark.id}`;
    this.trim(t);
  }

  /**
   * The strip when the session ends now, or undefined when the player moved on in its window (a
   * step reached or a level done) or there is nothing in it.
   */
  take(session: string, playMs: number): QuitStrip | undefined {
    const t = this.now();
    this.trim(t);
    const movedOn = this.marks.some(
      (m) => m.type === "step" || (m.type === "level" && m.outcome === "done"),
    );
    if (movedOn || (this.frames.length === 0 && this.inputs.length === 0)) return undefined;
    return {
      session,
      t,
      playMs,
      ...(this.at ? { at: this.at } : {}),
      frames: this.frames.slice(),
      inputs: this.inputs.slice(),
      marks: this.marks.slice(),
    };
  }

  private trim(t: number): void {
    const since = t - STRIP_MS;
    const drop = <T extends { t: number }>(list: T[]) => {
      let i = 0;
      while (i < list.length && (list[i] as T).t < since) i++;
      if (i > 0) list.splice(0, i);
    };
    drop(this.frames);
    drop(this.inputs);
    drop(this.marks);
  }
}
