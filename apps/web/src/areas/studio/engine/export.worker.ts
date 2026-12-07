import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { ExportJob } from "@/generated/ExportJob";
import type { ExportTrack } from "@/generated/ExportTrack";
import type { IndexTrackView } from "@/generated/IndexTrackView";
import type { LoudnessView } from "@/generated/LoudnessView";
import type { SoundFile } from "./audio";
import {
  type Compositor,
  createCompositor,
  type DrawLayer,
  frameLayer,
  type Lut,
} from "./compositor";
import { fxFor } from "./effects/use";
import { avcCodec, bytesOf, chunkFrame, dbToGain, evenGain, interleave } from "./encode";
import type {
  ExportInput,
  ExportMedia,
  FromExport,
  PreviewRequest,
  ToExport,
} from "./export-protocol";
import { FrameCache } from "./frames";
import { hexColor } from "./layout";
import { Limiter } from "./mix";
import { OfflineMix } from "./offline";
import { textKey } from "./protocol";
import { type FocusPath, parseFocus, reframe, type Size } from "./reframe";
import { type Active, layersAt, rateAt, upcoming } from "./time";
import { canDecode, DecoderPool, VideoSource } from "./video";

/*
 * The export worker (plan `studio-video`, Phase 5). Renders an edit offline, frame by frame
 * (not in real time): composites each frame on the GPU, encodes it with the machine's video
 * chip (`VideoEncoder`), mixes and encodes the sound (`AudioEncoder`), and streams the encoded
 * chunks to the core as binary, which writes the MP4. Before that, the whole mix is measured once
 * (in the core) so it can be evened to the destination's loudness. Also draws the stills the
 * export screen shows for each shape.
 */

const scope = self as unknown as {
  postMessage(m: FromExport, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToExport>) => void) | null;
};

/** Decoded ahead of the frame being drawn (µs of source). */
const AHEAD = 400_000;
/** Bytes sent to the core per request. */
const BATCH = 2 * 1024 * 1024;
/** Sound frames mixed at a time. */
const SOUND_STEP = 4800;
/** How long one frame may wait for its pictures before the export gives up (ms). */
const FRAME_WAIT = 20_000;
/** Peak ceiling after evening the loudness: −1 dB. */
const CEILING = dbToGain(-1);

class Cancelled extends Error {}

let cache = new FrameCache<VideoFrame>(384 * 1024 * 1024);
const pool = new DecoderPool(6);
/** Videos by path; a reversed copy comes as `<path>#reverse`. */
const videos = new Map<
  string,
  { url: string; track: IndexTrackView; duration: number; error?: string }
>();
const sounds = new Map<string, SoundFile>();
const sizes = new Map<string, Size>();
const images = new Map<string, ImageBitmap>();
const focus = new Map<string, FocusPath>();
const texts = new Map<string, ImageBitmap>();
/** Color tables by file. */
const luts = new Map<string, Lut>();
const decoders = new Map<string, VideoSource>();
let wake: (() => void) | null = null;
let cancelled = false;

let calls = 0;
const waiting = new Map<number, { ok: (v: unknown) => void; fail: (e: Error) => void }>();

/** Asks the editor's thread to call the core (it holds the connection). */
function call<T>(method: string, params: unknown): Promise<T> {
  const id = ++calls;
  return new Promise<T>((ok, fail) => {
    waiting.set(id, { ok: ok as (v: unknown) => void, fail });
    scope.postMessage({ type: "rpc", id, method, params });
  });
}

const onFrame = () => {
  const w = wake;
  wake = null;
  w?.();
};

function nextFrame(ms: number): Promise<void> {
  return new Promise((r) => {
    const timer = setTimeout(() => {
      wake = null;
      r();
    }, ms);
    wake = () => {
      clearTimeout(timer);
      r();
    };
  });
}

/** Loads what the edit uses (once per file). */
async function load(
  media: readonly ExportMedia[],
  textList: ExportInput["texts"],
  lutList: ExportInput["luts"] = [],
) {
  for (const l of lutList) luts.set(l.key, l);
  for (const t of textList) {
    texts.get(t.key)?.close();
    texts.set(t.key, t.bitmap);
  }
  await Promise.all(
    media.map(async (m) => {
      if (m.picture) {
        if (images.has(m.path)) return;
        const r = await fetch(m.url);
        if (!r.ok) throw new Error(`${m.path} couldn't be loaded.`);
        const bmp = await createImageBitmap(await r.blob());
        images.set(m.path, bmp);
        sizes.set(m.path, { w: bmp.width, h: bmp.height });
        return;
      }
      if (!m.index) return;
      const video = m.index.tracks.find((t) => t.kind === "video" && t.pts.length);
      const sound = m.index.tracks.find((t) => t.kind === "audio" && t.pts.length);
      if (video && !videos.has(m.path)) {
        const f: { url: string; track: IndexTrackView; duration: number; error?: string } = {
          url: m.url,
          track: video,
          duration: m.index.duration,
        };
        if (!(await canDecode(video)))
          f.error = `${m.path}: this video can't play on this computer.`;
        videos.set(m.path, f);
        sizes.set(m.path, { w: video.width, h: video.height });
      }
      if (sound) sounds.set(m.path, { url: m.url, track: sound });
      if (m.focusUrl && !focus.has(m.path)) {
        const r = await fetch(m.focusUrl).catch(() => null);
        if (r?.ok) focus.set(m.path, parseFocus(await r.arrayBuffer()));
      }
    }),
  );
}

/** The file a clip's picture comes from and the time in it (a reversed clip reads its copy). */
function where(clip: EditClip, t: number): { key: string; t: number } | null {
  if (clip.source.kind !== "media") return null;
  if (!clip.reverse) return { key: clip.source.path, t };
  const key = `${clip.source.path}#reverse`;
  const r = videos.get(key);
  if (!r) throw new Error(`${clip.source.path}: its reversed copy isn't made yet.`);
  return { key, t: Math.max(0, r.duration - t - 1) };
}

const firstShown = (c: EditClip) => (c.reverse ? c.out - 1 : c.in);

function source(clip: EditClip, key: string): VideoSource | null {
  const f = videos.get(key);
  if (!f) return null;
  if (f.error) throw new Error(f.error);
  const id = `${clip.id}|${key}`;
  let s = decoders.get(id);
  if (!s) {
    s = new VideoSource(key, f.url, f.track, cache, onFrame);
    decoders.set(id, s);
  }
  if (s.error) throw new Error(s.error);
  if (!s.open) pool.admit(decoders.values(), s);
  return s;
}

/** One layer, or `null` while its picture isn't decoded yet. */
function layer(a: Active, d: EditDoc, textHeight: number, playing: boolean): DrawLayer | null {
  const c = a.clip;
  const fx = fxFor(c, Math.max(0, a.local));
  const look = {
    transform: a.transform,
    look: a.look,
    fade: a.fade,
    effects: fx.effects,
    time: Math.max(0, a.local) / 1e6,
  };
  const lut = fx.lutFile ? luts.get(fx.lutFile) : undefined;
  const white = [1, 1, 1, 1] as const;
  const whole = frameLayer(a, d.settings.width, d.settings.height, look, lut);
  if (whole) return whole;
  const src = c.source;
  if (src.kind !== "media" && src.kind !== "text" && src.kind !== "color") {
    throw new Error("A clip of a kind this editor can't draw.");
  }
  if (src.kind === "color") {
    const tint = hexColor(src.color);
    return { picture: null, w: d.settings.width, h: d.settings.height, fit: true, look, tint, lut };
  }
  if (src.kind === "text") {
    const bmp = texts.get(textKey(c, textHeight));
    if (!bmp) throw new Error("A title couldn't be drawn.");
    return { picture: bmp, w: bmp.width, h: bmp.height, fit: false, look, tint: white, lut };
  }
  const img = images.get(src.path);
  if (img) return { picture: img, w: img.width, h: img.height, fit: true, look, tint: white, lut };
  const at = where(c, a.source);
  const s = at && source(c, at.key);
  if (!s || !at) throw new Error(`${src.path} isn't loaded.`);
  const rate = rateAt(c, Math.max(0, a.local));
  if (!s.want(at.t, playing ? AHEAD * Math.max(rate, 0.05) : 0, playing)) return null;
  const hit = cache.at(at.key, at.t);
  if (!hit) return null;
  const f = hit.frame;
  // Smooth slow motion: wait for the next frame too (unless the file has none after this).
  let blendWith: DrawLayer["blendWith"];
  if (c.blend && rate < 0.99) {
    const next = hit.pts + s.step;
    const last = videos.get(at.key)?.duration ?? 0;
    if (next < last - 1) {
      if (!s.want(next, AHEAD, true)) return null;
      const nh = cache.at(at.key, next + 1);
      if (!nh || nh.pts <= hit.pts) return null;
      blendWith = {
        picture: nh.frame,
        weight: Math.max(0, Math.min(1, (at.t - hit.pts) / (nh.pts - hit.pts))),
      };
    }
  }
  return {
    picture: f,
    w: f.displayWidth,
    h: f.displayHeight,
    fit: true,
    look,
    tint: white,
    lut,
    blendWith,
  };
}

/** Every layer at `t`, once each picture is decoded. */
async function layersReady(
  d: EditDoc,
  t: number,
  textHeight: number,
  playing: boolean,
): Promise<{ layers: DrawLayer[]; active: Active[] }> {
  const start = performance.now();
  for (;;) {
    if (cancelled) throw new Cancelled();
    const active = layersAt(d, t);
    const layers: DrawLayer[] = [];
    let missing = false;
    for (const a of active) {
      const l = layer(a, d, textHeight, playing);
      if (l) layers.push(l);
      else missing = true;
    }
    if (playing) {
      for (const c of upcoming(d, t, 1_000_000)) {
        const at = where(c, firstShown(c));
        if (at) source(c, at.key)?.want(at.t, 0, true);
      }
    }
    if (!missing) return { layers, active };
    if (performance.now() - start > FRAME_WAIT) {
      throw new Error("A clip's video stopped decoding.");
    }
    await nextFrame(50);
  }
}

/** Frames behind every clip drawn now go (memory stays flat however long the edit). */
function dropBehind(active: readonly Active[], d: EditDoc, t: number) {
  const earliest = new Map<string, number>();
  for (const a of active) {
    const at = where(a.clip, a.source);
    if (!at) continue;
    earliest.set(at.key, Math.min(earliest.get(at.key) ?? Number.POSITIVE_INFINITY, at.t));
  }
  const warm = upcoming(d, t, 1_000_000);
  for (const [path, from] of earliest) {
    const starts = warm
      .map((c) => where(c, firstShown(c)))
      .filter((w) => w?.key === path)
      .map((w) => w?.t ?? 0);
    cache.dropWhere(
      path,
      (pts) => pts < from - 50_000 && !starts.some((s) => pts >= s && pts <= s + AHEAD),
    );
  }
}

function reset() {
  for (const s of decoders.values()) s.destroy();
  decoders.clear();
  cache.clear();
}

let stillCanvas: { canvas: OffscreenCanvas; compositor: Compositor } | null = null;

async function preview(r: PreviewRequest): Promise<Blob> {
  await load(r.media, r.texts, r.luts);
  const d = reframe(r.doc, r.output, sizes, focus);
  const { layers } = await layersReady(d, r.t, r.textHeight, false);
  if (!stillCanvas) {
    const canvas = new OffscreenCanvas(16, 16);
    const compositor = await createCompositor(canvas, "webgl2");
    if (!compositor) throw new Error("This computer can't draw the picture.");
    stillCanvas = { canvas, compositor };
  }
  const { width: w, height: h } = d.settings;
  stillCanvas.compositor.resize(w, h, Math.min(1, r.maxWidth / w));
  stillCanvas.compositor.draw(layers);
  return stillCanvas.canvas.convertToBlob({ type: "image/jpeg", quality: 0.82 });
}

/** Sends encoded chunks to the core in batches, in order, one request at a time. */
class Sender {
  private parts: Uint8Array[] = [];
  private bytes = 0;
  private inflight: Promise<void> = Promise.resolve();
  private failed: Error | null = null;

  constructor(private url: (q: Record<string, string>) => string) {}

  push(frame: Uint8Array) {
    this.parts.push(frame);
    this.bytes += frame.length;
  }

  get full() {
    return this.bytes >= BATCH;
  }

  /** Sends what's waiting (after the request before it). */
  async send(done: number) {
    if (this.failed) throw this.failed;
    if (!this.parts.length) return;
    const body = new Blob(this.parts as BlobPart[]);
    this.parts = [];
    this.bytes = 0;
    // One request in flight at most: wait for the one before, then start this one.
    await this.inflight;
    if (this.failed) throw this.failed;
    this.inflight = fetch(this.url({ done: done.toFixed(4) }), {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body,
    }).then(async (r) => {
      if (!r.ok) this.failed = new Error((await r.text()) || `The core said ${r.status}.`);
    });
  }

  async drain() {
    await this.inflight;
    if (this.failed) throw this.failed;
  }
}

async function videoEncoderConfig(w: number, h: number, fps: number, bitrate: number) {
  const base: VideoEncoderConfig = {
    codec: avcCodec(w, h, fps),
    width: w,
    height: h,
    bitrate,
    framerate: fps,
    avc: { format: "avc" },
    latencyMode: "quality",
    bitrateMode: "variable",
  };
  for (const cfg of [{ ...base, hardwareAcceleration: "prefer-hardware" as const }, base]) {
    const ok = await VideoEncoder.isConfigSupported(cfg).catch(() => null);
    if (ok?.supported) return cfg;
  }
  throw new Error(`This computer can't encode ${w}×${h} video at ${fps} fps.`);
}

async function audioEncoderConfig(rate: number, bitrate: number) {
  const aac: AudioEncoderConfig = {
    codec: "mp4a.40.2",
    sampleRate: rate,
    numberOfChannels: 2,
    bitrate,
  };
  const opus: AudioEncoderConfig = {
    codec: "opus",
    sampleRate: 48_000,
    numberOfChannels: 2,
    bitrate: Math.min(bitrate, 256_000),
  };
  for (const cfg of [aac, opus]) {
    const ok = await AudioEncoder.isConfigSupported(cfg).catch(() => null);
    if (ok?.supported) return cfg;
  }
  throw new Error("This computer can't encode sound.");
}

async function render(m: Extract<ToExport, { type: "render" }>) {
  const job: ExportJob = m.job;
  const o = job.output;
  const progress = (done: number) => scope.postMessage({ type: "progress", job: job.id, done });
  const q = (path: string, extra: Record<string, string>) => {
    const p = new URLSearchParams(extra);
    if (m.token) p.set("token", m.token);
    return `${m.base}/studio-export/${encodeURIComponent(m.project)}/${encodeURIComponent(job.id)}${path}?${p}`;
  };
  await load(m.media, m.texts, m.luts);
  const d = reframe(m.doc, o, sizes, focus);
  const length = o.lengthUs;
  const fps = o.fps;
  const frames = Math.max(1, Math.round((length * fps) / 1e6));
  const rate = o.sampleRate;

  // 1. Measure the whole mix (in the core), to even it to the destination's loudness.
  const audioConfig = await audioEncoderConfig(rate, o.audioBitrate);
  const mixRate = audioConfig.sampleRate;
  let gain = 1;
  const measure = o.loudness !== null;
  if (measure) {
    const mix = new OfflineMix(d, sounds, mixRate);
    const parts: Blob[] = [];
    const total = Math.round((length * mixRate) / 1e6);
    try {
      for (let at = 0; at < total; at += SOUND_STEP * 10) {
        if (cancelled) throw new Cancelled();
        const [l, r] = await mix.next(Math.min(SOUND_STEP * 10, total - at));
        parts.push(new Blob([interleave(l, r) as BlobPart]));
        progress((0.1 * at) / total);
      }
    } finally {
      mix.close();
    }
    const res = await fetch(q("/loudness", { rate: String(mixRate), channels: "2" }), {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream" },
      body: new Blob(parts),
    });
    if (!res.ok) throw new Error((await res.text()) || "The sound couldn't be measured.");
    const l = (await res.json()) as LoudnessView;
    gain = dbToGain(evenGain(l.integrated, o.loudness));
  }
  const base = measure ? 0.1 : 0;
  const share = 1 - base;

  // 2. Encoders, and the core's file once both say how they're set up.
  const sender = new Sender((extra) => q("", extra));
  const tracks: (ExportTrack | null)[] = [null, null];
  let started = false;
  const held: Uint8Array[] = [];
  let encodeError: Error | null = null;
  const fail = (e: DOMException) => {
    encodeError = new Error(`The encoder stopped: ${e.message}`);
  };
  const out = (track: 0 | 1, chunk: EncodedVideoChunk | EncodedAudioChunk) => {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const f = chunkFrame(track, chunk.type === "key", chunk.timestamp, chunk.duration ?? 0, data);
    if (started) sender.push(f);
    else held.push(f);
  };
  const W = d.settings.width;
  const H = d.settings.height;
  const videoConfig = await videoEncoderConfig(W, H, fps, o.videoBitrate);
  const venc = new VideoEncoder({
    output: (chunk, meta) => {
      const c = meta?.decoderConfig;
      if (c && !tracks[0]) {
        tracks[0] = {
          kind: "video",
          codec: c.codec,
          width: W,
          height: H,
          sampleRate: 0,
          channels: 0,
          description: bytesOf(c.description),
        };
      }
      out(0, chunk);
    },
    error: fail,
  });
  venc.configure(videoConfig);
  const aenc = new AudioEncoder({
    output: (chunk, meta) => {
      const c = meta?.decoderConfig;
      if (c && !tracks[1]) {
        tracks[1] = {
          kind: "audio",
          codec: c.codec || audioConfig.codec,
          width: 0,
          height: 0,
          sampleRate: c.sampleRate || mixRate,
          channels: c.numberOfChannels || 2,
          description: bytesOf(c.description),
        };
      }
      out(1, chunk);
    },
    error: fail,
  });
  aenc.configure(audioConfig);

  const flush = async (done: number, force: boolean) => {
    if (encodeError) throw encodeError;
    if (!started && tracks[0] && tracks[1]) {
      await call("studio.exportTracks", {
        project: m.project,
        job: job.id,
        tracks: tracks as ExportTrack[],
      });
      started = true;
      for (const f of held.splice(0)) sender.push(f);
    }
    if (started && (force || sender.full)) await sender.send(done);
  };

  // 3. Every frame, with the sound up to it.
  const canvas = new OffscreenCanvas(W, H);
  const comp = await createCompositor(canvas, "webgl2");
  if (!comp) throw new Error("This computer can't draw the video (no WebGL2).");
  comp.resize(W, H, 1);
  const mix = new OfflineMix(d, sounds, mixRate);
  const limiter = new Limiter(CEILING, mixRate);
  const soundTotal = Math.round((length * mixRate) / 1e6);
  let soundAt = 0;
  const soundUpTo = async (until: number) => {
    while (soundAt < Math.min(until, soundTotal)) {
      const n = Math.min(SOUND_STEP, soundTotal - soundAt);
      const [l, r] = await mix.next(n);
      limiter.run(l, r, gain);
      const planes = new Float32Array(n * 2);
      planes.set(l, 0);
      planes.set(r, n);
      const data = new AudioData({
        format: "f32-planar",
        sampleRate: mixRate,
        numberOfFrames: n,
        numberOfChannels: 2,
        timestamp: Math.round((soundAt / mixRate) * 1e6),
        data: planes,
      });
      aenc.encode(data);
      data.close();
      soundAt += n;
    }
  };
  const gop = Math.max(1, Math.round(fps / 2));
  try {
    for (let i = 0; i < frames; i++) {
      if (cancelled) throw new Cancelled();
      const t = Math.round((i * 1e6) / fps);
      await soundUpTo(Math.round(((i + 1) / fps) * mixRate));
      const { layers, active } = await layersReady(d, t, m.textHeight, true);
      comp.draw(layers);
      const frame = new VideoFrame(canvas, { timestamp: t, duration: Math.round(1e6 / fps) });
      venc.encode(frame, { keyFrame: i % gop === 0 });
      frame.close();
      dropBehind(active, d, t);
      while (venc.encodeQueueSize > 8 && !encodeError) {
        await new Promise<void>((r) => venc.addEventListener("dequeue", () => r(), { once: true }));
      }
      const done = base + share * ((i + 1) / frames);
      await flush(done, false);
      if (i % 10 === 0) progress(done);
      if (i % 30 === 0) pool.sweep(decoders.values());
    }
    await soundUpTo(soundTotal);
    await venc.flush();
    await aenc.flush();
    if (!started && !(tracks[0] && tracks[1])) throw new Error("The encoders didn't start.");
    await flush(1, true);
    await sender.drain();
  } finally {
    mix.close();
    if (venc.state !== "closed") venc.close();
    if (aenc.state !== "closed") aenc.close();
    comp.destroy();
    reset();
  }
  progress(1);
  await call("studio.exportFinish", { project: m.project, job: job.id });
}

scope.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case "render":
      cancelled = false;
      cache = new FrameCache<VideoFrame>(384 * 1024 * 1024);
      render(m).then(
        () => scope.postMessage({ type: "done", job: m.job.id }),
        (err: Error) =>
          scope.postMessage({
            type: "failed",
            job: m.job.id,
            cancelled: err instanceof Cancelled,
            error: err.message,
          }),
      );
      return;
    case "cancel":
      cancelled = true;
      onFrame();
      return;
    case "preview": {
      const { id } = m;
      cancelled = false;
      preview(m).then(
        (blob) => scope.postMessage({ type: "preview", id, blob }),
        (err: Error) => scope.postMessage({ type: "preview", id, error: err.message }),
      );
      return;
    }
    case "reply": {
      const w = waiting.get(m.id);
      waiting.delete(m.id);
      if (m.error) w?.fail(new Error(m.error));
      else w?.ok(m.result);
      return;
    }
  }
};
