import { rpc } from "@/data/core";
import type { MediaAnalysis } from "@/generated/MediaAnalysis";
import type { MediaIndexView } from "@/generated/MediaIndexView";
import { coreUrls, fileUrl } from "@/lib/core";
import type { ThumbMeta, Thumbs } from "./cache-data";
import { type Peaks, parsePeaks } from "./cache-data";
import type { ThumbReply, ThumbRequest } from "./thumbs.worker";
import ThumbsWorker from "./thumbs.worker.ts?worker";

const PICTURE = /\.(png|jpe?g|webp|gif)$/i;

/*
 * What the core works out once per media file (sound analysis, waveform peaks) and what the
 * editor makes once with the video chip (thumbnail strips), all kept in the app's media cache by
 * content key and fetched as bytes. Everything here is asked for once per session and shared.
 */

/** A file in the media cache. */
export function cacheUrl(key: string, name: string): string {
  const q = coreUrls.token ? `?token=${encodeURIComponent(coreUrls.token)}` : "";
  return `${coreUrls.http}/studio-cache/${key}/${name}${q}`;
}

/** Where a file's encoded samples are read from: the file, or its decoded copy in the cache. */
export function mediaUrl(project: string, path: string, index: MediaIndexView): string {
  if (!index.cached) return fileUrl(project, path);
  const [key = "", name = ""] = index.cached.split("/");
  return cacheUrl(key, name);
}

type Listener = () => void;
const listeners = new Set<Listener>();
/** Called when anything new arrives (the timeline redraws). */
export function onMediaCache(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
const changed = () => {
  for (const fn of listeners) fn();
};

const analyses = new Map<string, Promise<MediaAnalysis | null>>();
const peaks = new Map<string, Peaks | null>();
const thumbs = new Map<string, Thumbs | null>();
const started = new Set<string>();

/** A file's sound analysis (beats, loudness, cache key); `null` while unknown or failed. */
export function analysis(project: string, path: string): Promise<MediaAnalysis | null> {
  const k = `${project}|${path}`;
  let p = analyses.get(k);
  if (!p) {
    p = rpc("studio.mediaAnalysis", { project, path }).catch(() => null);
    analyses.set(k, p);
    void p.then(changed);
  }
  return p;
}

/** The same, if it has arrived. */
const ready = new Map<string, MediaAnalysis | null>();
export function analysisNow(project: string, path: string): MediaAnalysis | null | undefined {
  const k = `${project}|${path}`;
  if (!ready.has(k) && !started.has(`a|${k}`)) {
    started.add(`a|${k}`);
    void analysis(project, path).then((a) => {
      ready.set(k, a);
      changed();
    });
  }
  return ready.get(k);
}

/** A file's waveform peaks, if they've arrived (asked for the first time they're wanted). */
export function peaksNow(project: string, path: string): Peaks | null | undefined {
  const a = analysisNow(project, path);
  if (!a?.sound) return a === null || a?.sound === false ? null : undefined;
  if (!peaks.has(a.key) && !started.has(`p|${a.key}`)) {
    started.add(`p|${a.key}`);
    void fetch(cacheUrl(a.key, "peaks.bin"))
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .then((b) => {
        peaks.set(a.key, b ? parsePeaks(b) : null);
        changed();
      })
      .catch(() => peaks.set(a.key, null));
  }
  return peaks.get(a.key);
}

let thumbWorker: Worker | null = null;
let thumbSeq = 0;
const thumbWaiting = new Map<number, (r: ThumbReply) => void>();

/** Makes a strip in the thumbnail worker (key frames only, decoded by the video chip). */
async function makeThumbs(
  project: string,
  path: string,
): Promise<{ jpg: Blob; meta: ThumbMeta } | null> {
  if (PICTURE.test(path) || typeof VideoDecoder === "undefined") return null;
  const index = await rpc("studio.mediaIndex", { project, path });
  const track = index.tracks.find((t) => t.kind === "video");
  if (!track) return null;
  if (!thumbWorker) {
    thumbWorker = new ThumbsWorker();
    thumbWorker.onmessage = (e: MessageEvent<ThumbReply>) => {
      thumbWaiting.get(e.data.id)?.(e.data);
      thumbWaiting.delete(e.data.id);
    };
  }
  const id = ++thumbSeq;
  const reply = await new Promise<ThumbReply>((resolve) => {
    thumbWaiting.set(id, resolve);
    const req: ThumbRequest = { id, url: fileUrl(project, path), track, duration: index.duration };
    thumbWorker?.postMessage(req);
  });
  return reply.jpg && reply.meta ? { jpg: reply.jpg, meta: reply.meta } : null;
}

async function loadThumbs(project: string, path: string, key: string): Promise<Thumbs | null> {
  const get = async () => {
    const [m, j] = await Promise.all([
      fetch(cacheUrl(key, "thumbs.json")),
      fetch(cacheUrl(key, "thumbs.jpg")),
    ]);
    if (!m.ok || !j.ok) return null;
    return { meta: (await m.json()) as ThumbMeta, jpg: await j.blob() };
  };
  let got = await get().catch(() => null);
  if (!got) {
    got = await makeThumbs(project, path).catch(() => null);
    if (got) {
      // Kept for next time; a failed save only costs remaking it.
      void fetch(cacheUrl(key, "thumbs.jpg"), { method: "PUT", body: got.jpg }).catch(() => {});
      void fetch(cacheUrl(key, "thumbs.json"), {
        method: "PUT",
        body: JSON.stringify(got.meta),
      }).catch(() => {});
    }
  }
  if (!got || got.meta.times.length === 0) return null;
  return { ...got.meta, image: await createImageBitmap(got.jpg) };
}

/** A video's thumbnail strip, if it has arrived (made or fetched the first time it's wanted). */
export function thumbsNow(project: string, path: string): Thumbs | null | undefined {
  const a = analysisNow(project, path);
  if (!a) return a;
  if (!thumbs.has(a.key) && !started.has(`t|${a.key}`)) {
    started.add(`t|${a.key}`);
    void loadThumbs(project, path, a.key)
      .then((t) => {
        thumbs.set(a.key, t);
        changed();
      })
      .catch(() => thumbs.set(a.key, null));
  }
  return thumbs.get(a.key);
}

export { type Peaks, peakLevel, type ThumbMeta, type Thumbs, tileAt } from "./cache-data";
