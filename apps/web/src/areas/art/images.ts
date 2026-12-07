import { useMemo } from "react";
import { useProject, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { ArtRequest } from "@/generated/ArtRequest";
import { fileName } from "@/lib/utils";
import { useApp } from "@/stores/app";

/** One picture the game ships, with what kind it is. */
export type GameImage = {
  /** Project-relative file. */
  path: string;
  /** Relative to the game's images folder (what content refers to as `asset:<rel>`). */
  rel: string;
  width: number | null;
  height: number | null;
  /** File size. */
  bytes: number;
  /** The art request that made it, when one targets this file. */
  request: ArtRequest | undefined;
};

/**
 * Every picture in the game's images folder (anywhere outside `.mosim/` when the project names
 * none), with its kind and the art request that made it. Undefined while loading.
 */
export function useGameImages(art: ArtRequest[] | undefined): GameImage[] | undefined {
  const projectId = useProjectId();
  const dir = useProject()?.config.assets.images;
  const assets = useRpc("index.assets", projectId ? { project: projectId } : null);
  return useMemo(() => {
    if (!assets.data) return undefined;
    const inside = (p: string) => (dir ? p.startsWith(`${dir}/`) : !p.startsWith(".mosim/"));
    return assets.data
      .filter((a) => a.kind === "image" && inside(a.path))
      .map((a) => {
        const rel = dir ? a.path.slice(dir.length + 1) : a.path;
        return {
          path: a.path,
          rel,
          width: a.width,
          height: a.height,
          bytes: Number(a.bytes),
          request: madeBy(art, a.path, rel),
        };
      });
  }, [assets.data, dir, art]);
}

/**
 * Art requests still landing: drawing, or drawn but none of their pictures used anywhere yet (the
 * game's images, a character's folder, a design board). They show under their kind beside the
 * game's art.
 */
export function useLanding(
  art: ArtRequest[] | undefined,
  images: GameImage[] | undefined,
): ArtRequest[] {
  const projectId = useProjectId();
  const assets = useRpc("index.assets", projectId ? { project: projectId } : null);
  return useMemo(() => {
    if (!art || !images || !assets.data) return [];
    const landed = new Set(images.map((i) => i.request?.id).filter(Boolean));
    const used = new Set(
      assets.data
        .filter((a) => a.kind === "image" && !a.path.startsWith(".mosim/art/"))
        .map((a) => a.path.split("/").pop()),
    );
    return art.filter(
      (r) =>
        !landed.has(r.id) &&
        !(r.versions[0]?.images.some((i) => used.has(i.split("/").pop())) ?? false),
    );
  }, [art, images, assets.data]);
}

/**
 * The art request a game image came from: the one that targets it, else one whose newest
 * pictures have its file name (`mosim art use` keeps the names).
 */
function madeBy(art: ArtRequest[] | undefined, path: string, rel: string): ArtRequest | undefined {
  const name = path.split("/").pop();
  return (
    art?.find((r) => r.target && (r.target === rel || path.endsWith(`/${r.target}`))) ??
    art?.find((r) => r.versions[0]?.images.some((i) => i.split("/").pop() === name))
  );
}

/** The art overlay's id for a plain picture no request made: `file:<project-relative path>`. */
export function plainArtId(path: string): string {
  return `file:${path}`;
}

/**
 * A plain picture shaped as a request with it as its only reference, so the art viewer shows it
 * the same way (nothing to redraw or save over: it was never drawn by a request).
 */
export function plainArt(id: string): ArtRequest | undefined {
  if (!id.startsWith("file:")) return undefined;
  const path = id.slice("file:".length);
  return {
    id,
    path,
    title: fileName(path),
    prompt: "",
    size: null,
    slot: { for: null, node: null, under: null, meaning: null },
    version: 0,
    status: "done",
    folder: path.split("/").slice(-2, -1)[0] ?? "",
    target: null,
    created: null,
    references: [path],
    versions: [],
    modified: 0,
  };
}

/** Opens the art request that made a picture on the editor, on that picture (or `image`). */
export function useOpenMade() {
  const openArt = useApp((s) => s.openArt);
  return (i: GameImage, image?: string) => {
    const req = i.request;
    // A picture no request made (put there by hand or by an agent) opens on its own.
    if (!req) return openArt(plainArtId(i.path), i.path);
    const made =
      image ?? req.versions.flatMap((v) => v.images).find((p) => fileName(p) === fileName(i.path));
    openArt(req.id, made);
  };
}
