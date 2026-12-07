/**
 * Screenshots and video from the running game for Studio (doc 08): Mosim's Game view asks with
 * `capture` (a picture) and `record` (start, pause, resume, stop, mark a clip; keep the replay).
 * The picture is the canvas at full size. A clip is encoded by the machine's video chip and
 * streamed to Mosim chunk by chunk (`recorder.ts`), so it's ready the moment it stops. Where the
 * page can't encode video, the canvas stream is recorded with `MediaRecorder` and sent in
 * one-second pieces instead.
 */

import type { Link } from "./link";
import { watchPageSound } from "./pageSound";
import {
  canEncode,
  DEFAULT_SETTINGS,
  type RecordHost,
  type RecordSettings,
  VideoRecorder,
} from "./recorder";

/** What an engine gives the capture: its canvas, how to grab a frame, its sound, its hooks. */
export interface CaptureHost extends RecordHost {
  /** A PNG data URL of the next drawn frame (WebGL clears its buffer after each one). */
  snapshot(): Promise<string | undefined>;
}

/** How often a clip's recorded piece is sent (ms). */
const PIECE_MS = 1000;
const FPS = 60;

/** MP4 first (plays everywhere, stores take it); WebM where the browser can't record MP4. */
const TYPES = [
  "video/mp4;codecs=avc1.640028,mp4a.40.2",
  "video/mp4;codecs=avc1,mp4a.40.2",
  "video/mp4",
  "video/webm;codecs=vp9,opus",
  "video/webm;codecs=vp8,opus",
  "video/webm",
];

function mimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  return TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
}

function base64(blob: Blob): Promise<string> {
  return blob.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
      s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
}

/** Answers Mosim's `capture` and `record` messages for this game. */
export function forwardCapture(link: Link, host: CaptureHost): void {
  watchPageSound();
  link.on("capture", async (msg) => {
    const png = await host.snapshot().catch(() => undefined);
    if (png) link.send({ type: "capture-shot", name: msg.name, png });
    else link.send({ type: "capture-failed", name: msg.name, error: "couldn't read the canvas" });
  });

  let rec: VideoRecorder | undefined;
  let starting: Promise<VideoRecorder | undefined> | undefined;
  let replay = false;
  let fallback: ReturnType<typeof legacyRecorder> | undefined;
  let pausedByMosim = false;
  /** The clip's name as Mosim gave it; scenes add to it when each scene gets its own clip. */
  let base = "";
  let offScene: (() => void) | undefined;

  const same = (a: RecordSettings, b: RecordSettings) =>
    JSON.stringify({ ...a, replaySeconds: 0 }) === JSON.stringify({ ...b, replaySeconds: 0 }) &&
    a.replaySeconds === b.replaySeconds;

  /** The running encoder with these settings, started (or restarted) when needed. */
  const encoder = async (settings: RecordSettings, name: string) => {
    if (rec && same(rec.settings, settings)) return rec;
    if (starting) await starting;
    if (rec && same(rec.settings, settings)) return rec;
    await rec?.stop();
    rec = undefined;
    const r = new VideoRecorder(link, host, settings, (error) => {
      link.send({ type: "capture-failed", name: r.recording ?? name, error });
      if (rec === r) rec = undefined;
    });
    starting = r.start().then((error) => {
      if (error) {
        tracing(`recorder: ${error}`);
        return undefined;
      }
      rec = r;
      return r;
    });
    const out = await starting;
    starting = undefined;
    return out;
  };

  const stopAll = () => {
    offScene?.();
    offScene = undefined;
    fallback?.stop();
    void rec?.stop();
    rec = undefined;
  };

  link.on("record", async (msg) => {
    const settings: RecordSettings = { ...DEFAULT_SETTINGS, ...msg.settings };
    switch (msg.action) {
      case "start": {
        base = msg.name;
        pausedByMosim = false;
        const r = canEncode() ? await encoder(settings, msg.name) : undefined;
        if (!r) {
          // No hardware encoder here: the canvas stream, the old way.
          fallback?.stop();
          fallback = legacyRecorder(link, host, msg.name);
          return;
        }
        r.resume();
        r.beginClip(msg.name);
        offScene?.();
        offScene = settings.clipPerScene
          ? host.onScene?.((scene) => {
              if (!r.recording) return;
              r.endClip();
              r.beginClip(`${base}-${scene}`);
            })
          : undefined;
        return;
      }
      case "stop":
        offScene?.();
        offScene = undefined;
        if (fallback) {
          fallback.stop();
          fallback = undefined;
          return;
        }
        rec?.endClip();
        if (!replay) stopAll();
        return;
      case "pause":
        pausedByMosim = true;
        fallback?.pause();
        if (rec?.recording) rec.pause();
        return;
      case "resume":
        pausedByMosim = false;
        if (document.hidden) return;
        fallback?.resume();
        rec?.resume();
        return;
      case "mark":
        rec?.mark(msg.label ?? "Moment");
        return;
      case "replay":
        replay = settings.replaySeconds > 0;
        if (replay) {
          if (!rec?.recording && canEncode()) await encoder(settings, msg.name);
        } else if (!rec?.recording) stopAll();
        return;
    }
  });

  // A hidden page stops drawing: nothing is recorded until it shows again.
  if (typeof document !== "undefined")
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) {
        rec?.pause();
        fallback?.pause();
      } else if (!pausedByMosim) {
        rec?.resume();
        fallback?.resume();
      }
    });
  // A reload ends the clip with what it has.
  if (typeof window !== "undefined") window.addEventListener("pagehide", stopAll);
}

function tracing(message: string): void {
  console.debug(`[mosim] ${message}`);
}

/** The `MediaRecorder` fallback: the canvas stream in one-second base64 pieces. */
function legacyRecorder(link: Link, host: CaptureHost, name: string) {
  const canvas = host.canvas();
  const type = mimeType();
  if (!canvas || !type || typeof canvas.captureStream !== "function") {
    link.send({ type: "capture-failed", name, error: "this browser can't record the game" });
    return undefined;
  }
  const stream = canvas.captureStream(FPS);
  for (const t of host.audio?.()?.getAudioTracks() ?? []) stream.addTrack(t);
  const r = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 8_000_000 });
  // Pieces go out in order: each waits for the one before it.
  let sending: Promise<void> = Promise.resolve();
  let seq = 0;
  const ext = type.startsWith("video/mp4") ? "mp4" : "webm";
  r.ondataavailable = (e) => {
    if (e.data.size === 0) return;
    const n = seq++;
    sending = sending.then(() =>
      base64(e.data).then((data) => link.send({ type: "record-piece", name, seq: n, ext, data })),
    );
  };
  r.onstop = () => {
    for (const t of stream.getVideoTracks()) t.stop();
    sending = sending.then(() => link.send({ type: "record-end", name }));
  };
  r.start(PIECE_MS);
  return {
    stop: () => {
      if (r.state !== "inactive") r.stop();
    },
    pause: () => {
      if (r.state === "recording") r.pause();
    },
    resume: () => {
      if (r.state === "paused") r.resume();
    },
  };
}
