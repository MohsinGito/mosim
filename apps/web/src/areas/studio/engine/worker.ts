import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { IndexTrackView } from "@/generated/IndexTrackView";
import { AudioFeed } from "./audio";
import {
  type Compositor,
  createCompositor,
  type DrawLayer,
  frameLayer,
  type Lut,
} from "./compositor";
import { fxFor } from "./effects/use";
import { FrameCache } from "./frames";
import { hexColor } from "./layout";
import { allClips, clipEnd } from "./ops";
import { type FromWorker, type SnapshotRequest, type ToWorker, textKey } from "./protocol";
import { type Active, activeAt, layersAt, rateAt, upcoming } from "./time";
import { canDecode, DecoderPool, VideoSource } from "./video";

/*
 * The engine worker (plan `studio-video`, Phase 3): decodes video with the machine's video chip,
 * keeps decoded frames in a budgeted cache, composites each frame on the GPU into the editor's
 * canvas, and feeds the sound mixer. The UI thread only sends the time and the edit.
 */

const scope = self as unknown as {
  postMessage(m: FromWorker): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
  requestAnimationFrame?: (cb: () => void) => number;
};

/** How far ahead playback keeps decoded (µs of source). */
const AHEAD = 300_000;

let compositor: Compositor | null = null;
let canvas: OffscreenCanvas | null = null;
/** Preview pixels per edit pixel (1 = full quality). */
let scale = 1;
/** Draws stills off screen (WebGL2, so the picture can be read back at once). */
let stills: { canvas: OffscreenCanvas; compositor: Compositor } | null = null;
let doc: EditDoc | null = null;
let cache = new FrameCache<VideoFrame>(512 * 1024 * 1024);
const pool = new DecoderPool();
/**
 * Video files by path, with their index. A file's proxy and reversed copy come as
 * `<path>#proxy` and `<path>#reverse`.
 */
const files = new Map<
  string,
  { url: string; track: IndexTrackView; duration: number; error?: string }
>();
/** When the playhead last jumped while paused: scrubbing uses proxies until it rests. */
let scrubbedAt = 0;
const SCRUB_REST = 250;
/** One decoder per clip on screen (two clips of one file play two places of it at once). */
const decoders = new Map<string, VideoSource>();
const images = new Map<string, ImageBitmap | "loading" | "failed">();
const texts = new Map<string, ImageBitmap>();
/** Color tables by file. */
const luts = new Map<string, Lut>();
const feed = new AudioFeed();
const reported = new Set<string>();

let wantT = 0;
let playing = false;
let scheduled = false;
let lastDrawn: number | null = null;
let missing = false;

// Stats over the last half second.
let frames = 0;
let dropped = 0;
let drawTotal = 0;
let since = performance.now();

function problem(path: string, message: string) {
  if (reported.has(path)) return;
  reported.add(path);
  scope.postMessage({ type: "problem", path, message });
}

function schedule() {
  if (scheduled) return;
  scheduled = true;
  const run = () => {
    scheduled = false;
    render();
  };
  if (scope.requestAnimationFrame) scope.requestAnimationFrame(run);
  else setTimeout(run, 0);
}

/** A frame arrived: redraw if the screen is waiting for it. */
const onFrame = () => {
  if (missing && !playing) schedule();
};

/**
 * Which file a clip's picture comes from and the time in it for source time `t` (the original
 * file's time): a reversed clip reads its reversed copy, and scrubbing reads a proxy when there
 * is one.
 */
function where(clip: EditClip, t: number): { key: string; t: number } | undefined {
  if (clip.source.kind !== "media") return undefined;
  const path = clip.source.path;
  if (clip.reverse) {
    const r = files.get(`${path}#reverse`);
    return r ? { key: `${path}#reverse`, t: Math.max(0, r.duration - t - 1) } : undefined;
  }
  if (!playing && performance.now() - scrubbedAt < SCRUB_REST && files.has(`${path}#proxy`)) {
    return { key: `${path}#proxy`, t };
  }
  return { key: path, t };
}

/** The source time a clip shows first (to warm its decoder). */
const firstShown = (c: EditClip) => (c.reverse ? c.out - 1 : c.in);

function source(clip: EditClip, key: string): VideoSource | undefined {
  const f = files.get(key);
  if (!f) return undefined;
  if (f.error) {
    problem(key.split("#")[0] as string, f.error);
    return undefined;
  }
  const id = `${clip.id}|${key}`;
  let s = decoders.get(id);
  if (!s) {
    s = new VideoSource(key, f.url, f.track, cache, onFrame);
    decoders.set(id, s);
  }
  if (s.error) {
    problem(key.split("#")[0] as string, s.error);
    return undefined;
  }
  if (!s.open) pool.admit(decoders.values(), s);
  return s;
}

function imageOf(path: string, url: string) {
  images.set(path, "loading");
  fetch(url)
    .then((r) => (r.ok ? r.blob() : Promise.reject(new Error(String(r.status)))))
    .then((b) => createImageBitmap(b))
    .then((bmp) => {
      images.set(path, bmp);
      schedule();
    })
    .catch(() => {
      images.set(path, "failed");
      problem(path, "This picture couldn't be loaded.");
    });
}

function layerFor(a: Active, d: EditDoc): DrawLayer | null {
  const c = a.clip;
  const local = Math.max(0, a.local);
  const fx = fxFor(c, local);
  const look = {
    transform: a.transform,
    look: a.look,
    fade: a.fade,
    effects: fx.effects,
    time: local / 1e6,
  };
  const lut = fx.lutFile ? luts.get(fx.lutFile) : undefined;
  const whole = frameLayer(a, d.settings.width, d.settings.height, look, lut);
  if (whole) return whole;
  const src = c.source;
  if (src.kind !== "media" && src.kind !== "text" && src.kind !== "color") return null;
  if (src.kind === "color") {
    return {
      picture: null,
      w: d.settings.width,
      h: d.settings.height,
      fit: true,
      look,
      tint: hexColor(src.color),
      lut,
    };
  }
  if (src.kind === "text") {
    const bmp = texts.get(textKey(c, d.settings.height));
    if (!bmp) return null;
    return { picture: bmp, w: bmp.width, h: bmp.height, fit: false, look, tint: [1, 1, 1, 1], lut };
  }
  const img = images.get(src.path);
  if (img instanceof ImageBitmap) {
    return { picture: img, w: img.width, h: img.height, fit: true, look, tint: [1, 1, 1, 1], lut };
  }
  const at = where(c, a.source);
  const s = at && source(c, at.key);
  if (!s || !at) {
    if (img === undefined && !files.has(at?.key ?? src.path)) missing = true;
    return null;
  }
  const rate = rateAt(c, Math.max(0, a.local));
  const exact = s.want(at.t, playing ? AHEAD * Math.max(rate, 0.05) : 0, playing);
  const hit = cache.at(at.key, at.t);
  // Something to show while the right frame decodes: the nearest one there is.
  const frame = exact && hit ? hit.frame : (hit?.frame ?? cache.near(at.key, at.t));
  if (!exact) missing = true;
  if (!frame) return null;
  return {
    picture: frame,
    w: frame.displayWidth,
    h: frame.displayHeight,
    fit: true,
    look,
    tint: [1, 1, 1, 1],
    lut,
    blendWith:
      exact && hit && c.blend && rate < 0.99 ? blendFrame(s, at.key, at.t, hit.pts) : undefined,
  };
}

/** The frame after `pts` and how far `t` is toward it (smooth slow motion), once decoded. */
function blendFrame(s: VideoSource, key: string, t: number, pts: number) {
  const next = pts + s.step;
  // Playing decodes ahead anyway; paused, a frame that's there already is used.
  if (playing) s.want(next, AHEAD, true);
  const hit = cache.at(key, next + 1);
  if (!hit || hit.pts <= pts) return undefined;
  return { picture: hit.frame, weight: Math.max(0, Math.min(1, (t - pts) / (hit.pts - pts))) };
}

/**
 * While playing, frames behind the playhead go (memory stays flat however long the clip): per
 * file, everything before the earliest time a playing layer shows, except where a clip about to
 * start begins.
 */
function behind(active: readonly Active[], warm: readonly EditClip[]) {
  const earliest = new Map<string, number>();
  for (const a of active) {
    const at = where(a.clip, a.source);
    if (!at) continue;
    earliest.set(at.key, Math.min(earliest.get(at.key) ?? Number.POSITIVE_INFINITY, at.t));
  }
  for (const [path, from] of earliest) {
    const starts = warm
      .map((c) => where(c, firstShown(c)))
      .filter((w) => w?.key === path)
      .map((w) => w?.t ?? 0);
    const cut = from - 100_000;
    cache.dropWhere(path, (pts) => pts < cut && !starts.some((s) => pts >= s && pts <= s + AHEAD));
  }
}

function render() {
  if (!compositor || !doc || !canvas) return;
  const d = doc;
  const t = wantT;
  const start = performance.now();
  missing = false;
  const active = layersAt(d, t);
  const layers: DrawLayer[] = [];
  for (const a of active) {
    const l = layerFor(a, d);
    if (l) layers.push(l);
  }
  // Warm the decoders of clips about to start.
  const warm = upcoming(d, t, playing ? 1_000_000 : 0);
  for (const c of warm) {
    const at = where(c, firstShown(c));
    if (at) source(c, at.key)?.want(at.t, 0, true);
  }
  if (playing) {
    feed.tick(d, t);
    behind(active, warm);
  }
  // Paused and the picture isn't there yet: keep the last one up rather than flash a gap.
  if (missing && !playing && lastDrawn !== null && layers.length < active.length) return;
  compositor.draw(layers);
  // A frame only counts once the clock moves (not while sound is still starting).
  if (playing && t !== lastDrawn) {
    frames++;
    if (missing) dropped++;
  }
  lastDrawn = t;
  drawTotal += performance.now() - start;
  scope.postMessage({ type: "drawn", t });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The layers for a still, once every picture in it is decoded (waits up to 4 s). */
async function stillLayers(d: EditDoc, r: SnapshotRequest): Promise<DrawLayer[]> {
  for (let tries = 0; ; tries++) {
    missing = false;
    let actives: Active[];
    if (r.clip) {
      const ti = d.tracks.findIndex((t) => t.clips.some((c) => c.id === r.clip));
      const clip = d.tracks[ti]?.clips.find((c) => c.id === r.clip);
      if (!clip) throw new Error("That clip isn't in the edit anymore.");
      const plain = { ...clip, effects: [], keyframes: {} };
      const a = activeAt(plain, ti, Math.max(clip.start, Math.min(r.t, clipEnd(clip) - 1)));
      a.transform = {
        ...a.transform,
        x: 0,
        y: 0,
        scale: 1,
        rotate: 0,
        opacity: 1,
        flipX: false,
        flipY: false,
      };
      a.transform.crop = { left: 0, top: 0, right: 0, bottom: 0 };
      a.look = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };
      a.fade = 1;
      actives = [a];
    } else actives = layersAt(d, r.t);
    const layers: DrawLayer[] = [];
    for (const a of actives) {
      const l = layerFor(a, d);
      if (l) layers.push(l);
    }
    if (!missing && layers.length === actives.length) return layers;
    if (tries > 130) throw new Error("The picture didn't load in time.");
    await sleep(30);
  }
}

async function snapshot(r: SnapshotRequest): Promise<Blob> {
  const d = doc;
  if (!d) throw new Error("The edit isn't open.");
  const layers = await stillLayers(d, r);
  if (!stills) {
    const c = new OffscreenCanvas(16, 16);
    const comp = await createCompositor(c, "webgl2", (msg) => problem(`fx|${msg}`, msg));
    if (!comp) throw new Error("This computer can't draw the picture.");
    stills = { canvas: c, compositor: comp };
  }
  // One clip: its own size. The whole frame: the edit's size.
  const one = r.clip ? layers[0] : undefined;
  const w = one ? one.w : d.settings.width;
  const h = one ? one.h : d.settings.height;
  const k = Math.min(1, (r.maxWidth ?? w) / w);
  stills.compositor.resize(w, h, k);
  stills.compositor.draw(one ? [{ ...one, fit: true }] : layers);
  return stills.canvas.convertToBlob({
    type: r.format ?? "image/png",
    ...(r.format === "image/jpeg" ? { quality: 0.85 } : {}),
  });
}

function stats() {
  const now = performance.now();
  const secs = (now - since) / 1000;
  const open = [...decoders.values()].filter((s) => s.open);
  scope.postMessage({
    type: "stats",
    stats: {
      backend: compositor?.backend ?? "none",
      fps: playing ? Math.round(frames / secs) : 0,
      dropped,
      decodeQueue: open.reduce((n, s) => n + s.queue, 0),
      decoders: open.length,
      cacheMb: Math.round(cache.bytes / (1024 * 1024)),
      drawMs: frames ? Math.round((drawTotal / Math.max(1, frames)) * 100) / 100 : 0,
      waiting: missing,
    },
  });
  frames = 0;
  drawTotal = 0;
  since = now;
  pool.sweep(decoders.values());
}

function setDoc(next: EditDoc) {
  const before = doc;
  doc = next;
  if (
    canvas &&
    compositor &&
    (before?.settings.width !== next.settings.width ||
      before?.settings.height !== next.settings.height)
  ) {
    compositor.resize(next.settings.width, next.settings.height, scale);
  }
  // Close the decoders of clips that are gone.
  const ids = new Set(allClips(next).map((c) => c.id));
  for (const [id, s] of decoders) {
    if (!ids.has(id.split("|")[0] as string)) {
      s.close();
      decoders.delete(id);
    }
  }
  // Drop text pictures no clip uses any more.
  const keys = new Set<string>();
  for (const c of allClips(next)) {
    if (c.source.kind === "text") keys.add(textKey(c, next.settings.height));
  }
  for (const [k, bmp] of texts) {
    if (!keys.has(k)) {
      compositor?.forget(bmp);
      bmp.close();
      texts.delete(k);
    }
  }
  schedule();
}

scope.onmessage = (e) => {
  const m = e.data;
  switch (m.type) {
    case "init":
      canvas = m.canvas;
      cache = new FrameCache<VideoFrame>(m.budget);
      void createCompositor(m.canvas, m.prefer ?? "auto", (msg) => problem(`fx|${msg}`, msg)).then(
        (c) => {
          compositor = c;
          if (c && doc) c.resize(doc.settings.width, doc.settings.height, scale);
          scope.postMessage({ type: "ready", backend: c?.backend ?? "none" });
          if (!c) problem("", "This computer can't draw the video (no WebGPU or WebGL2).");
          schedule();
        },
      );
      setInterval(stats, 500);
      return;
    case "doc":
      setDoc(m.doc);
      return;
    case "media": {
      const video = m.index.tracks.find((t) => t.kind === "video" && t.pts.length);
      const sound = m.index.tracks.find((t) => t.kind === "audio" && t.pts.length);
      if (video && !files.has(m.path)) {
        const f: { url: string; track: IndexTrackView; duration: number; error?: string } = {
          url: m.url,
          track: video,
          duration: m.index.duration,
        };
        files.set(m.path, f);
        void canDecode(video).then((ok) => {
          if (!ok) f.error = "This video's format can't play on this computer.";
          schedule();
        });
      }
      if (sound) feed.addFile(m.path, { url: m.url, track: sound });
      schedule();
      return;
    }
    case "image":
      if (!images.has(m.path)) imageOf(m.path, m.url);
      return;
    case "scopes": {
      const ok = compositor?.scopes?.(m.canvas, m.kind) ?? false;
      if (m.canvas && !ok)
        problem("scopes", "Scopes need WebGPU, which this computer doesn't have.");
      lastDrawn = null;
      schedule();
      return;
    }
    case "lut":
      luts.set(m.lut.key, m.lut);
      schedule();
      return;
    case "text":
      texts.get(m.key)?.close();
      texts.set(m.key, m.bitmap);
      schedule();
      return;
    case "frame":
      if (!m.playing && m.t !== wantT) {
        scrubbedAt = performance.now();
        // Once the playhead rests, the full-quality frame replaces the proxy's.
        setTimeout(schedule, SCRUB_REST + 10);
      }
      wantT = m.t;
      playing = m.playing;
      schedule();
      return;
    case "audio":
      feed.connect(m.port, m.rate);
      return;
    case "play":
      playing = true;
      feed.start(m.epoch);
      return;
    case "pause":
      playing = false;
      feed.stop();
      schedule();
      return;
    case "quality":
      scale = m.scale;
      if (compositor && doc) compositor.resize(doc.settings.width, doc.settings.height, scale);
      lastDrawn = null;
      schedule();
      return;
    case "snapshot": {
      const { id } = m;
      snapshot(m).then(
        (blob) => scope.postMessage({ type: "snapshot", id, blob }),
        (e: Error) => scope.postMessage({ type: "snapshot", id, error: e.message }),
      );
      return;
    }
  }
};
