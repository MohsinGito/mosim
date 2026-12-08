import type { Template } from "@mosim/runtime/rig";
import { type Bitmap, opaqueBox, type Region } from "@mosim/runtime/rig";
import { useEffect, useMemo, useRef, useState } from "react";
import { topics, useOpenProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { useTopic } from "@/data/topics";
import type { FileVersions } from "@/generated/FileVersions";
import type { LibraryMove } from "@/generated/LibraryMove";
import { fileUrl } from "@/lib/core";

/** Body templates and library moves (embedded in the core, never change while it runs). */
export function useLibrary(): { templates: Template[]; moves: LibraryMove[] } | undefined {
  const q = useRpc("anim.library", {}, { staleTime: Number.POSITIVE_INFINITY });
  return useMemo(
    () =>
      q.data
        ? { templates: q.data.templates as unknown as Template[], moves: q.data.moves }
        : undefined,
    [q.data],
  );
}

export interface LoadedImage {
  url: string;
  /**
   * The picture cut to its opaque box: what gets uploaded to draw it. Parts are often full-canvas
   * layers (a hundred 2048² images that are mostly empty), and full uploads swamp the GPU.
   */
  page: TexImageSource;
  /** Pixels (for fit, boxes and meshes). */
  bitmap: Bitmap;
  box: [number, number, number, number] | null;
}

const images = new Map<string, Promise<LoadedImage>>();
/** Images already in, by URL: a tab opened again starts with them instead of waiting. */
const done = new Map<string, LoadedImage>();
/** A file's URL without its version → the URL last loaded for it (older versions are dropped). */
const latest = new Map<string, string>();

function unversioned(url: string): string {
  const u = new URL(url);
  u.searchParams.delete("v");
  return u.toString();
}

/** Loads an image once (by URL) with its pixels and opaque box. */
export function loadImage(url: string): Promise<LoadedImage> {
  let p = images.get(url);
  if (!p) {
    // A newer version of the file replaces the older one (its pixels are big).
    const base = unversioned(url);
    const old = latest.get(base);
    if (old && old !== url) {
      images.delete(old);
      done.delete(old);
    }
    latest.set(base, url);
    p = new Promise<LoadedImage>((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = "anonymous";
      image.onload = () => {
        const c = document.createElement("canvas");
        c.width = image.naturalWidth;
        c.height = image.naturalHeight;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        if (!ctx) {
          reject(new Error("no 2D canvas"));
          return;
        }
        ctx.drawImage(image, 0, 0);
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        const bitmap: Bitmap = { width: c.width, height: c.height, data };
        const box = opaqueBox(bitmap);
        const loaded = { url, page: cropped(image, box), bitmap, box };
        if (images.get(url) === p) done.set(url, loaded);
        resolve(loaded);
      };
      image.onerror = () => reject(new Error(`could not load ${url}`));
      image.src = url;
    });
    p.catch(() => images.delete(url));
    images.set(url, p);
  }
  return p;
}

/** The image cut to `box` (the whole image when there's no box). */
function cropped(
  image: HTMLImageElement,
  box: [number, number, number, number] | null,
): TexImageSource {
  if (!box) return image;
  const [x, y, w, h] = box;
  if (w >= image.naturalWidth && h >= image.naturalHeight) return image;
  const c = document.createElement("canvas");
  c.width = Math.max(1, w);
  c.height = Math.max(1, h);
  c.getContext("2d")?.drawImage(image, x, y, w, h, 0, 0, w, h);
  return c;
}

/** Forgets cached images under a prefix (parts were replaced). */
export function forgetImages(prefix: string): void {
  for (const k of images.keys()) if (k.includes(prefix)) images.delete(k);
  for (const k of done.keys()) if (k.includes(prefix)) done.delete(k);
}

/** Views showing each character's pictures. */
const holders = new Map<string, number>();

/**
 * Keeps a character's pictures while something shows it; a little after the last view closes they
 * go (each is a full-size bitmap), so opening many characters doesn't pile them up.
 */
function holdImages(id: string): () => void {
  holders.set(id, (holders.get(id) ?? 0) + 1);
  return () => {
    const left = (holders.get(id) ?? 1) - 1;
    if (left > 0) {
      holders.set(id, left);
      return;
    }
    holders.delete(id);
    setTimeout(() => {
      if (!holders.has(id)) forgetImages(`/characters/${id}/`);
    }, 15_000);
  };
}

/** A region covering an image's opaque box (whitespace stripped, same placement). */
export function boxRegion(
  name: string,
  width: number,
  height: number,
  box: [number, number, number, number] | null,
): Region {
  const [x, y, w, h] = box ?? [0, 0, width, height];
  return {
    name,
    page: name,
    x,
    y,
    w: Math.max(1, w),
    h: Math.max(1, h),
    rotate: 0,
    offX: x,
    offY: height - y - h,
    origW: width,
    origH: height,
    pageW: width,
    pageH: height,
  };
}

/** Like `boxRegion`, for a page already cut to the box (`LoadedImage.page`). */
export function croppedRegion(
  name: string,
  width: number,
  height: number,
  box: [number, number, number, number] | null,
): Region {
  const r = boxRegion(name, width, height, box);
  return box ? { ...r, x: 0, y: 0, pageW: r.w, pageH: r.h } : r;
}

/** Project path of a character file (`parts/torso.png` → `.mosim/characters/wren/parts/torso.png`). */
export function characterPath(id: string, rel: string): string {
  return `.mosim/characters/${id}/${rel}`;
}

/** The URL of a character file at a file version (`"0"`: never changed while the core ran). */
function versionedUrl(project: string, id: string, rel: string, v: string): string {
  const url = new URL(fileUrl(project, characterPath(id, rel)));
  if (v !== "0") url.searchParams.set("v", v);
  else url.searchParams.delete("v");
  return url.toString();
}

/** A number that changes when the set of loaded pictures changes (thumbnail keys, redraws). */
function versionOf(loaded: Map<string, LoadedImage>, failed: string[]): number {
  let h = 2166136261;
  const add = (s: string) => {
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  };
  for (const [rel, l] of [...loaded].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    add(rel);
    add(l.url);
  }
  for (const rel of [...failed].sort()) add(`!${rel}`);
  return h >>> 0;
}

interface ImageSet {
  loaded: Map<string, LoadedImage>;
  version: number;
  failed: string[];
}

/**
 * Loads a character's images by body-relative path. Pictures already loaded (another tab, an
 * earlier visit) are there at once; the rest arrive in batches (one update per frame, not one per
 * picture). A file rewritten under the same name (the Scene tab re-renders a part) loads again,
 * and its old picture stays on screen until the new one is in. `ready` is true once every
 * picture is at its current version (or failed). `version` changes only when the pictures do.
 */
export function useCharacterImages(
  project: string | null,
  id: string,
  paths: string[],
): ImageSet & { ready: boolean } {
  const open = useOpenProjectId();
  const files = useTopic<FileVersions>(open ? topics.part(open, "files") : null);
  useEffect(() => holdImages(id), [id]);
  const key = paths
    .map((rel) => `${rel}@${files?.versions[characterPath(id, rel)] ?? 0}`)
    .join("|");
  const list = useMemo(
    () =>
      key
        ? key.split("|").map((k) => {
            const at = k.lastIndexOf("@");
            return [k.slice(0, at), k.slice(at + 1)] as [string, string];
          })
        : [],
    [key],
  );
  /** What's already in for this list, keeping `prev`'s picture for a file still loading. */
  const snapshot = (prev: ImageSet | null): ImageSet => {
    const loaded = new Map<string, LoadedImage>();
    const failed: string[] = [];
    if (project) {
      for (const [rel, v] of list) {
        const hit = done.get(versionedUrl(project, id, rel, v)) ?? prev?.loaded.get(rel);
        if (hit) loaded.set(rel, hit);
        else if (prev?.failed.includes(rel)) failed.push(rel);
      }
    }
    return { loaded, failed, version: versionOf(loaded, failed) };
  };
  const [state, setState] = useState<ImageSet>(() => snapshot(null));
  const seen = useRef(state);
  seen.current = state;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `snapshot` follows `list`
  useEffect(() => {
    if (!project) return;
    let live = true;
    let current = snapshot(seen.current);
    const keep = (next: ImageSet) => {
      current = next;
      setState((s) => (s.version === next.version ? s : next));
    };
    keep(current);
    const missing = list.filter(([rel, v]) => !done.has(versionedUrl(project, id, rel, v)));
    if (missing.length === 0) return;
    const loaded = new Map<string, LoadedImage>();
    const failed = new Set<string>();
    let left = missing.length;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const flush = () => {
      timer = null;
      if (!live || (loaded.size === 0 && failed.size === 0)) return;
      const next = new Map(current.loaded);
      const fails = new Set(current.failed);
      for (const [rel, l] of loaded) {
        next.set(rel, l);
        fails.delete(rel);
      }
      for (const rel of failed) {
        next.delete(rel);
        fails.add(rel);
      }
      loaded.clear();
      failed.clear();
      keep({ loaded: next, failed: [...fails], version: versionOf(next, [...fails]) });
    };
    for (const [rel, v] of missing) {
      loadImage(versionedUrl(project, id, rel, v))
        .then((l) => {
          loaded.set(rel, l);
        })
        .catch(() => {
          failed.add(rel);
        })
        .finally(() => {
          left--;
          if (!live) return;
          if (left === 0) {
            if (timer) clearTimeout(timer);
            flush();
          } else timer ??= setTimeout(flush, 50);
        });
    }
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [project, id, list]);
  const ready = useMemo(
    () =>
      list.every(
        ([rel, v]) =>
          (!!project && state.loaded.get(rel)?.url === versionedUrl(project, id, rel, v)) ||
          state.failed.includes(rel),
      ),
    [list, project, id, state],
  );
  return { ...state, ready };
}
