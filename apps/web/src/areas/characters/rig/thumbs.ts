import { type DrawCommand, drawBounds, RigRenderer } from "@mosim/runtime/rig";

/**
 * Still thumbnails for list tiles. One hidden WebGL canvas draws every tile in turn and hands
 * back a PNG URL, so a list of thousands never holds more than one WebGL context (browsers drop
 * the oldest past ~16). Renders queue one at a time; URLs stay in a bounded memory cache, and
 * callers that pass `persist` also keep the PNG in IndexedDB across launches.
 */

const WIDTH = 330;
const HEIGHT = 352;
/** Thumbnails kept as object URLs; the least recently used are revoked past this. */
const KEEP = 400;

/** Textures kept on the thumbnail canvas between tiles; the least recently used go past this. */
const KEEP_TEXTURES = 256;

let renderer: RigRenderer | null = null;
/** Page → the picture uploaded for it, most recently used last. */
const uploaded = new Map<string, TexImageSource>();
let queue: Promise<unknown> = Promise.resolve();
const urls = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();

function remember(key: string, url: string): string {
  urls.delete(key);
  urls.set(key, url);
  while (urls.size > KEEP) {
    const [oldest, old] = urls.entries().next().value as [string, string];
    urls.delete(oldest);
    URL.revokeObjectURL(old);
  }
  return url;
}

/** A thumbnail already made this session, if any. */
export function cachedThumb(key: string): string | null {
  const url = urls.get(key);
  if (url) remember(key, url);
  return url ?? null;
}

export interface ThumbJob {
  /** What to draw (rig space). */
  list: () => DrawCommand[] | Promise<DrawCommand[]>;
  /** Each page's picture; pages that resolve to null are left out. */
  page: (page: string) => Promise<TexImageSource | null>;
  /** Keep the PNG in IndexedDB under the key (for files that rarely change). */
  persist?: boolean;
  /** What to fit in the picture (rig space); defaults to what's drawn. */
  bounds?: { x: number; y: number; width: number; height: number };
}

/** The thumbnail for `key`, drawn once (queued behind other tiles); null if it can't be drawn. */
export function thumb(key: string, job: ThumbJob): Promise<string | null> {
  const hit = cachedThumb(key);
  if (hit) return Promise.resolve(hit);
  let p = pending.get(key);
  if (p) return p;
  p = (async () => {
    if (job.persist) {
      const stored = await idbGet(key).catch(() => null);
      if (stored) return remember(key, URL.createObjectURL(stored));
    }
    const run = queue.then(() => draw(job));
    queue = run.catch(() => null);
    const blob = await run;
    if (!blob) return null;
    if (job.persist) idbPut(key, blob).catch(() => {});
    return remember(key, URL.createObjectURL(blob));
  })().finally(() => pending.delete(key));
  pending.set(key, p);
  return p;
}

async function draw(job: ThumbJob): Promise<Blob | null> {
  // A lost context draws nothing: start over on a fresh canvas.
  if (renderer?.gl.isContextLost()) {
    renderer = null;
    uploaded.clear();
  }
  if (!renderer) {
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    renderer = new RigRenderer(canvas);
  }
  const r = renderer;
  const all = await job.list();
  const pages = [...new Set(all.flatMap((c) => (c.kind === "draw" ? [c.page] : [])))];
  const images = await Promise.all(pages.map((p) => job.page(p).catch(() => null)));
  // Tiles of one character share its pictures: upload each once, not once per tile (a big
  // character has a hundred parts, and every move tile draws them all).
  const ready = new Set<string>();
  pages.forEach((p, i) => {
    const img = images[i];
    if (!img) return;
    if (uploaded.get(p) !== img) r.setTexture(p, img);
    uploaded.delete(p);
    uploaded.set(p, img);
    ready.add(p);
  });
  for (const [p] of uploaded) {
    if (uploaded.size <= KEEP_TEXTURES) break;
    if (ready.has(p)) continue;
    r.deleteTexture(p);
    uploaded.delete(p);
  }
  const list = all.filter((c) => c.kind !== "draw" || ready.has(c.page));
  const b = job.bounds ?? drawBounds(list);
  if (!b || b.width <= 0 || b.height <= 0) return null;
  const zoom = Math.min(WIDTH / (b.width * 1.15), HEIGHT / (b.height * 1.1));
  r.render(list, { x: b.x + b.width / 2, y: b.y + b.height / 2, zoom });
  // Lost mid-draw: the picture is blank, so don't keep it.
  if (r.gl.isContextLost()) return null;
  return new Promise((resolve) => r.canvas.toBlob(resolve, "image/png"));
}

/** Loads a picture for a texture (CORS, so the canvas can be read back). */
export function pictureOf(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

const DB = "mosim-thumbs";
const STORE = "png";
let db: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return db;
}

async function idbGet(key: string): Promise<Blob | null> {
  const d = await open();
  return new Promise((resolve, reject) => {
    const req = d.transaction(STORE).objectStore(STORE).get(key);
    req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(key: string, blob: Blob): Promise<void> {
  const d = await open();
  return new Promise((resolve, reject) => {
    const tx = d.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(blob, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
