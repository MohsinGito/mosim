import {
  applyClip,
  type BakedMove,
  type BodyFile,
  bakeMove,
  drawList,
  type MoveFile,
  Poser,
  Rig,
} from "@mosim/runtime/rig";
import { useEffect, useMemo, useState } from "react";
import { cachedThumb, thumb } from "../rig/thumbs";
import type { BodyKit } from "../rig/useBody";

/** A short, stable hash of a string (thumbnail keys). */
export function hashOf(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

/** The value once it has stopped changing for `ms` (drags don't redraw thumbnails). */
export function useSettled<T>(value: T, ms = 350): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}

/** A key for the body as drawn (changes when the body changes, after it settles). */
export function useBodyKey(body: BodyFile | null): string {
  const settled = useSettled(body, 500);
  return useMemo(() => (settled ? hashOf(JSON.stringify(settled)) : "none"), [settled]);
}

function useThumb(key: string | null, make: (() => ReturnType<typeof thumb>) | null) {
  const [url, setUrl] = useState<string | null>(() => (key ? cachedThumb(key) : null));
  // biome-ignore lint/correctness/useExhaustiveDependencies: `make` follows `key`
  useEffect(() => {
    if (!key || !make) return;
    const hit = cachedThumb(key);
    if (hit) {
      setUrl(hit);
      return;
    }
    let live = true;
    make().then((u) => {
      if (live && u) setUrl(u);
    });
    return () => {
      live = false;
    };
  }, [key]);
  return url;
}

/** The most telling pose of a move: its hit or peak, else the middle one. */
function telling(baked: BakedMove): number {
  const strong = baked.poses.find((p) => p.pose.role === "contact" || p.pose.role === "extreme");
  const p = strong ?? baked.poses[Math.floor(baked.poses.length / 2)];
  return (p?.at ?? 0) / baked.fps;
}

/** A still of a move at its most telling pose, for move lists and the gallery. */
export function useMoveThumb(kit: BodyKit, bodyKey: string, move: MoveFile | null): string | null {
  const { built, template, resolve, pageSource } = kit;
  const moveKey = useMemo(() => (move ? hashOf(JSON.stringify(move)) : null), [move]);
  const key =
    moveKey && built && kit.imagesReady
      ? `move/${kit.id}/${bodyKey}/${moveKey}/${kit.version}`
      : null;
  return useThumb(
    key,
    built && template && move
      ? () =>
          thumb(key ?? "", {
            list: () => {
              const poser = new Poser(built, template);
              const baked = bakeMove(poser, move);
              const rig = new Rig(built.rig);
              rig.pose();
              applyClip(rig, baked.clip, telling(baked));
              rig.update(0, "off");
              return drawList(rig, resolve);
            },
            page: async (p) => pageSource(p),
          })
      : null,
  );
}

/** Stills of each key pose of a baked move (pose index → URL), redrawn once edits settle. */
export function usePoseThumbs(
  kit: BodyKit,
  bodyKey: string,
  move: MoveFile,
  baked: BakedMove | null,
): Map<number, string> {
  const { built, resolve, pageSource } = kit;
  const settled = useSettled(baked, 400);
  const [urls, setUrls] = useState<Map<number, string>>(new Map());
  const moveKey = useMemo(() => hashOf(JSON.stringify(move)), [move]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw only when the settled bake or the images change
  useEffect(() => {
    if (!settled || !built || !kit.imagesReady) return;
    let live = true;
    for (const p of settled.poses) {
      const key = `pose/${kit.id}/${bodyKey}/${moveKey}/${p.index}/${kit.version}`;
      const hit = cachedThumb(key);
      if (hit) {
        setUrls((m) => (m.get(p.index) === hit ? m : new Map(m).set(p.index, hit)));
        continue;
      }
      const clip = settled.clip;
      const t = p.at / settled.fps;
      thumb(key, {
        // Drawn when its turn in the queue comes (the images are loaded by then).
        list: () => {
          const rig = new Rig(built.rig);
          rig.pose();
          applyClip(rig, clip, t);
          rig.update(0, "off");
          return drawList(rig, resolve);
        },
        page: async (pg) => pageSource(pg),
      }).then((u) => {
        if (live && u) setUrls((m) => new Map(m).set(p.index, u));
      });
    }
    return () => {
      live = false;
    };
  }, [settled, built, kit.imagesReady, kit.version]);
  return urls;
}

/** Piece thumbnails by image URL (which carries the file's version); the oldest go past this. */
const pieceUrls = new Map<string, string | null>();
const KEEP_PIECES = 2000;

/** A piece's picture cropped to what it draws (the parts list). */
export function usePieceThumb(kit: BodyKit, path: string | undefined): string | null {
  const image = path ? kit.images.get(path) : undefined;
  return useMemo(() => {
    if (!image) return null;
    const hit = pieceUrls.get(image.url);
    if (hit !== undefined) return hit;
    let url: string | null = null;
    // The page is already cut to the opaque box: scale it into the tile.
    if (image.box) {
      const [, , w, h] = image.box;
      const size = 64;
      const k = Math.min(size / w, size / h);
      const out = document.createElement("canvas");
      out.width = size;
      out.height = size;
      out
        .getContext("2d")
        ?.drawImage(
          image.page as CanvasImageSource,
          (size - w * k) / 2,
          (size - h * k) / 2,
          w * k,
          h * k,
        );
      url = out.toDataURL("image/png");
    }
    pieceUrls.set(image.url, url);
    while (pieceUrls.size > KEEP_PIECES) {
      const oldest = pieceUrls.keys().next().value;
      if (oldest === undefined) break;
      pieceUrls.delete(oldest);
    }
    return url;
  }, [image]);
}
