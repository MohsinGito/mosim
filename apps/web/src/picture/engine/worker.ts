/// <reference lib="webworker" />

import interUrl from "@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url";
import {
  type Compositor,
  createCompositor,
  type DrawLayer,
} from "@/areas/studio/engine/compositor";
import { hexColor, type LayerLook } from "@/areas/studio/engine/layout";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import { invert, layerMatrix, type Mat, srcUrl, TILE, type Urls } from "../doc";
import { filtersFx } from "../filters";
import { drawShape, drawText } from "./draw";
import {
  allAlpha,
  alphaBounds,
  blobHash,
  hexOf,
  keyBackground,
  outline,
  regionAt,
  threshold,
} from "./pixels";
import type {
  BrushSettings,
  FromWorker,
  Mode,
  Reply,
  Request,
  SelectOp,
  Stats,
  StrokeKind,
  StrokePoint,
  TileChange,
  TileSet,
  ToWorker,
} from "./protocol";

/*
 * The picture editor's worker: it holds every layer's pixels, draws the canvas with the shared
 * compositor (WebGPU, else WebGL2) on the editor's canvas, paints strokes, keeps the selection
 * and renders exports. The UI thread only draws UI.
 */

type Scope = DedicatedWorkerGlobalScope & {
  requestAnimationFrame?: (cb: () => void) => number;
};
const scope = self as unknown as Scope;

type Canvas2D = OffscreenCanvasRenderingContext2D;
type Rect = { x: number; y: number; w: number; h: number };

const post = (m: FromWorker, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

let view: Compositor | null = null;
let viewSize = "";
let viewScale = 1;
let flat: { canvas: OffscreenCanvas; comp: Compositor; nearest: boolean } | null = null;
let doc: PicDoc | null = null;
let urls: Urls = { blob: "", files: {}, shots: {}, fonts: {} };
/** The view isn't drawn while another size or version is swapped in for an export. */
let holding = false;
let started = performance.now();
let openMs: number | null = null;
let pending = 0;
/** Goes up with every change to what's drawn (for the flattened copy's cache). */
let version = 0;
const latencies: number[] = [];
let inputTimes: number[] = [];
/** Canvases drawn on since the compositors last read them. */
const dirtyView = new Set<OffscreenCanvas>();
const dirtyFlat = new Set<OffscreenCanvas>();

function canvas(w: number, h: number): OffscreenCanvas {
  return new OffscreenCanvas(Math.max(1, Math.round(w)), Math.max(1, Math.round(h)));
}

function ctx(c: OffscreenCanvas): Canvas2D {
  const x = c.getContext("2d", { willReadFrequently: false }) as Canvas2D | null;
  if (!x) throw new Error("no 2D canvas");
  return x;
}

function touched(c: OffscreenCanvas) {
  dirtyView.add(c);
  dirtyFlat.add(c);
  version++;
}

// ---- Layers' pixels ------------------------------------------------------------------------------

interface Res {
  /** What the layer shows: a picture, the game's render, words or a shape drawn. */
  pic?: ImageBitmap | OffscreenCanvas;
  picKey?: string;
  pixels?: OffscreenCanvas;
  loaded: Map<string, string>;
  mask?: OffscreenCanvas;
  maskLoaded: Map<string, string>;
  /** An adjustment layer's mask over the whole canvas. */
  frameMask?: OffscreenCanvas;
  frameKey?: string;
  maskRev: number;
}

const res = new Map<string, Res>();
const bitmaps = new Map<string, Promise<ImageBitmap>>();

function decode(url: string): Promise<ImageBitmap> {
  return fetch(url)
    .then((r) => {
      if (!r.ok) throw new Error(`couldn't load a picture (${r.status})`);
      return r.blob();
    })
    .then((b) => createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }));
}

/** A picture layer's source, decoded once. */
function fetchBitmap(url: string): Promise<ImageBitmap> {
  let p = bitmaps.get(url);
  if (!p) {
    p = decode(url);
    bitmaps.set(url, p);
    p.catch(() => bitmaps.delete(url));
  }
  return p;
}

function track<T>(p: Promise<T>): Promise<T> {
  pending++;
  return p.finally(() => {
    pending--;
    schedule();
  });
}

function forget(c: ImageBitmap | OffscreenCanvas | undefined) {
  if (!c) return;
  view?.forget(c);
  flat?.comp.forget(c);
}

/** Loads the tiles that differ from what's drawn into `target`; `blank` fills a missing one. */
function syncTiles(
  target: OffscreenCanvas,
  want: Partial<Record<string, string>>,
  loaded: Map<string, string>,
  blank: "clear" | "white",
  onDone: () => void,
) {
  const keys = new Set([...Object.keys(want), ...loaded.keys()]);
  const x = ctx(target);
  for (const k of keys) {
    const hash = want[k] ?? null;
    if ((loaded.get(k) ?? null) === hash) continue;
    const [c, r] = k.split(",").map(Number) as [number, number];
    const at = [c * TILE, r * TILE] as const;
    const fill = () => {
      x.clearRect(at[0], at[1], TILE, TILE);
      if (blank === "white") {
        x.fillStyle = "#fff";
        x.fillRect(at[0], at[1], TILE, TILE);
      }
    };
    if (!hash) {
      fill();
      loaded.delete(k);
      touched(target);
      onDone();
      continue;
    }
    loaded.set(k, hash);
    void track(
      decode(urls.blob.replace("HASH", hash)).then((bmp) => {
        if (loaded.get(k) !== hash) {
          bmp.close();
          return;
        }
        x.clearRect(at[0], at[1], TILE, TILE);
        x.drawImage(bmp, at[0], at[1]);
        bmp.close();
        touched(target);
        onDone();
      }),
    ).catch((e) => post({ t: "error", message: (e as Error).message }));
  }
}

// ---- Words, shapes and the game's renders --------------------------------------------------------

const FONT_FILE = /\.(ttf|otf|woff2?)$/i;
const families = new Map<string, Promise<string>>();
const fontSet = (scope as unknown as { fonts?: FontFaceSet }).fonts;

/** The family to draw a font with: the app's font and game font files are loaded once. */
function family(font: string): Promise<string> {
  const known = families.get(font);
  if (known) return known;
  let p: Promise<string>;
  if (typeof FontFace === "undefined" || !fontSet) p = Promise.resolve(font);
  else if (font === "Inter Variable") {
    p = new FontFace("Inter Variable", `url(${JSON.stringify(interUrl)})`, { weight: "100 900" })
      .load()
      .then((f) => {
        fontSet.add(f);
        return font;
      })
      .catch(() => font);
  } else if (FONT_FILE.test(font)) {
    const url = urls.fonts[font];
    const name = `mosim-${font.replace(/[^a-z0-9]+/gi, "-")}`;
    p = !url
      ? Promise.resolve("Inter Variable")
      : new FontFace(name, `url(${JSON.stringify(url)})`)
          .load()
          .then((f) => {
            fontSet.add(f);
            return name;
          })
          .catch(() => family("Inter Variable"));
  } else p = Promise.resolve(font);
  families.set(font, p);
  return p;
}

/** Drawn words and shapes by what they are, so swapping sizes back and forth draws once. */
const drawn = new Map<string, OffscreenCanvas>();
function keepDrawn(key: string, c: OffscreenCanvas) {
  drawn.delete(key);
  drawn.set(key, c);
  while (drawn.size > 48) {
    const first = drawn.keys().next().value as string;
    drawn.delete(first);
  }
}

/** How many times its size a drawn layer is drawn at (sharp when made bigger, within reason). */
function drawScale(l: PicLayer): number {
  const k = Math.max(1, Math.abs(l.transform.scaleX), Math.abs(l.transform.scaleY));
  return Math.min(k, 4, 8192 / Math.max(l.width, l.height));
}

function syncDrawn(l: PicLayer, r: Res) {
  const s = l.source;
  if (s.kind === "game") {
    const url = urls.shots[s.shot];
    const key = `game|${url ?? ""}`;
    if (r.picKey === key) return;
    r.picKey = key;
    if (!url) {
      forget(r.pic);
      delete r.pic;
      return;
    }
    void track(
      fetchBitmap(url).then((bmp) => {
        if (r.picKey !== key) return;
        forget(r.pic);
        r.pic = bmp;
        version++;
      }),
    ).catch((e) => post({ t: "error", message: (e as Error).message }));
    return;
  }
  if (s.kind !== "text" && s.kind !== "shape") return;
  const scale = drawScale(l);
  const key = JSON.stringify([s, l.width, l.height, Math.round(scale * 100) / 100]);
  if (r.picKey === key) return;
  r.picKey = key;
  const hit = drawn.get(key);
  if (hit) {
    forget(r.pic);
    r.pic = hit;
    keepDrawn(key, hit);
    touched(hit);
    return;
  }
  const make =
    s.kind === "shape"
      ? Promise.resolve(drawShape(s, l.width, l.height, scale))
      : family(s.font).then((f) => drawText(s, l.width, l.height, scale, f));
  void track(
    make.then((c) => {
      keepDrawn(key, c);
      if (r.picKey !== key) return;
      forget(r.pic);
      r.pic = c;
      touched(c);
    }),
  ).catch((e) => post({ t: "error", message: (e as Error).message }));
}

function sync(next: PicDoc, quiet = false) {
  const ids = new Set(next.layers.map((l) => l.id));
  for (const [id, r] of res) {
    if (ids.has(id)) continue;
    forget(r.pixels);
    forget(r.mask);
    forget(r.frameMask);
    res.delete(id);
  }
  const sizeChanged = doc && (doc.width !== next.width || doc.height !== next.height);
  if (sizeChanged && !quiet) setSelection(null);
  doc = next;
  version++;
  for (const l of next.layers) {
    let r = res.get(l.id);
    if (!r) {
      r = { loaded: new Map(), maskLoaded: new Map(), maskRev: 0 };
      res.set(l.id, r);
    }
    const s = l.source;
    if (s.kind === "picture") {
      const key = `${s.src}|${s.key ?? ""}`;
      if (r.picKey !== key) {
        r.picKey = key;
        const url = srcUrl(urls, s.src);
        if (url) {
          const rr = r;
          void track(
            fetchBitmap(url).then((bmp) => {
              if (rr.picKey !== key) return;
              forget(rr.pic);
              if (s.key !== undefined && s.key !== null) {
                const c = canvas(bmp.width, bmp.height);
                const x = ctx(c);
                x.drawImage(bmp, 0, 0);
                const data = x.getImageData(0, 0, c.width, c.height);
                keyBackground(data, s.key);
                x.putImageData(data, 0, 0);
                rr.pic = c;
              } else rr.pic = bmp;
              version++;
            }),
          ).catch((e) => post({ t: "error", message: (e as Error).message }));
        }
      }
    } else if (s.kind !== "paint") {
      syncDrawn(l, r);
    } else {
      if (!r.pixels || r.pixels.width !== l.width || r.pixels.height !== l.height) {
        forget(r.pixels);
        r.pixels = canvas(l.width, l.height);
        r.loaded.clear();
      }
      syncTiles(r.pixels, s.tiles, r.loaded, "clear", () => {});
    }
    if (l.mask) {
      if (!r.mask || r.mask.width !== l.width || r.mask.height !== l.height) {
        forget(r.mask);
        r.mask = canvas(l.width, l.height);
        const x = ctx(r.mask);
        x.fillStyle = "#fff";
        x.fillRect(0, 0, l.width, l.height);
        r.maskLoaded.clear();
        r.maskRev++;
      }
      const rr = r;
      syncTiles(r.mask, l.mask.tiles, r.maskLoaded, "white", () => {
        rr.maskRev++;
      });
    } else if (r.mask) {
      forget(r.mask);
      delete r.mask;
      r.maskLoaded.clear();
      r.maskRev++;
    }
  }
  schedule();
}

/** An adjustment layer's mask drawn over the whole canvas, where the layer sits. */
function frameMask(l: PicLayer, r: Res): OffscreenCanvas | undefined {
  if (!r.mask || !doc || l.mask?.off) return undefined;
  const key = JSON.stringify([doc.width, doc.height, l.transform, l.width, l.height, r.maskRev]);
  if (r.frameKey !== key || !r.frameMask) {
    if (!r.frameMask || r.frameMask.width !== doc.width || r.frameMask.height !== doc.height) {
      forget(r.frameMask);
      r.frameMask = canvas(doc.width, doc.height);
    }
    const x = ctx(r.frameMask);
    x.setTransform(1, 0, 0, 1, 0, 0);
    x.clearRect(0, 0, doc.width, doc.height);
    x.setTransform(...layerMatrix(l));
    x.drawImage(r.mask, 0, 0);
    x.setTransform(1, 0, 0, 1, 0, 0);
    r.frameKey = key;
    touched(r.frameMask);
  }
  return r.frameMask;
}

const NO_LOOK = { brightness: 0, contrast: 0, saturation: 0, warmth: 0 };

function look(
  d: PicDoc,
  l: { transform: PicLayer["transform"]; opacity: number; filters: PicLayer["filters"] } | null,
): LayerLook {
  const t = l?.transform;
  return {
    transform: {
      x: t ? t.x - d.width / 2 : 0,
      y: t ? t.y - d.height / 2 : 0,
      scale: 1,
      rotate: t?.rotate ?? 0,
      opacity: l?.opacity ?? 1,
      flipX: t?.flipX ?? false,
      flipY: t?.flipY ?? false,
      crop: { left: 0, top: 0, right: 0, bottom: 0 },
    },
    look: NO_LOOK,
    fade: 1,
    effects: l ? filtersFx(l.filters) : [],
    time: 0,
    stretch: t ? [t.scaleX, t.scaleY] : undefined,
  };
}

/** What the compositor draws for the document, bottom first. */
function drawList(d: PicDoc, background?: string): DrawLayer[] {
  const out: DrawLayer[] = [];
  const bg = background ?? d.background;
  if (bg) {
    out.push({
      picture: null,
      w: d.width,
      h: d.height,
      fit: true,
      look: look(d, null),
      tint: hexColor(bg),
    });
  }
  for (const l of d.layers) {
    if (l.hidden) continue;
    const r = res.get(l.id);
    if (!r) continue;
    if (l.source.kind === "adjust") {
      const lk = { ...look(d, null), effects: filtersFx(l.filters) };
      lk.transform = { ...lk.transform, opacity: l.opacity };
      if (!lk.effects.length) continue;
      out.push({
        picture: null,
        w: d.width,
        h: d.height,
        fit: true,
        look: lk,
        tint: [1, 1, 1, 1],
        kind: "below",
        blend: l.blend,
        mask: l.mask && !l.mask.off ? frameMask(l, r) : undefined,
      });
      continue;
    }
    const pic = l.source.kind === "paint" ? r.pixels : r.pic;
    if (!pic) continue;
    out.push({
      picture: pic,
      w: l.width,
      h: l.height,
      fit: false,
      look: look(d, l),
      tint: [1, 1, 1, 1],
      blend: l.blend,
      mask: l.mask && !l.mask.off ? r.mask : undefined,
    });
  }
  return out;
}

// ---- Drawing -------------------------------------------------------------------------------------

let scheduled = false;
function schedule() {
  if (scheduled) return;
  scheduled = true;
  const run = () => {
    scheduled = false;
    draw();
  };
  if (scope.requestAnimationFrame) scope.requestAnimationFrame(run);
  else setTimeout(run, 16);
}

function draw() {
  if (!view || !doc || holding) return;
  const size = `${doc.width}x${doc.height}@${viewScale}`;
  if (size !== viewSize) {
    view.resize(doc.width, doc.height, viewScale);
    viewSize = size;
  }
  for (const c of dirtyView) view.refresh(c);
  dirtyView.clear();
  view.draw(drawList(doc));
  if (inputTimes.length) {
    const now = performance.timeOrigin + performance.now();
    for (const t of inputTimes) latencies.push(now - t);
    if (latencies.length > 400) latencies.splice(0, latencies.length - 400);
    inputTimes = [];
  }
  if (openMs === null && pending === 0) {
    openMs = performance.now() - started;
    sendStats();
  }
}

function bytes(): number {
  let n = 0;
  const add = (c: { width: number; height: number } | undefined) => {
    if (c) n += c.width * c.height * 4;
  };
  for (const r of res.values()) {
    add(r.pic);
    add(r.pixels);
    add(r.mask);
    add(r.frameMask);
  }
  add(selection ?? undefined);
  return n;
}

function sendStats() {
  const sorted = [...latencies].sort((a, b) => a - b);
  const stats: Stats = {
    backend: view?.backend ?? "none",
    openMs,
    brushMs: sorted.length
      ? {
          avg: sorted.reduce((s, v) => s + v, 0) / sorted.length,
          p95: sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0,
          n: sorted.length,
        }
      : null,
    bytes: bytes(),
  };
  post({ t: "stats", stats });
}

/** The document drawn off screen at `scale` (WebGL2, so it can be read back at once). */
async function flatten(scale: number, background?: string): Promise<OffscreenCanvas> {
  if (!doc) throw new Error("no picture open");
  const nearest = !doc.smooth;
  if (!flat || flat.nearest !== nearest) {
    flat?.comp.destroy();
    const c = canvas(1, 1);
    const comp = await createCompositor(c, "webgl2", undefined, { transparent: true, nearest });
    if (!comp) throw new Error("This computer can't draw pictures (no WebGL2).");
    flat = { canvas: c, comp, nearest };
    dirtyFlat.clear();
  }
  for (const c of dirtyFlat) flat.comp.refresh(c);
  dirtyFlat.clear();
  flat.comp.resize(doc.width, doc.height, scale);
  flat.comp.draw(drawList(doc, background));
  return flat.canvas;
}

let flatPixels: { version: number; data: ImageData; bitmap: ImageBitmap } | null = null;

/** The document's pixels at its own size (cached until something changes). */
async function flattened(): Promise<{ data: ImageData; bitmap: ImageBitmap }> {
  if (flatPixels && flatPixels.version === version) return flatPixels;
  const v = version;
  const c = await flatten(1);
  const bitmap = c.transferToImageBitmap();
  const copy = canvas(bitmap.width, bitmap.height);
  const x = copy.getContext("2d", { willReadFrequently: true }) as Canvas2D;
  x.drawImage(bitmap, 0, 0);
  const data = x.getImageData(0, 0, copy.width, copy.height);
  flatPixels?.bitmap.close();
  flatPixels = { version: v, data, bitmap };
  return flatPixels;
}

// ---- Selection -----------------------------------------------------------------------------------

let selection: OffscreenCanvas | null = null;

function setSelection(next: OffscreenCanvas | null) {
  selection = next;
  void sendAnts();
}

async function sendAnts() {
  if (!selection || !doc) {
    post({ t: "selection", box: null, ants: null });
    return;
  }
  const k = Math.min(1, 2048 / Math.max(doc.width, doc.height));
  const small = canvas(doc.width * k, doc.height * k);
  const x = small.getContext("2d", { willReadFrequently: true }) as Canvas2D;
  x.drawImage(selection, 0, 0, small.width, small.height);
  const data = x.getImageData(0, 0, small.width, small.height);
  const box = alphaBounds(data, 127);
  if (!box) {
    selection = null;
    post({ t: "selection", box: null, ants: null });
    return;
  }
  const edge = new ImageData(outline(data), small.width, small.height);
  const ants = await createImageBitmap(edge);
  post(
    {
      t: "selection",
      box: { x: box.x / k, y: box.y / k, w: box.w / k, h: box.h / k },
      ants,
    },
    [ants],
  );
}

function combine(shape: OffscreenCanvas, mode: Mode) {
  if (!doc) return;
  if (mode === "replace" || !selection) {
    if (mode === "subtract") return;
    setSelection(shape);
    return;
  }
  const x = ctx(selection);
  x.globalCompositeOperation =
    mode === "add" ? "source-over" : mode === "subtract" ? "destination-out" : "destination-in";
  x.drawImage(shape, 0, 0);
  x.globalCompositeOperation = "source-over";
  setSelection(selection);
}

async function select(op: SelectOp) {
  if (!doc) return;
  const W = doc.width;
  const H = doc.height;
  switch (op.op) {
    case "none":
      setSelection(null);
      return;
    case "all": {
      const c = canvas(W, H);
      const x = ctx(c);
      x.fillStyle = "#fff";
      x.fillRect(0, 0, W, H);
      setSelection(c);
      return;
    }
    case "invert": {
      const c = canvas(W, H);
      const x = ctx(c);
      x.fillStyle = "#fff";
      x.fillRect(0, 0, W, H);
      if (selection) {
        x.globalCompositeOperation = "destination-out";
        x.drawImage(selection, 0, 0);
      }
      setSelection(c);
      return;
    }
    case "shape": {
      const c = canvas(W, H);
      const x = ctx(c);
      if (op.feather > 0) x.filter = `blur(${op.feather}px)`;
      x.fillStyle = "#fff";
      const s = op.shape;
      x.beginPath();
      if (s.kind === "rect") x.rect(s.x, s.y, s.w, s.h);
      else if (s.kind === "ellipse")
        x.ellipse(s.x + s.w / 2, s.y + s.h / 2, Math.abs(s.w / 2), Math.abs(s.h / 2), 0, 0, 7);
      else
        for (const [i, [px, py]] of s.points.entries()) {
          if (i) x.lineTo(px, py);
          else x.moveTo(px, py);
        }
      x.closePath();
      x.fill();
      combine(c, op.mode);
      return;
    }
    case "wand": {
      const { data } = await flattened();
      const region = regionAt(data, op.x, op.y, op.tolerance, op.contiguous);
      const img = new ImageData(W, H);
      for (let i = 0; i < region.length; i++) {
        if (!region[i]) continue;
        img.data[i * 4] = 255;
        img.data[i * 4 + 1] = 255;
        img.data[i * 4 + 2] = 255;
        img.data[i * 4 + 3] = 255;
      }
      const c = canvas(W, H);
      ctx(c).putImageData(img, 0, 0);
      combine(c, op.mode);
      return;
    }
    case "grow":
    case "feather": {
      if (!selection) return;
      const by = Math.abs(op.by);
      if (by === 0) return;
      const shrink = op.op === "grow" && op.by < 0;
      const src = canvas(W, H);
      const sx = ctx(src);
      if (shrink) {
        // Shrinking is growing what's outside.
        sx.fillStyle = "#fff";
        sx.fillRect(0, 0, W, H);
        sx.globalCompositeOperation = "destination-out";
      }
      sx.drawImage(selection, 0, 0);
      const c = canvas(W, H);
      const x = c.getContext("2d", { willReadFrequently: true }) as Canvas2D;
      x.filter = `blur(${by}px)`;
      x.drawImage(src, 0, 0);
      x.filter = "none";
      if (op.op === "grow") {
        const img = x.getImageData(0, 0, W, H);
        threshold(img, 8);
        x.putImageData(img, 0, 0);
        if (shrink) {
          const inv = canvas(W, H);
          const ix = ctx(inv);
          ix.fillStyle = "#fff";
          ix.fillRect(0, 0, W, H);
          ix.globalCompositeOperation = "destination-out";
          ix.drawImage(c, 0, 0);
          setSelection(inv);
          return;
        }
      }
      setSelection(c);
      return;
    }
  }
}

/** The selection in a layer's own pixels (`null` = no selection). */
function selectionIn(l: PicLayer): OffscreenCanvas | null {
  if (!selection) return null;
  const c = canvas(l.width, l.height);
  const x = ctx(c);
  x.setTransform(...invert(layerMatrix(l)));
  x.drawImage(selection, 0, 0);
  return c;
}

// ---- Painting ------------------------------------------------------------------------------------

function layerOf(id: string): PicLayer {
  const l = doc?.layers.find((x) => x.id === id);
  if (!l) throw new Error(`no layer ${id}`);
  return l;
}

/** The canvas a layer's pixels (or mask) are painted on; a mask starts all shown. */
function targetOf(l: PicLayer, mask: boolean): OffscreenCanvas {
  const r = res.get(l.id);
  if (!r) throw new Error(`layer ${l.id} isn't loaded`);
  if (mask) {
    if (!r.mask) {
      r.mask = canvas(l.width, l.height);
      const x = ctx(r.mask);
      x.fillStyle = "#fff";
      x.fillRect(0, 0, l.width, l.height);
      r.maskRev++;
    }
    return r.mask;
  }
  if (!r.pixels) throw new Error(`${l.name} isn't a painted layer`);
  return r.pixels;
}

const stamps = new Map<string, OffscreenCanvas>();
function stamp(d: number, hardness: number): OffscreenCanvas {
  const size = Math.max(1, Math.ceil(d));
  const key = `${size}|${hardness.toFixed(2)}`;
  let s = stamps.get(key);
  if (!s) {
    if (stamps.size > 64) stamps.clear();
    s = canvas(size, size);
    const x = ctx(s);
    const r = size / 2;
    const g = x.createRadialGradient(r, r, 0, r, r, r);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(Math.min(0.999, Math.max(0, hardness)), "rgba(255,255,255,1)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = g;
    x.beginPath();
    x.arc(r, r, r, 0, Math.PI * 2);
    x.fill();
    stamps.set(key, s);
  }
  return s;
}

interface Stroke {
  kind: StrokeKind;
  layer: PicLayer;
  mask: boolean;
  target: OffscreenCanvas;
  before: OffscreenCanvas;
  buf: OffscreenCanvas;
  tmp: OffscreenCanvas;
  inv: Mat;
  /** Layer pixels per canvas pixel. */
  k: number;
  clip: OffscreenCanvas | null;
  source: OffscreenCanvas | null;
  brush: BrushSettings;
  last: { x: number; y: number; p: number } | null;
  carry: number;
  dirty: Rect | null;
}

let strokes: Stroke[] = [];

function union(a: Rect | null, b: Rect): Rect {
  if (!a) return b;
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return {
    x,
    y,
    w: Math.max(a.x + a.w, b.x + b.w) - x,
    h: Math.max(a.y + a.h, b.y + b.h) - y,
  };
}

function clampRect(r: Rect, w: number, h: number): Rect | null {
  const x0 = Math.max(0, Math.floor(r.x));
  const y0 = Math.max(0, Math.floor(r.y));
  const x1 = Math.min(w, Math.ceil(r.x + r.w));
  const y1 = Math.min(h, Math.ceil(r.y + r.h));
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } : null;
}

/** Lays the stroke's dabs (in `buf`) over `before` in one area of the target. */
function compose(s: Stroke, area: Rect) {
  const r = clampRect(area, s.target.width, s.target.height);
  if (!r) return;
  const t = ctx(s.target);
  t.clearRect(r.x, r.y, r.w, r.h);
  t.drawImage(s.before, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  const m = ctx(s.tmp);
  m.clearRect(r.x, r.y, r.w, r.h);
  if (s.kind === "clone" && s.source) m.drawImage(s.source, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  else {
    m.fillStyle = s.kind === "paint" && !s.mask ? s.brush.color : "#fff";
    m.fillRect(r.x, r.y, r.w, r.h);
  }
  m.globalCompositeOperation = "destination-in";
  m.drawImage(s.buf, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  if (s.clip) m.drawImage(s.clip, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  m.globalCompositeOperation = "source-over";
  t.globalAlpha = s.brush.opacity;
  t.globalCompositeOperation = s.kind === "erase" ? "destination-out" : "source-over";
  t.drawImage(s.tmp, r.x, r.y, r.w, r.h, r.x, r.y, r.w, r.h);
  t.globalAlpha = 1;
  t.globalCompositeOperation = "source-over";
  touched(s.target);
}

function dabs(s: Stroke, pts: StrokePoint[]) {
  const b = s.buf.getContext("2d") as Canvas2D;
  b.globalAlpha = s.brush.flow;
  let area: Rect | null = null;
  const dab = (x: number, y: number, p: number) => {
    const d = Math.max(1, s.brush.size * s.k * (s.brush.pressure ? 0.15 + 0.85 * p : 1));
    b.drawImage(stamp(d, s.brush.hardness), x - d / 2, y - d / 2, d, d);
    area = union(area, { x: x - d / 2 - 1, y: y - d / 2 - 1, w: d + 2, h: d + 2 });
  };
  for (const pt of pts) {
    const lx = s.inv[0] * pt.x + s.inv[2] * pt.y + s.inv[4];
    const ly = s.inv[1] * pt.x + s.inv[3] * pt.y + s.inv[5];
    const at = { x: lx, y: ly, p: pt.p };
    if (!s.last) {
      dab(lx, ly, pt.p);
      s.last = at;
      continue;
    }
    const step = Math.max(0.5, s.brush.size * s.k * Math.max(0.02, s.brush.spacing));
    const dx = at.x - s.last.x;
    const dy = at.y - s.last.y;
    const dist = Math.hypot(dx, dy);
    let travelled = step - s.carry;
    while (travelled <= dist) {
      const f = travelled / dist;
      dab(s.last.x + dx * f, s.last.y + dy * f, s.last.p + (at.p - s.last.p) * f);
      travelled += step;
    }
    s.carry = dist - (travelled - step);
    s.last = at;
  }
  b.globalAlpha = 1;
  if (area) {
    compose(s, area);
    s.dirty = union(s.dirty, area);
    const r = s.mask ? res.get(s.layer.id) : undefined;
    if (r) r.maskRev++;
  }
}

/** Tiles of `target` inside `area` (all when no area), as PNGs; clear (or all-white masks) = null. */
async function tilesOf(
  target: OffscreenCanvas,
  area: Rect | null,
  mask: boolean,
  loaded: Map<string, string> | null,
): Promise<TileSet> {
  const r = area ? clampRect(area, target.width, target.height) : null;
  if (area && !r) return {};
  const box = r ?? { x: 0, y: 0, w: target.width, h: target.height };
  const out: TileSet = {};
  const c0 = Math.floor(box.x / TILE);
  const r0 = Math.floor(box.y / TILE);
  const c1 = Math.floor((box.x + box.w - 1) / TILE);
  const r1 = Math.floor((box.y + box.h - 1) / TILE);
  for (let row = r0; row <= r1; row++) {
    for (let col = c0; col <= c1; col++) {
      const x = col * TILE;
      const y = row * TILE;
      const tw = Math.min(TILE, target.width - x);
      const th = Math.min(TILE, target.height - y);
      const tile = canvas(tw, th);
      const tx = tile.getContext("2d", { willReadFrequently: true }) as Canvas2D;
      tx.drawImage(target, x, y, tw, th, 0, 0, tw, th);
      const key = `${col},${row}`;
      if (allAlpha(tx.getImageData(0, 0, tw, th), mask ? 255 : 0)) {
        out[key] = null;
        loaded?.delete(key);
        continue;
      }
      const png = await (await tile.convertToBlob({ type: "image/png" })).arrayBuffer();
      const hash = await blobHash(png);
      out[key] = { hash, png };
      loaded?.set(key, hash);
    }
  }
  return out;
}

function transferOf(t: TileSet): ArrayBuffer[] {
  return Object.values(t).flatMap((v) => (v ? [v.png] : []));
}

function loadedOf(l: PicLayer, mask: boolean): Map<string, string> | null {
  const r = res.get(l.id);
  if (!r) return null;
  if (mask) r.maskRev++;
  return mask ? r.maskLoaded : r.loaded;
}

async function strokeMsg(m: Extract<ToWorker, { t: "stroke" }>) {
  if (m.phase === "start") {
    const out: Stroke[] = [];
    for (const tg of m.targets) {
      const l = layerOf(tg.layer);
      const target = targetOf(l, tg.mask);
      const before = canvas(target.width, target.height);
      ctx(before).drawImage(target, 0, 0);
      const mat = layerMatrix(l);
      const k = 1 / Math.max(1e-6, Math.sqrt(Math.abs(mat[0] * mat[3] - mat[1] * mat[2])));
      let source: OffscreenCanvas | null = null;
      if (tg.kind === "clone" && m.offset) {
        const { bitmap } = await flattened();
        source = canvas(target.width, target.height);
        const x = ctx(source);
        x.setTransform(...invert(mat));
        x.translate(-m.offset[0], -m.offset[1]);
        x.drawImage(bitmap, 0, 0);
      }
      out.push({
        kind: tg.kind,
        layer: l,
        mask: tg.mask,
        target,
        before,
        buf: canvas(target.width, target.height),
        tmp: canvas(target.width, target.height),
        inv: invert(mat),
        k,
        clip: selectionIn(l),
        source,
        brush: m.brush,
        last: null,
        carry: 0,
        dirty: null,
      });
    }
    strokes = out;
  }
  const all = strokes;
  if (!all.length) return;
  for (const s of all) dabs(s, m.points);
  for (const p of m.points) inputTimes.push(p.t);
  schedule();
  if (m.phase === "end") {
    strokes = [];
    const sets: TileChange[] = [];
    for (const s of all) {
      const tiles = await tilesOf(s.target, s.dirty, s.mask, loadedOf(s.layer, s.mask));
      sets.push({ layer: s.layer.id, mask: s.mask, tiles });
    }
    post(
      { t: "strokeTiles", sets },
      sets.flatMap((x) => transferOf(x.tiles)),
    );
    sendStats();
  }
}

// ---- Requests ------------------------------------------------------------------------------------

/** A layer drawn in canvas pixels with its own mask (no filters). */
function layerOnCanvas(l: PicLayer): OffscreenCanvas {
  if (!doc) throw new Error("no picture open");
  const r = res.get(l.id);
  const src = l.source.kind === "paint" ? r?.pixels : r?.pic;
  const out = canvas(doc.width, doc.height);
  if (!src) return out;
  let pic: CanvasImageSource = src;
  if (r?.mask && l.mask && !l.mask.off) {
    const m = canvas(l.width, l.height);
    const mx = ctx(m);
    mx.drawImage(src, 0, 0);
    mx.globalCompositeOperation = "destination-in";
    mx.drawImage(r.mask, 0, 0);
    pic = m;
  }
  const x = ctx(out);
  x.globalAlpha = l.opacity;
  x.setTransform(...layerMatrix(l));
  x.drawImage(pic, 0, 0, l.width, l.height);
  return out;
}

/** Lays `paint` (canvas pixels) on a layer's target with `opacity`, inside the selection. */
function layOn(l: PicLayer, mask: boolean, paint: OffscreenCanvas, opacity: number) {
  const target = targetOf(l, mask);
  const local = canvas(target.width, target.height);
  const x = ctx(local);
  x.setTransform(...invert(layerMatrix(l)));
  x.drawImage(paint, 0, 0);
  x.setTransform(1, 0, 0, 1, 0, 0);
  const clip = selectionIn(l);
  if (clip) {
    x.globalCompositeOperation = "destination-in";
    x.drawImage(clip, 0, 0);
  }
  const t = ctx(target);
  t.globalAlpha = opacity;
  t.drawImage(local, 0, 0);
  t.globalAlpha = 1;
  touched(target);
  schedule();
  return target;
}

/** Waits until every picture, word and render the document needs is loaded or drawn. */
async function settled(timeout = 20000) {
  const end = performance.now() + timeout;
  while (pending > 0) {
    if (performance.now() > end) throw new Error("A picture took too long to load");
    await new Promise((ok) => setTimeout(ok, 16));
  }
}

async function request(req: Request): Promise<{ reply: Reply; transfer?: Transferable[] }> {
  if (!doc) throw new Error("no picture open");
  const W = doc.width;
  const H = doc.height;
  switch (req.t) {
    case "export": {
      const jpeg = req.type === "image/jpeg";
      const c = await flatten(req.scale, jpeg && !doc.background ? "#ffffff" : undefined);
      const blob = await c.convertToBlob({
        type: req.type,
        ...(req.quality !== undefined ? { quality: req.quality } : {}),
      });
      return { reply: { t: "export", blob } };
    }
    case "exportDoc": {
      const keep = doc;
      holding = true;
      try {
        sync(req.doc, true);
        await settled();
        const c = await flatten(req.scale, req.background);
        const blob = await c.convertToBlob({
          type: req.type,
          ...(req.quality !== undefined ? { quality: req.quality } : {}),
        });
        return { reply: { t: "export", blob } };
      } finally {
        sync(keep, true);
        holding = false;
        schedule();
      }
    }
    case "pick": {
      const { data } = await flattened();
      const x = Math.floor(req.x);
      const y = Math.floor(req.y);
      if (x < 0 || y < 0 || x >= W || y >= H) return { reply: { t: "pick", color: null } };
      const o = (y * W + x) * 4;
      const d = data.data;
      if ((d[o + 3] ?? 0) === 0) return { reply: { t: "pick", color: null } };
      return { reply: { t: "pick", color: hexOf(d[o] ?? 0, d[o + 1] ?? 0, d[o + 2] ?? 0) } };
    }
    case "hit": {
      const probe = canvas(1, 1);
      const px = probe.getContext("2d", { willReadFrequently: true }) as Canvas2D;
      for (const l of [...doc.layers].reverse()) {
        if (l.hidden || l.source.kind === "adjust") continue;
        const r = res.get(l.id);
        const src = l.source.kind === "paint" ? r?.pixels : r?.pic;
        if (!src) continue;
        const m = invert(layerMatrix(l));
        const lx = m[0] * req.x + m[2] * req.y + m[4];
        const ly = m[1] * req.x + m[3] * req.y + m[5];
        if (lx < 0 || ly < 0 || lx >= l.width || ly >= l.height) continue;
        px.clearRect(0, 0, 1, 1);
        px.drawImage(src, Math.floor(lx), Math.floor(ly), 1, 1, 0, 0, 1, 1);
        if (r?.mask && l.mask && !l.mask.off) {
          px.globalCompositeOperation = "destination-in";
          px.drawImage(r.mask, Math.floor(lx), Math.floor(ly), 1, 1, 0, 0, 1, 1);
          px.globalCompositeOperation = "source-over";
        }
        if ((px.getImageData(0, 0, 1, 1).data[3] ?? 0) > 10)
          return { reply: { t: "hit", layer: l.id } };
      }
      return { reply: { t: "hit", layer: null } };
    }
    case "trim": {
      const { data } = await flattened();
      return { reply: { t: "trim", box: alphaBounds(data) } };
    }
    case "fromSelection": {
      if (!selection) throw new Error("Select something first");
      const l = layerOf(req.layer);
      const out = layerOnCanvas(l);
      const x = ctx(out);
      x.setTransform(1, 0, 0, 1, 0, 0);
      x.globalAlpha = 1;
      x.globalCompositeOperation = "destination-in";
      x.drawImage(selection, 0, 0);
      const tiles = await tilesOf(out, null, false, null);
      let base: TileSet | undefined;
      if (req.cut && l.source.kind !== "adjust") {
        const mask = l.source.kind !== "paint";
        const target = targetOf(l, mask);
        const clip = selectionIn(l);
        if (clip) {
          const t = ctx(target);
          t.globalCompositeOperation = "destination-out";
          t.drawImage(clip, 0, 0);
          t.globalCompositeOperation = "source-over";
          touched(target);
          schedule();
        }
        base = await tilesOf(target, null, mask, loadedOf(l, mask));
      }
      const transfer = [...transferOf(tiles), ...(base ? transferOf(base) : [])];
      return { reply: { t: "tiles", tiles, ...(base ? { base } : {}) }, transfer };
    }
    case "clearSelected": {
      const l = layerOf(req.layer);
      const clip = selectionIn(l);
      if (!clip) throw new Error("Select something first");
      const target = targetOf(l, req.mask);
      const t = ctx(target);
      t.globalCompositeOperation = "destination-out";
      t.drawImage(clip, 0, 0);
      t.globalCompositeOperation = "source-over";
      touched(target);
      schedule();
      const tiles = await tilesOf(target, null, req.mask, loadedOf(l, req.mask));
      return { reply: { t: "tiles", tiles }, transfer: transferOf(tiles) };
    }
    case "keepSelected": {
      if (!selection) throw new Error("Select something first");
      const sets: TileChange[] = [];
      for (const l of doc.layers) {
        if (l.hidden || l.source.kind === "adjust") continue;
        const mask = l.source.kind !== "paint";
        const inside = selectionIn(l);
        if (!inside) continue;
        const target = targetOf(l, mask);
        const t = ctx(target);
        t.globalCompositeOperation = "destination-in";
        t.drawImage(inside, 0, 0);
        t.globalCompositeOperation = "source-over";
        touched(target);
        sets.push({
          layer: l.id,
          mask,
          tiles: await tilesOf(target, null, mask, loadedOf(l, mask)),
        });
      }
      schedule();
      return {
        reply: { t: "sets", sets },
        transfer: sets.flatMap((x) => transferOf(x.tiles)),
      };
    }
    case "selectionPng": {
      if (!selection) return { reply: { t: "selectionPng", blob: null } };
      const blob = await selection.convertToBlob({ type: "image/png" });
      return { reply: { t: "selectionPng", blob } };
    }
    case "selectionToMask": {
      const l = layerOf(req.layer);
      const clip = selectionIn(l);
      if (!clip) throw new Error("Select something first");
      const target = targetOf(l, true);
      const t = ctx(target);
      t.clearRect(0, 0, target.width, target.height);
      t.drawImage(clip, 0, 0);
      touched(target);
      schedule();
      const tiles = await tilesOf(target, null, true, loadedOf(l, true));
      return { reply: { t: "tiles", tiles }, transfer: transferOf(tiles) };
    }
    case "fill": {
      const l = layerOf(req.layer);
      const { data } = await flattened();
      const region = regionAt(data, req.x, req.y, req.tolerance, true);
      const img = new ImageData(W, H);
      const [r, g, b] = hexColor(req.color);
      for (let i = 0; i < region.length; i++) {
        if (!region[i]) continue;
        img.data[i * 4] = Math.round(r * 255);
        img.data[i * 4 + 1] = Math.round(g * 255);
        img.data[i * 4 + 2] = Math.round(b * 255);
        img.data[i * 4 + 3] = 255;
      }
      const paint = canvas(W, H);
      ctx(paint).putImageData(img, 0, 0);
      const target = layOn(l, req.mask, paint, req.opacity);
      const tiles = await tilesOf(target, null, req.mask, loadedOf(l, req.mask));
      return { reply: { t: "tiles", tiles }, transfer: transferOf(tiles) };
    }
    case "gradient": {
      const l = layerOf(req.layer);
      const paint = canvas(W, H);
      const x = ctx(paint);
      const g = x.createLinearGradient(req.from[0], req.from[1], req.to[0], req.to[1]);
      g.addColorStop(0, req.colors[0]);
      g.addColorStop(1, req.colors[1]);
      x.fillStyle = g;
      x.fillRect(0, 0, W, H);
      const target = layOn(l, req.mask, paint, req.opacity);
      const tiles = await tilesOf(target, null, req.mask, loadedOf(l, req.mask));
      return { reply: { t: "tiles", tiles }, transfer: transferOf(tiles) };
    }
  }
}

// ---- Messages ------------------------------------------------------------------------------------

scope.onmessage = (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  switch (m.t) {
    case "init":
      started = performance.now();
      void createCompositor(m.canvas, m.prefer, (msg) => post({ t: "error", message: msg }), {
        transparent: true,
      }).then((c) => {
        view = c;
        post({ t: "ready", backend: c?.backend ?? "none" });
        if (!c)
          post({ t: "error", message: "This computer can't draw pictures (no WebGPU or WebGL2)." });
        viewSize = "";
        schedule();
      });
      setInterval(sendStats, 2000);
      return;
    case "doc":
      urls = m.urls;
      sync(m.doc);
      return;
    case "view":
      if (Math.abs(m.scale - viewScale) > 1e-3) {
        viewScale = m.scale;
        schedule();
      }
      return;
    case "stroke":
      void strokeMsg(m).catch((err) => post({ t: "error", message: (err as Error).message }));
      return;
    case "select":
      void select(m.op).catch((err) => post({ t: "error", message: (err as Error).message }));
      return;
    case "request":
      void request(m.req)
        .then(({ reply, transfer }) => post({ t: "reply", id: m.id, reply }, transfer ?? []))
        .catch((err) =>
          post({ t: "reply", id: m.id, reply: { t: "none" }, error: (err as Error).message }),
        );
      return;
  }
};
