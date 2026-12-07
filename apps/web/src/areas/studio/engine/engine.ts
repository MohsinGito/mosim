import { rpc } from "@/data/core";
import type { EditDoc } from "@/generated/EditDoc";
import { fileUrl } from "@/lib/core";
import { mixClips, mixTracks } from "./audio";
import type { DeriveKind } from "./cache-data";
import { derived, wantsProxy } from "./derive";
import { lutsOf } from "./effects/luts";
import { mediaUrl } from "./media-cache";
import type { Meters } from "./mix";
import type { MixerMessage, MixerReport } from "./mixer.worklet";
import mixerUrl from "./mixer.worklet.ts?worker&url";
import { allClips, docDuration } from "./ops";
import type { EngineStats, FromWorker, SnapshotRequest, ToWorker } from "./protocol";
import { textKey } from "./protocol";
import type { ScopeKind } from "./scopes";
import EngineWorker from "./worker.ts?worker";

/*
 * The editor's handle on the playback engine (plan `studio-video`, Phase 3). It owns the canvas
 * (handed to the engine worker), the clock and the sound. While playing the clock is the audio
 * context's (what you hear); pictures follow it. With no sound to play it falls back to the
 * system clock.
 */

const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

export interface EngineOptions {
  /** Decoded-frame budget in bytes. */
  budget?: number;
  /** Force WebGL2 (tests, old GPUs). */
  prefer?: "auto" | "webgl2";
}

type Listener = () => void;

export class Engine {
  private worker: Worker;
  private doc: EditDoc | null = null;
  private loaded = new Set<string>();
  private texts = new Set<string>();
  private playing = false;
  /** Timeline time at the clock's zero. */
  private t0 = 0;
  /** Clock zero: audio-context seconds, or `performance.now()` ms without sound. */
  private at = 0;
  private audioClock = false;
  private audio: { ctx: AudioContext; node: AudioWorkletNode; out: GainNode } | null = null;
  private muted = false;
  private quality = 1;
  private snaps = new Map<number, { ok: (b: Blob) => void; fail: (e: Error) => void }>();
  private snapId = 0;
  private audioFailed = false;
  private epoch = 0;
  private raf = 0;
  private listeners = new Set<Listener>();
  private meterListeners = new Set<(m: Meters) => void>();
  /** The latest levels from the mixer (while playing, about 20 times a second). */
  meters: Meters = { tracks: {}, master: [0, 0] };
  backend = "";
  stats: EngineStats | null = null;
  problems = new Map<string, string>();
  /** Work going on that the picture waits for (making a reversed copy). */
  notes = new Map<string, string>();
  /** The last time the worker drew. */
  drawn = 0;

  constructor(
    canvas: HTMLCanvasElement,
    private project: string,
    opts: EngineOptions = {},
  ) {
    this.worker = new EngineWorker();
    this.worker.onmessage = (e: MessageEvent<FromWorker>) => this.message(e.data);
    // The benchmark and tests drive the open editor through this.
    (globalThis as { __mosimStudioEngine?: Engine }).__mosimStudioEngine = this;
    const off = canvas.transferControlToOffscreen();
    this.post(
      {
        type: "init",
        canvas: off,
        budget: opts.budget ?? 512 * 1024 * 1024,
        // `localStorage["mosim.studio.renderer"] = "webgl2"` tries the fallback on any machine.
        prefer:
          opts.prefer ??
          (globalThis.localStorage?.getItem("mosim.studio.renderer") === "webgl2"
            ? "webgl2"
            : "auto"),
      },
      [off],
    );
  }

  /** Shows color scopes in `canvas` (a fresh canvas each time; `null` stops them). */
  setScopes(canvas: HTMLCanvasElement | null, kind: ScopeKind) {
    if (!canvas) {
      this.post({ type: "scopes", canvas: null, kind });
      return;
    }
    const off = canvas.transferControlToOffscreen();
    this.post({ type: "scopes", canvas: off, kind }, [off]);
  }

  private post(m: ToWorker, transfer: Transferable[] = []) {
    this.worker.postMessage(m, transfer);
  }

  private message(m: FromWorker) {
    switch (m.type) {
      case "ready":
        this.backend = m.backend;
        break;
      case "stats":
        this.stats = m.stats;
        break;
      case "problem":
        this.problems.set(m.path, m.message);
        break;
      case "drawn":
        this.drawn = m.t;
        return;
      case "snapshot": {
        const p = this.snaps.get(m.id);
        this.snaps.delete(m.id);
        if (m.blob) p?.ok(m.blob);
        else p?.fail(new Error(m.error ?? "The picture couldn't be made."));
        return;
      }
    }
    this.emit();
  }

  /** Called when stats, problems or play state change. */
  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Runs `fn` now, after every change (a seek, play, pause) and once a frame while playing, never
   * while stopped and idle. Returns what stops it.
   */
  watch(fn: () => void): () => void {
    let raf = 0;
    const frame = () => {
      raf = 0;
      fn();
      if (this.playing) raf = requestAnimationFrame(frame);
    };
    const wake = () => {
      if (!raf) raf = requestAnimationFrame(frame);
    };
    const off = this.subscribe(wake);
    wake();
    return () => {
      off();
      cancelAnimationFrame(raf);
    };
  }

  /** Called with the mixer's levels as they come (for the meters). */
  onMeters(fn: (m: Meters) => void): () => void {
    this.meterListeners.add(fn);
    return () => this.meterListeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn();
  }

  get isPlaying() {
    return this.playing;
  }

  get duration() {
    return this.doc ? docDuration(this.doc) : 0;
  }

  /** The playhead now (µs). */
  get time(): number {
    if (!this.playing) return this.t0;
    if (this.audioClock && this.audio) {
      const ctx = this.audio.ctx;
      const heard = ctx.getOutputTimestamp().contextTime ?? ctx.currentTime;
      return this.t0 + Math.max(0, heard - this.at) * 1e6;
    }
    return this.t0 + (performance.now() - this.at) * 1000;
  }

  setDoc(doc: EditDoc) {
    this.doc = doc;
    this.post({ type: "doc", doc });
    this.sendMixClips();
    void this.loadMedia(doc);
    void this.drawTexts(doc);
    void this.loadLuts(doc);
    if (!this.playing) this.frame();
  }

  private async loadMedia(doc: EditDoc) {
    for (const c of allClips(doc)) {
      if (c.source.kind === "media" && c.reverse) void this.loadCopy(c.source.path, "reverse");
      if (c.source.kind !== "media" || this.loaded.has(c.source.path)) continue;
      const path = c.source.path;
      this.loaded.add(path);
      const url = fileUrl(this.project, path);
      if (PICTURE.test(path)) {
        this.post({ type: "image", path, url });
        continue;
      }
      try {
        const index = await rpc("studio.mediaIndex", { project: this.project, path });
        this.post({ type: "media", path, url: mediaUrl(this.project, path, index), index });
        // Big videos get a small copy for scrubbing, made in the background.
        if (wantsProxy(index)) void this.loadCopy(path, "proxy");
      } catch (e) {
        this.problems.set(path, (e as Error).message);
        this.emit();
      }
    }
  }

  /** A file's proxy or reversed copy, made first if needed (a note shows while it's made). */
  private async loadCopy(path: string, kind: DeriveKind) {
    const k = `${path}#${kind}`;
    if (this.loaded.has(k)) return;
    this.loaded.add(k);
    const name = path.split("/").pop() ?? path;
    const say = (done: number) => {
      if (kind !== "reverse") return;
      this.notes.set(k, `Reversing ${name}… ${Math.round(done * 100)}%`);
      this.emit();
    };
    const index = await derived(this.project, path, kind, say);
    this.notes.delete(k);
    if (index) {
      this.post({ type: "media", path: k, url: mediaUrl(this.project, path, index), index });
    } else {
      this.loaded.delete(k);
      if (kind === "reverse")
        this.problems.set(k, `${name} couldn't be reversed on this computer.`);
    }
    this.emit();
  }

  /** Color tables the effects read (each sent once). */
  private async loadLuts(doc: EditDoc) {
    for (const lut of await lutsOf(this.project, doc)) {
      if (this.loaded.has(`lut|${lut.key}`)) continue;
      this.loaded.add(`lut|${lut.key}`);
      this.post({ type: "lut", lut });
    }
  }

  /** Text is drawn here (the app's fonts live on this thread) and sent as a picture. */
  private async drawTexts(doc: EditDoc) {
    const h = doc.settings.height;
    for (const c of allClips(doc)) {
      if (c.source.kind !== "text") continue;
      const key = textKey(c, h);
      if (this.texts.has(key)) continue;
      this.texts.add(key);
      const bitmap = await textPicture(c.source, (p) => fileUrl(this.project, p));
      if (bitmap) this.post({ type: "text", key, bitmap }, [bitmap]);
    }
  }

  private frame() {
    this.post({ type: "frame", t: this.time, playing: this.playing });
  }

  seek(t: number) {
    const clamped = Math.max(0, Math.min(t, this.duration));
    if (this.playing) {
      this.pause();
      this.t0 = clamped;
      void this.play();
      return;
    }
    this.t0 = clamped;
    this.frame();
    this.emit();
  }

  private async ensureAudio(): Promise<boolean> {
    if (this.audio) return true;
    if (this.audioFailed || typeof AudioContext === "undefined") return false;
    try {
      const ctx = new AudioContext({ latencyHint: "interactive" });
      await ctx.audioWorklet.addModule(mixerUrl);
      const node = new AudioWorkletNode(ctx, "mosim-mixer", { outputChannelCount: [2] });
      node.port.onmessage = (e: MessageEvent<MixerReport>) => {
        if (e.data.type !== "meters") return;
        this.meters = e.data.meters;
        for (const fn of this.meterListeners) fn(e.data.meters);
      };
      const out = ctx.createGain();
      out.gain.value = this.muted ? 0 : 1;
      node.connect(out);
      out.connect(ctx.destination);
      const ch = new MessageChannel();
      node.port.postMessage({ type: "port", port: ch.port1 } satisfies MixerMessage, [ch.port1]);
      this.post({ type: "audio", port: ch.port2, rate: ctx.sampleRate }, [ch.port2]);
      this.audio = { ctx, node, out };
      this.sendMixClips();
      return true;
    } catch {
      this.audioFailed = true;
      return false;
    }
  }

  private sendMixClips() {
    if (!this.audio || !this.doc) return;
    const m: MixerMessage = {
      type: "clips",
      clips: mixClips(this.doc),
      tracks: mixTracks(this.doc),
    };
    this.audio.node.port.postMessage(m);
  }

  async play() {
    if (this.playing || !this.doc) return;
    if (this.t0 >= this.duration - 1000) this.t0 = 0;
    this.playing = true;
    this.epoch++;
    const sound = await this.ensureAudio();
    if (!this.playing) return;
    if (sound && this.audio) {
      const ctx = this.audio.ctx;
      if (ctx.state !== "running") await ctx.resume().catch(() => {});
      // Start a little ahead so the first sound is decoded in time.
      this.at = ctx.currentTime + 0.12;
      this.audioClock = ctx.state === "running";
      const m: MixerMessage = { type: "play", epoch: this.epoch, t: this.t0, at: this.at };
      this.audio.node.port.postMessage(m);
    }
    if (!this.audioClock) this.at = performance.now();
    this.post({ type: "play", epoch: this.epoch });
    this.emit();
    const loop = () => {
      if (!this.playing) return;
      const t = this.time;
      if (t >= this.duration) {
        this.pause();
        this.t0 = this.duration;
        this.frame();
        this.emit();
        return;
      }
      this.post({ type: "frame", t, playing: true });
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  }

  pause() {
    if (!this.playing) return;
    this.t0 = this.time;
    this.playing = false;
    this.audioClock = false;
    cancelAnimationFrame(this.raf);
    this.epoch++;
    this.audio?.node.port.postMessage({ type: "pause", epoch: this.epoch } satisfies MixerMessage);
    this.post({ type: "pause" });
    this.frame();
    this.emit();
  }

  get isMuted() {
    return this.muted;
  }

  /** Silences the preview (the edit's own volumes don't change). */
  setMuted(muted: boolean) {
    this.muted = muted;
    if (this.audio) this.audio.out.gain.value = muted ? 0 : 1;
    this.emit();
  }

  get previewQuality() {
    return this.quality;
  }

  /** 1 = every pixel; 0.5 = a lighter preview for slower computers. */
  setQuality(scale: number) {
    this.quality = scale;
    this.post({ type: "quality", scale });
    this.emit();
  }

  /** A still of the edit at a time (or of one clip's own picture) as an image file. */
  snapshot(r: SnapshotRequest): Promise<Blob> {
    const id = ++this.snapId;
    return new Promise((ok, fail) => {
      this.snaps.set(id, { ok, fail });
      this.post({ type: "snapshot", id, ...r });
    });
  }

  toggle() {
    if (this.playing) this.pause();
    else void this.play();
  }

  destroy() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.worker.terminate();
    void this.audio?.ctx.close();
    this.listeners.clear();
    this.meterListeners.clear();
  }
}

const FONT_FILE = /\.(ttf|otf|woff2?)$/i;
const loadedFonts = new Map<string, Promise<string>>();

/**
 * The family to draw with: a font name as is, or a game font file (`assets/fonts/pixel.ttf`)
 * loaded once under its own name.
 */
export function fontFamily(font: string, url: (path: string) => string): Promise<string> {
  if (!FONT_FILE.test(font) || typeof FontFace === "undefined") return Promise.resolve(font);
  let hit = loadedFonts.get(font);
  if (!hit) {
    const family = `mosim-${font.replace(/[^a-z0-9]+/gi, "-")}`;
    const face = new FontFace(family, `url(${JSON.stringify(url(font))})`);
    hit = face
      .load()
      .then((f) => {
        document.fonts.add(f);
        return family;
      })
      .catch(() => "Inter Variable");
    loadedFonts.set(font, hit);
  }
  return hit;
}

/** A text clip's words as a picture, with a soft shadow so it reads on any video. */
export async function textPicture(
  s: Extract<EditDoc["tracks"][number]["clips"][number]["source"], { kind: "text" }>,
  url: (path: string) => string,
): Promise<ImageBitmap | null> {
  if (typeof OffscreenCanvas === "undefined") return null;
  const family = await fontFamily(s.font, url);
  const font = `${s.bold ? 700 : 400} ${s.size}px ${JSON.stringify(family)}, "Inter Variable", Inter, sans-serif`;
  await document.fonts?.load(font).catch(() => {});
  const lines = s.text.split("\n");
  const probe = new OffscreenCanvas(1, 1).getContext("2d");
  if (!probe) return null;
  probe.font = font;
  const pad = Math.ceil(s.size * 0.25);
  const lineH = Math.ceil(s.size * 1.2);
  const w = Math.ceil(Math.max(1, ...lines.map((l) => probe.measureText(l).width))) + pad * 2;
  const h = lineH * lines.length + pad * 2;
  const canvas = new OffscreenCanvas(w, h);
  const g = canvas.getContext("2d");
  if (!g) return null;
  g.font = font;
  g.textBaseline = "middle";
  g.textAlign = s.align === "left" ? "left" : s.align === "right" ? "right" : "center";
  const x = s.align === "left" ? pad : s.align === "right" ? w - pad : w / 2;
  g.shadowColor = "rgba(0,0,0,0.55)";
  g.shadowBlur = s.size * 0.12;
  g.shadowOffsetY = s.size * 0.04;
  g.fillStyle = s.color;
  lines.forEach((l, i) => {
    g.fillText(l, x, pad + lineH * i + lineH / 2);
  });
  return createImageBitmap(canvas);
}
