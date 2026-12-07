import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { artUrl, touch } from "@/areas/art/stamps";
import { rpc } from "@/data/core";
import { topics, useThumbs } from "@/data/project";
import { useTopic } from "@/data/topics";
import type { PicActivity } from "@/generated/PicActivity";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicOp } from "@/generated/PicOp";
import type { PicState } from "@/generated/PicState";
import type { ThumbsState } from "@/generated/ThumbsState";
import { fileUrl } from "@/lib/core";
import { blobBase64, bytesBase64 } from "@/lib/image";
import { preview, type Urls } from "./doc";
import type { TileChange } from "./engine/protocol";

export type { TileChange };

/** What the editor does with a picture's document (all changes go through the engine). */
export interface PictureKit {
  state: PicState | null;
  /** The document as shown: the engine's, with a drag or slider still running on top. */
  doc: PicDoc | null;
  urls: Urls;
  error: string | null;
  busy: boolean;
  /** Ops as one undo step (shown at once when they're simple sets). */
  apply: (ops: PicOp[], label?: string) => Promise<PicState | null>;
  /** Shows ops (sets) or a whole document without keeping them (a drag in progress). */
  show: (ops: PicOp[] | PicDoc | null) => void;
  /** Keeps changed tiles (uploads their PNGs), after `before` ops, as one step. */
  keepTiles: (sets: TileChange[], before?: PicOp[], label?: string) => Promise<PicState | null>;
  /** Stores a PNG (an added picture) with the document; answers its blob hash. */
  putPng: (png: Blob) => Promise<string>;
  undo: (steps?: number) => void;
  redo: (steps?: number) => void;
  /** Saves the drawn picture over the image, or as `name`; answers the saved image. */
  save: (png: Blob, name?: string) => Promise<string | null>;
  exportFiles: (files: { name: string; blob: Blob }[]) => Promise<string[]>;
}

/** A picture's document from the engine, its changes and its saving, in order. */
export function usePicture(project: string | null, image: string | undefined): PictureKit {
  const [state, setState] = useState<PicState | null>(null);
  const [shown, setShown] = useState<PicDoc | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const stateRef = useRef(state);
  stateRef.current = state;

  useEffect(() => {
    setState(null);
    setShown(null);
    setError(null);
    if (!project || !image) return;
    let live = true;
    rpc("picture.open", { project, image })
      .then((s) => live && setState(s))
      .catch((e) => live && setError((e as Error).message));
    return () => {
      live = false;
    };
  }, [project, image]);

  /** Runs engine calls one after another; the answer becomes the state. */
  const run = useCallback((call: () => Promise<PicState>): Promise<PicState | null> => {
    const next = queue.current.then(async () => {
      try {
        const s = await call();
        setState(s);
        setShown(null);
        return s;
      } catch (e) {
        toast.error((e as Error).message);
        setShown(null);
        return null;
      }
    });
    queue.current = next;
    return next;
  }, []);

  // Someone else changed the picture (an agent's `mosim pic`, an AI job landing): open it again.
  const activity = useTopic<PicActivity>(project ? topics.part(project, "pictures") : null);
  const theirs = state ? activity?.revs[state.image] : undefined;
  const mine = state?.rev;
  const openImage = state?.image;
  useEffect(() => {
    if (!project || !openImage || theirs === undefined || mine === undefined) return;
    if (theirs !== mine) void run(() => rpc("picture.open", { project, image: openImage }));
  }, [project, openImage, theirs, mine, run]);

  const apply = useCallback(
    (ops: PicOp[], label?: string) => {
      const s = stateRef.current;
      if (!project || !s || !ops.length) return Promise.resolve(null);
      const quick = preview(s.doc, ops);
      if (quick) setShown(quick);
      return run(() =>
        rpc("picture.apply", { project, image: s.image, ops, ...(label ? { label } : {}) }),
      );
    },
    [project, run],
  );

  const show = useCallback((ops: PicOp[] | PicDoc | null) => {
    const s = stateRef.current;
    if (!s || !ops) {
      setShown(null);
      return;
    }
    setShown(Array.isArray(ops) ? (preview(s.doc, ops) ?? s.doc) : ops);
  }, []);

  const putPng = useCallback(
    async (png: Blob) => {
      const s = stateRef.current;
      if (!project || !s) throw new Error("no picture open");
      const [hash] = await rpc("picture.blobs", {
        project,
        image: s.image,
        data: [await blobBase64(png)],
      });
      if (!hash) throw new Error("the picture wasn't kept");
      return hash;
    },
    [project],
  );

  const keepTiles = useCallback(
    async (sets: TileChange[], before: PicOp[] = [], label?: string) => {
      const s = stateRef.current;
      if (!project || !s) return null;
      const unique = new Map<string, ArrayBuffer>();
      for (const set of sets)
        for (const t of Object.values(set.tiles)) if (t) unique.set(t.hash, t.png);
      try {
        if (unique.size) {
          const hashes = await rpc("picture.blobs", {
            project,
            image: s.image,
            data: [...unique.values()].map((b) => bytesBase64(new Uint8Array(b))),
          });
          const sent = [...unique.keys()];
          if (hashes.some((h, i) => h !== sent[i]))
            throw new Error("a tile was kept under another name");
        }
      } catch (e) {
        toast.error((e as Error).message);
        setShown(null);
        return null;
      }
      const ops: PicOp[] = [...before];
      for (const set of sets) {
        const map: Record<string, string | null> = {};
        for (const [k, v] of Object.entries(set.tiles)) map[k] = v ? v.hash : null;
        if (Object.keys(map).length)
          ops.push({ op: "setTiles", layer: set.layer, mask: set.mask, tiles: map });
      }
      if (!ops.length) return null;
      return run(() =>
        rpc("picture.apply", { project, image: s.image, ops, ...(label ? { label } : {}) }),
      );
    },
    [project, run],
  );

  const step = useCallback(
    (redo: boolean, steps = 1) => {
      const s = stateRef.current;
      if (!project || !s) return;
      void run(() => rpc("picture.undo", { project, image: s.image, redo, steps }));
    },
    [project, run],
  );

  const save = useCallback(
    async (png: Blob, name?: string) => {
      const s = stateRef.current;
      if (!project || !s) return null;
      setBusy(true);
      try {
        const data = await blobBase64(png);
        const note = s.steps.slice(-6).join(", ");
        const out = await queue.current.then(() =>
          rpc("picture.save", {
            project,
            image: s.image,
            data,
            ...(name ? { name } : {}),
            ...(note ? { note } : {}),
          }),
        );
        touch(s.image, out.image);
        if (out.image === s.image) setState(out);
        return out.image;
      } catch (e) {
        toast.error((e as Error).message);
        return null;
      } finally {
        setBusy(false);
      }
    },
    [project],
  );

  const exportFiles = useCallback(
    async (files: { name: string; blob: Blob }[]) => {
      const s = stateRef.current;
      if (!project || !s) return [];
      const out = await rpc("picture.export", {
        project,
        image: s.image,
        files: await Promise.all(
          files.map(async (f) => ({ name: f.name, data: await blobBase64(f.blob) })),
        ),
      });
      return out;
    },
    [project],
  );

  const blobs = state?.blobs;
  const doc = shown ?? state?.doc ?? null;
  const thumbs = useThumbs();
  const key = usedKey(doc, thumbs);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for what the URLs use
  const urls = useMemo<Urls>(() => docUrls(project, doc, blobs, thumbs), [project, blobs, key]);

  return {
    state,
    doc,
    urls,
    error,
    busy,
    apply,
    show,
    keepTiles,
    putPng,
    undo: (n) => step(false, n),
    redo: (n) => step(true, n),
    save,
    exportFiles,
  };
}

/** Every picture, game render and game font the document can show (its versions and sizes too). */
function usedBy(doc: PicDoc | null) {
  const pics = new Set<string>();
  const shots = new Set<string>();
  const fonts = new Set<string>();
  const look = (src: unknown) => {
    if (!src || typeof src !== "object") return;
    const s = src as { kind?: string; src?: unknown; shot?: unknown; font?: unknown };
    if (typeof s.src === "string" && !s.src.startsWith("blob:")) pics.add(s.src);
    if (typeof s.shot === "string") shots.add(s.shot);
    if (typeof s.font === "string" && /\.(ttf|otf|woff2?)$/i.test(s.font)) fonts.add(s.font);
  };
  for (const l of doc?.layers ?? []) {
    look(l.source);
    for (const v of l.variants) look(v.patch.source);
  }
  for (const b of doc?.boards ?? []) for (const p of Object.values(b.patches)) look(p?.source);
  return { pics: [...pics], shots: [...shots], fonts: [...fonts] };
}

/** What the document's URLs depend on, as one string. */
function usedKey(doc: PicDoc | null, thumbs: ThumbsState | undefined): string {
  const u = usedBy(doc);
  const stamps = u.shots.map((k) => `${k}:${thumbs?.shots[k] ?? ""}`);
  return [u.pics.join("|"), stamps.join("|"), u.fonts.join("|"), thumbs?.dir ?? ""].join("\n");
}

/** Where the engine loads the document's pictures, game renders and fonts from. */
export function docUrls(
  project: string | null,
  doc: PicDoc | null,
  blobs: string | undefined,
  thumbs: ThumbsState | undefined,
): Urls {
  const u = usedBy(doc);
  const dir = thumbs?.dir;
  return {
    blob: project && blobs ? fileUrl(project, `${blobs}/HASH.blob`) : "",
    files: Object.fromEntries(u.pics.map((p) => [p, project ? artUrl(project, p) : ""])),
    shots: Object.fromEntries(
      u.shots.flatMap((k) => {
        const stamp = thumbs?.shots[k];
        if (!project || !dir || !stamp) return [];
        const url = fileUrl(project, `${dir}/${k}.png`);
        return [[k, `${url}${url.includes("?") ? "&" : "?"}t=${stamp}`]];
      }),
    ),
    fonts: Object.fromEntries(u.fonts.map((f) => [f, project ? fileUrl(project, f) : ""])),
  };
}
