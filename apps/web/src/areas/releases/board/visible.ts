import { type RefObject, useEffect, useState } from "react";

/**
 * What's near the screen on a board canvas, from one shared watcher per canvas: pictures far off
 * screen aren't drawn, so a crowded board stays quick.
 */
const watchers = new WeakMap<
  Element,
  { io: IntersectionObserver; seen: Map<Element, (on: boolean) => void> }
>();

function watcherOf(root: Element) {
  let w = watchers.get(root);
  if (w) return w;
  const seen = new Map<Element, (on: boolean) => void>();
  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) seen.get(e.target)?.(e.isIntersecting);
    },
    // A screen's worth around it, so pictures are ready before they scroll in.
    { root, rootMargin: "100%" },
  );
  w = { io, seen };
  watchers.set(root, w);
  return w;
}

/** Whether `el` is on (or near) the screen of the canvas `root`. */
export function useOnScreen(
  el: RefObject<Element | null>,
  root: RefObject<Element | null>,
): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const node = el.current;
    const r = root.current;
    if (!node || !r) {
      setOn(true);
      return;
    }
    const w = watcherOf(r);
    w.seen.set(node, setOn);
    w.io.observe(node);
    return () => {
      w.io.unobserve(node);
      w.seen.delete(node);
    };
  }, [el, root]);
  return on;
}

/**
 * Small copies of big pictures, made once per picture and size: a screenshot shown 400 wide is
 * drawn from a copy about that size, not from its full 2000 pixels on every frame of a zoom.
 * Resolves to null when the picture is already small enough (use it as it is). The copies are
 * object URLs: past `KEEP` the least recently used ones nobody shows are revoked.
 */
interface Thumb {
  p: Promise<string | null>;
  url: string | null;
  /** How many pictures on screen draw from it. */
  shown: number;
}

const KEEP = 200;
const thumbs = new Map<string, Thumb>();

function evict() {
  for (const [key, t] of thumbs) {
    if (thumbs.size <= KEEP) break;
    if (t.shown > 0 || !t.url) continue;
    thumbs.delete(key);
    URL.revokeObjectURL(t.url);
  }
}

function thumbEntry(src: string, width: number): Thumb {
  const key = `${width}|${src}`;
  const hit = thumbs.get(key);
  if (hit) {
    // Most recently used goes last.
    thumbs.delete(key);
    thumbs.set(key, hit);
    return hit;
  }
  const t: Thumb = { p: Promise.resolve(null), url: null, shown: 0 };
  t.p = (async () => {
    try {
      const blob = await fetch(src).then((r) => r.blob());
      const bmp = await createImageBitmap(blob);
      if (bmp.width <= width * 1.25) {
        bmp.close();
        return null;
      }
      const height = Math.max(1, Math.round((bmp.height * width) / bmp.width));
      const small = await createImageBitmap(bmp, {
        resizeWidth: width,
        resizeHeight: height,
        resizeQuality: "high",
      });
      bmp.close();
      const c = new OffscreenCanvas(width, height);
      c.getContext("2d")?.drawImage(small, 0, 0);
      small.close();
      const out = await c.convertToBlob({ type: "image/webp", quality: 0.9 });
      t.url = URL.createObjectURL(out);
      return t.url;
    } catch {
      return null;
    }
  })();
  thumbs.set(key, t);
  void t.p.then(evict);
  return t;
}

export function thumbOf(src: string, width: number): Promise<string | null> {
  return thumbEntry(src, width).p;
}

/** The width a picture's small copy is made at, for a box `w` wide: steps, so resizes share. */
export const thumbWidth = (w: number) => Math.max(256, Math.ceil((w * 2) / 256) * 256);

/** A small copy of `src` for a box `w` wide while it's enough; the picture itself otherwise. */
export function useThumb(src: string | null, w: number, full: boolean): string | null {
  const width = thumbWidth(w);
  const [thumb, setThumb] = useState<{ key: string; url: string | null } | null>(null);
  const key = `${width}|${src}`;
  useEffect(() => {
    if (!src || src.startsWith("blob:")) return;
    let live = true;
    const t = thumbEntry(src, width);
    t.shown++;
    void t.p.then((url) => {
      if (live) setThumb({ key: `${width}|${src}`, url });
    });
    return () => {
      live = false;
      t.shown--;
      evict();
    };
  }, [src, width]);
  if (!src) return null;
  if (full || src.startsWith("blob:")) return src;
  // The copy is made off the page's thread: nothing big is drawn meanwhile.
  if (!thumb || thumb.key !== key) return null;
  return thumb.url ?? src;
}
