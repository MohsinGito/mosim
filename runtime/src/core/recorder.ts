/**
 * Records the game for Studio with the machine's video chip (WebCodecs): each drawn frame is
 * encoded as H.264, the game's sound as AAC (Opus where AAC can't be made), and every encoded
 * chunk goes to Mosim as a binary link frame. Mosim writes them straight into an MP4, so a clip
 * is ready the moment it stops. Nothing is base64-encoded and nothing waits for the end.
 *
 * One encoder runs while a clip records, or all the time when "Always keep the last…" is on
 * (Mosim keeps the replay). A clip starts on a key frame; key frames come every second.
 */

import type { Link } from "./link";
import type { Retention, RetentionEvent } from "./retention";

/** Recording settings Mosim sends with `record` (Studio's recording settings). */
export interface RecordSettings {
  size: "game" | "720p" | "1080p" | "1440p" | "4k";
  fps: number;
  quality: "light" | "good" | "best" | "editing";
  hideGameUi: boolean;
  hideDebug: boolean;
  showTaps: boolean;
  neverDrop: boolean;
  gameSound: boolean;
  replaySeconds: number;
  clipPerScene: boolean;
  autoMarks: boolean;
}

export const DEFAULT_SETTINGS: RecordSettings = {
  size: "game",
  fps: 60,
  quality: "good",
  hideGameUi: false,
  hideDebug: true,
  showTaps: false,
  neverDrop: false,
  gameSound: true,
  replaySeconds: 0,
  clipPerScene: false,
  autoMarks: true,
};

/** What an engine lets the recorder do. Everything but `canvas` is optional. */
export interface RecordHost {
  canvas(): HTMLCanvasElement | undefined;
  audio?: () => MediaStream | undefined;
  /** Calls `cb` right after each drawn frame (same task, so WebGL's picture is still there). */
  onFrame?: (cb: () => void) => () => void;
  /** Holds the game loop (`true`) or lets it run again: "never drop a frame". */
  hold?: (on: boolean) => void;
  /** Hides debug drawing and/or the game's UI; returns how to show them again. */
  clean?: (what: { debug: boolean; ui: boolean }) => () => void;
  /** Where the hero is in the picture, 0–1 each way (for reframing to other shapes later). */
  focus?: () => [number, number] | undefined;
  /** Calls `cb` with the scene's name when the game changes scene. */
  onScene?: (cb: (scene: string) => void) => () => void;
  /** Calls `cb` with a label for each big moment the game reports (level done, boss hit…). */
  onMoment?: (cb: (label: string) => void) => () => void;
}

/** Bits per second for 1080p60 by quality; scaled by pixels and frame rate. */
const BITRATE: Record<RecordSettings["quality"], number> = {
  light: 6_000_000,
  good: 12_000_000,
  best: 20_000_000,
  editing: 60_000_000,
};
const HEIGHT: Record<Exclude<RecordSettings["size"], "game">, number> = {
  "720p": 720,
  "1080p": 1080,
  "1440p": 1440,
  "4k": 2160,
};
const HEADER = 16;
/** Frames waiting in the encoder before one is skipped (or the game held). */
const MAX_QUEUE = 3;
const FOCUS_FLUSH_MS = 500;

/** Whether this page can record with WebCodecs. */
export function canEncode(): boolean {
  return typeof VideoEncoder !== "undefined" && typeof VideoFrame !== "undefined";
}

/** The size to record at: the game's own, or the chosen height at the game's shape. Even sides. */
export function recordSize(
  canvas: { width: number; height: number },
  size: RecordSettings["size"],
): { width: number; height: number } {
  const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);
  if (size === "game") return { width: even(canvas.width), height: even(canvas.height) };
  const h = HEIGHT[size];
  // The short side gets the chosen size (a tall game at 1080p is 1080 wide).
  const tall = canvas.height > canvas.width;
  const scale = h / (tall ? canvas.width : canvas.height);
  return { width: even(canvas.width * scale), height: even(canvas.height * scale) };
}

/** Bits per second for a size, frame rate and quality. */
export function bitrate(w: number, h: number, fps: number, q: RecordSettings["quality"]): number {
  return Math.round(BITRATE[q] * ((w * h) / (1920 * 1080)) * Math.max(0.6, fps / 60));
}

/** The binary link frame for one encoded chunk (see `crates/media/src/chunk.rs`). */
export function chunkFrame(
  track: number,
  key: boolean,
  ts: number,
  dur: number,
  data: Uint8Array,
): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(HEADER + data.byteLength);
  const v = new DataView(out.buffer);
  out[0] = 0x4d;
  out[1] = track;
  out[2] = key ? 1 : 0;
  v.setBigInt64(4, BigInt(Math.round(ts)), true);
  v.setUint32(12, Math.max(0, Math.round(dur)), true);
  out.set(data, HEADER);
  return out;
}

interface Track {
  kind: "video" | "audio";
  codec: string;
  width?: number;
  height?: number;
  sampleRate?: number;
  channels?: number;
  description?: number[];
}

/** One running encoder: video, maybe sound, and the clip (if any) it's feeding. */
export class VideoRecorder {
  private video: VideoEncoder | undefined;
  private audio: AudioEncoder | undefined;
  private tracks: Track[] = [];
  /** Chunks made before every track's config was known (the first few). */
  private early: Uint8Array<ArrayBuffer>[] = [];
  private configured = false;
  private width = 0;
  private height = 0;
  private scaler: OffscreenCanvas | undefined;
  private frames = 0;
  /** Recording clock (µs): play time while this encoder runs, without pauses. */
  private startedAt = 0;
  private pausedAt: number | null = null;
  private pausedMs = 0;
  private lastFrameAt = -Infinity;
  private needKey = true;
  private lastKey = -Infinity;
  private holding = false;
  private clip: string | undefined;
  private focus: number[][] = [];
  private focusTimer: ReturnType<typeof setTimeout> | undefined;
  private offs: Array<() => void> = [];
  private reader: ReadableStreamDefaultReader<AudioData> | undefined;
  private audioAnchor: { clock: number; data: number } | undefined;
  private taps: Array<{ x: number; y: number; at: number }> = [];
  private stopped = false;

  constructor(
    private readonly link: Link,
    private readonly host: RecordHost,
    readonly settings: RecordSettings,
    private readonly onError: (error: string) => void,
  ) {}

  /** Starts encoding. Fails (with a reason) when the page can't encode this game. */
  async start(): Promise<string | undefined> {
    const canvas = this.host.canvas();
    if (!canvas) return "the game has no canvas";
    if (!canEncode()) return "this browser can't encode video";
    const { width, height } = recordSize(canvas, this.settings.size);
    this.width = width;
    this.height = height;
    const fps = this.settings.fps;
    const config: VideoEncoderConfig = {
      // High profile, level 5.1: up to 4K.
      codec: "avc1.640033",
      width,
      height,
      bitrate: bitrate(width, height, fps, this.settings.quality),
      framerate: fps,
      latencyMode: "realtime",
      hardwareAcceleration: "prefer-hardware",
      avc: { format: "avc" },
    };
    const support = await VideoEncoder.isConfigSupported(config).catch(() => undefined);
    if (!support?.supported) return "this machine can't encode H.264 at this size";
    this.video = new VideoEncoder({
      output: (chunk, meta) => this.videoOut(chunk, meta),
      error: (e) => this.fail(`video encoder: ${e.message}`),
    });
    this.video.configure(config);
    this.tracks.push({ kind: "video", codec: config.codec, width, height });
    if (this.settings.gameSound) await this.startAudio();
    this.startedAt = performance.now();
    if (this.host.onFrame) this.offs.push(this.host.onFrame(() => this.frame()));
    else this.offs.push(this.pump());
    const clean = this.host.clean?.({
      debug: this.settings.hideDebug,
      ui: this.settings.hideGameUi,
    });
    if (clean) this.offs.push(clean);
    if (this.settings.autoMarks && this.host.onMoment)
      this.offs.push(this.host.onMoment((label) => this.mark(label, true)));
    if (this.settings.showTaps) this.offs.push(this.watchTaps(canvas));
    return undefined;
  }

  /** Where the clip is now, µs, on the same clock as its frames. */
  stamp(): number {
    return this.settings.neverDrop ? (this.frames * 1_000_000) / this.settings.fps : this.now();
  }

  /** The recording clock now, µs. */
  now(): number {
    const t = this.pausedAt ?? performance.now();
    return (t - this.startedAt - this.pausedMs) * 1000;
  }

  /** Starts a clip (named by Mosim) on the next frame, a key frame. */
  beginClip(name: string): void {
    this.clip = name;
    this.needKey = true;
    this.focus = [];
    // Before the encoder has told its config, the clip starts with it (see `out`).
    if (this.configured) this.link.send({ type: "rec-clip", name });
  }

  endClip(): void {
    if (!this.clip) return;
    this.flushFocus();
    this.clip = undefined;
    // Everything encoded so far goes first: the end follows the last chunk.
    void this.flush().then(() => this.link.send({ type: "rec-end" }));
  }

  get recording(): string | undefined {
    return this.clip;
  }

  pause(): void {
    if (this.pausedAt === null) this.pausedAt = performance.now();
    this.audioAnchor = undefined;
  }

  resume(): void {
    if (this.pausedAt === null) return;
    this.pausedMs += performance.now() - this.pausedAt;
    this.pausedAt = null;
    this.needKey = true;
  }

  get paused(): boolean {
    return this.pausedAt !== null;
  }

  mark(label: string, auto = false): void {
    if (!this.clip) return;
    this.link.send({ type: "rec-mark", ts: Math.round(this.stamp()), label, auto });
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    for (const off of this.offs.splice(0)) off();
    this.hold(false);
    await this.reader?.cancel().catch(() => {});
    this.endClip();
    await this.flush();
    this.video?.close();
    if (this.audio?.state !== "closed") this.audio?.close();
    this.link.send({ type: "rec-stop" });
  }

  private async flush(): Promise<void> {
    await Promise.all([
      this.video?.state === "configured" ? this.video.flush().catch(() => {}) : undefined,
      this.audio?.state === "configured" ? this.audio.flush().catch(() => {}) : undefined,
    ]);
  }

  private fail(error: string): void {
    this.onError(error);
    void this.stop();
  }

  /** One drawn frame: encode it if it's time for one. */
  private frame(): void {
    const video = this.video;
    if (!video || this.stopped || this.paused || video.state !== "configured") return;
    const canvas = this.host.canvas();
    if (!canvas) return;
    const fps = this.settings.fps;
    const never = this.settings.neverDrop;
    const nowMs = performance.now();
    // Real-time: no more frames than the chosen rate.
    if (!never && nowMs - this.lastFrameAt < 1000 / fps - 2) return;
    if (video.encodeQueueSize > MAX_QUEUE) {
      if (!never) return;
      // Never drop a frame: hold the game until the encoder catches up.
      this.hold(true);
      video.addEventListener("dequeue", () => this.hold(false), { once: true });
    }
    this.lastFrameAt = nowMs;
    // Never-drop clips are timed by frame count, so they play smoothly at normal speed.
    const ts = this.stamp();
    const source = this.picture(canvas);
    let frame: VideoFrame;
    try {
      frame = new VideoFrame(source, { timestamp: Math.round(ts), duration: 1_000_000 / fps });
    } catch {
      return;
    }
    const key = this.needKey || ts - this.lastKey >= 1_000_000;
    if (key) {
      this.lastKey = ts;
      this.needKey = false;
    }
    video.encode(frame, { keyFrame: key });
    frame.close();
    this.frames++;
    if (this.clip) this.trackFocus(ts);
  }

  /** The canvas, or a scaled copy (with taps drawn) when the size differs or taps show. */
  private picture(canvas: HTMLCanvasElement): CanvasImageSource {
    const scaled = canvas.width !== this.width || canvas.height !== this.height;
    if (!scaled && this.taps.length === 0) return canvas;
    this.scaler ??= new OffscreenCanvas(this.width, this.height);
    const g = this.scaler.getContext("2d");
    if (!g) return canvas;
    g.drawImage(canvas, 0, 0, this.width, this.height);
    const now = performance.now();
    this.taps = this.taps.filter((t) => now - t.at < 400);
    for (const t of this.taps) {
      const k = (now - t.at) / 400;
      g.beginPath();
      g.arc(t.x * this.width, t.y * this.height, (0.02 + 0.02 * k) * this.height, 0, Math.PI * 2);
      g.fillStyle = `rgba(255,255,255,${0.45 * (1 - k)})`;
      g.fill();
    }
    return this.scaler;
  }

  /** Without a per-frame hook: a frame each animation frame (the canvas as last shown). */
  private pump(): () => void {
    let on = true;
    const tick = () => {
      if (!on) return;
      this.frame();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
    return () => {
      on = false;
    };
  }

  private hold(on: boolean): void {
    if (this.holding === on) return;
    this.holding = on;
    this.host.hold?.(on);
  }

  private trackFocus(ts: number): void {
    const f = this.host.focus?.();
    if (!f) return;
    this.focus.push([Math.round(ts), f[0], f[1]]);
    this.focusTimer ??= setTimeout(() => this.flushFocus(), FOCUS_FLUSH_MS);
  }

  private flushFocus(): void {
    if (this.focusTimer) clearTimeout(this.focusTimer);
    this.focusTimer = undefined;
    if (this.focus.length === 0) return;
    this.link.send({ type: "rec-focus", points: this.focus });
    this.focus = [];
  }

  private watchTaps(canvas: HTMLCanvasElement): () => void {
    const down = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      this.taps.push({
        x: (e.clientX - r.left) / r.width,
        y: (e.clientY - r.top) / r.height,
        at: performance.now(),
      });
    };
    canvas.addEventListener("pointerdown", down);
    return () => canvas.removeEventListener("pointerdown", down);
  }

  private async startAudio(): Promise<void> {
    const track = this.host.audio?.()?.getAudioTracks()[0];
    const Processor = (globalThis as { MediaStreamTrackProcessor?: TrackProcessor })
      .MediaStreamTrackProcessor;
    if (!track || !Processor || typeof AudioEncoder === "undefined") return;
    const s = track.getSettings();
    const sampleRate = s.sampleRate ?? 48_000;
    const channels = Math.min(2, s.channelCount ?? 2);
    let config: AudioEncoderConfig = {
      codec: "mp4a.40.2",
      sampleRate,
      numberOfChannels: channels,
      bitrate: 192_000,
    };
    if (!(await AudioEncoder.isConfigSupported(config).catch(() => undefined))?.supported)
      config = { codec: "opus", sampleRate: 48_000, numberOfChannels: channels, bitrate: 160_000 };
    if (!(await AudioEncoder.isConfigSupported(config).catch(() => undefined))?.supported) return;
    const index = this.tracks.length;
    this.audio = new AudioEncoder({
      output: (chunk, meta) => this.audioOut(index, chunk, meta),
      error: (e) => this.fail(`sound encoder: ${e.message}`),
    });
    this.audio.configure(config);
    this.tracks.push({ kind: "audio", codec: config.codec, sampleRate, channels });
    const reader = new Processor({ track: track.clone() }).readable.getReader();
    this.reader = reader;
    void (async () => {
      for (;;) {
        const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
        if (done || !value) return;
        this.audioIn(value);
      }
    })();
  }

  /** Sound on the recording clock: re-timed after each pause, dropped while paused. */
  private audioIn(data: AudioData): void {
    const audio = this.audio;
    if (!audio || this.paused || this.stopped || audio.state !== "configured") {
      data.close();
      return;
    }
    this.audioAnchor ??= { clock: this.now(), data: data.timestamp };
    const ts = this.audioAnchor.clock + (data.timestamp - this.audioAnchor.data);
    const format = data.format ?? "f32-planar";
    const size = data.allocationSize({ planeIndex: 0 });
    const planar = format.endsWith("-planar");
    const planes = planar ? data.numberOfChannels : 1;
    const buf = new Uint8Array(size * planes);
    for (let p = 0; p < planes; p++)
      data.copyTo(buf.subarray(p * size, (p + 1) * size), { planeIndex: p });
    const timed = new AudioData({
      format,
      sampleRate: data.sampleRate,
      numberOfFrames: data.numberOfFrames,
      numberOfChannels: data.numberOfChannels,
      timestamp: Math.round(ts),
      data: buf,
    });
    data.close();
    audio.encode(timed);
    timed.close();
  }

  private videoOut(chunk: EncodedVideoChunk, meta?: EncodedVideoChunkMetadata): void {
    const d = meta?.decoderConfig?.description;
    const video = this.tracks[0];
    if (d && video && !video.description) video.description = bytes(d);
    this.out(0, chunk);
  }

  private audioOut(
    track: number,
    chunk: EncodedAudioChunk,
    meta?: EncodedAudioChunkMetadata,
  ): void {
    const t = this.tracks[track];
    const d = meta?.decoderConfig?.description;
    if (t && !t.description) t.description = d ? bytes(d) : [];
    this.out(track, chunk);
  }

  private out(track: number, chunk: EncodedVideoChunk | EncodedAudioChunk): void {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const frame = chunkFrame(
      track,
      chunk.type === "key",
      chunk.timestamp,
      chunk.duration ?? 0,
      data,
    );
    if (this.configured) {
      this.link.sendBinary(frame);
      return;
    }
    this.early.push(frame);
    // Every track has told its config: Mosim can start the file.
    if (this.tracks.every((t) => t.description !== undefined)) {
      this.configured = true;
      this.link.send({
        type: "rec-config",
        tracks: this.tracks,
        replaySeconds: this.settings.replaySeconds,
      });
      if (this.clip) this.link.send({ type: "rec-clip", name: this.clip });
      for (const f of this.early.splice(0)) this.link.sendBinary(f);
    }
  }
}

function bytes(d: AllowSharedBufferSource): number[] {
  if (ArrayBuffer.isView(d))
    return Array.from(new Uint8Array(d.buffer, d.byteOffset, d.byteLength));
  return Array.from(new Uint8Array(d));
}

/** Chromium's track reader (not in TypeScript's DOM types yet). */
type TrackProcessor = new (init: {
  track: MediaStreamTrack;
}) => { readable: ReadableStream<AudioData> };

/** A marked moment for a game event: levels done or failed, steps reached. */
export function momentLabel(e: RetentionEvent): string | undefined {
  if (e.type === "level" && e.id && e.outcome === "done") return `${e.id} done`;
  if (e.type === "level" && e.id && e.outcome === "fail") return `${e.id} failed`;
  if (e.type === "step" && e.id) return e.id;
  return undefined;
}

/** `onMoment` from the game's own retention events. */
export function retentionMoments(
  retention: Retention,
): (cb: (label: string) => void) => () => void {
  return (cb) =>
    retention.onEvents((_player, events) => {
      for (const e of events) {
        const label = momentLabel(e);
        if (label) cb(label);
      }
    });
}
