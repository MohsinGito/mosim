import {
  type Atlas,
  type AtlasPage,
  fromSpineJson,
  parseAtlas,
  type RigData,
} from "@mosim/runtime/rig";
import { useCallback, useEffect, useState } from "react";
import { coreUrls, fileUrl } from "@/lib/core";

/** Where a Spine 4.2 rig's files are: a reference export, a demo, or a demo copied into a project. */
export interface ImportedRigSource {
  /** Cache key, unique per rig. */
  key: string;
  name: string;
  json: string;
  atlas: string;
  /** URL of an atlas page (`body_0_F_01.png`). */
  page: (page: string) => string;
}

export interface LoadedImportedRig {
  data: RigData;
  atlas: Atlas;
  /** Joints driven by dangles. */
  dangling: Set<number>;
}

/** A built-in demo, served by the core from its embedded copy. */
export function demoUrl(demo: string, path: string): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  const query = coreUrls.token ? `?token=${encodeURIComponent(coreUrls.token)}` : "";
  return `${coreUrls.http}/demo/${encodeURIComponent(demo)}/${encoded}${query}`;
}

export function demoSource(demo: string): ImportedRigSource {
  return {
    key: `demo:${demo}`,
    name: demo,
    json: demoUrl(demo, "rig.json"),
    atlas: demoUrl(demo, "rig.atlas"),
    page: (p) => demoUrl(demo, `images/${p}`),
  };
}

/** The character folder of a imported rig character (`.mosim/characters/<id>/`). */
export function characterDir(id: string): string {
  return `.mosim/characters/${id}`;
}

/** A imported rig character in the project (a demo once added): `rig.json`, `rig.atlas`, `images/`. */
export function characterSource(
  project: string,
  id: string,
  source = "rig.json",
): ImportedRigSource {
  const dir = characterDir(id);
  return {
    key: `char:${project}:${id}`,
    name: id,
    json: fileUrl(project, `${dir}/${source}`),
    atlas: fileUrl(project, `${dir}/${source.replace(/\.json$/, ".atlas")}`),
    page: (p) => fileUrl(project, `${dir}/images/${p}`),
  };
}

const cache = new Map<string, Promise<LoadedImportedRig>>();

export function loadImportedRig(source: ImportedRigSource): Promise<LoadedImportedRig> {
  let p = cache.get(source.key);
  if (!p) {
    p = (async () => {
      const [json, atlasText] = await Promise.all([
        fetch(source.json).then((r) => {
          if (!r.ok) throw new Error(`${source.name}: ${r.status}`);
          return r.json();
        }),
        fetch(source.atlas).then((r) => {
          if (!r.ok) throw new Error(`${source.name} atlas: ${r.status}`);
          return r.text();
        }),
      ]);
      const data = fromSpineJson(json, source.name);
      return {
        data,
        atlas: parseAtlas(atlasText),
        dangling: new Set(data.dangles.map((d) => d.joint)),
      };
    })();
    p.catch(() => cache.delete(source.key));
    cache.set(source.key, p);
  }
  return p;
}

/** Loads a rig; `null` while reading. */
export function useImportedRig(source: ImportedRigSource | null): {
  loaded: LoadedImportedRig | null;
  error: string | null;
} {
  const [state, setState] = useState<{
    key: string;
    loaded: LoadedImportedRig | null;
    error: string | null;
  }>({ key: "", loaded: null, error: null });
  const key = source?.key ?? "";
  // biome-ignore lint/correctness/useExhaustiveDependencies: the key identifies the source
  useEffect(() => {
    if (!source) return;
    let live = true;
    setState({ key, loaded: null, error: null });
    loadImportedRig(source).then(
      (loaded) => live && setState({ key, loaded, error: null }),
      (e: Error) => live && setState({ key, loaded: null, error: e.message }),
    );
    return () => {
      live = false;
    };
  }, [key]);
  return state.key === key ? state : { loaded: null, error: null };
}

/** A page image, or why there is none: still loading, failed to load, or not the page's picture. */
type PageImage = HTMLImageElement | "loading" | "failed" | "wrong";
const textures = new Map<string, PageImage>();

/**
 * Whether an image can be the page the atlas describes. Atlas UVs are fractions of the declared
 * size, so a smaller copy at the same shape still draws right; a placeholder (some exports ship
 * 24×24 stand-ins for 2048×368 pages) would smear one colour over every piece on the page.
 */
function fits(img: HTMLImageElement, page: AtlasPage | undefined): boolean {
  if (!page?.width || !page.height) return true;
  const sx = img.naturalWidth / page.width;
  const sy = img.naturalHeight / page.height;
  return sx >= 0.25 && Math.abs(sx - sy) <= 0.02 * sx + 2 / page.height;
}

/**
 * Atlas pages as images, loaded on first use; the stage redraws as each one arrives. `broken`
 * lists pages that failed to load or aren't their page's picture: pieces on them aren't drawn.
 */
export function usePages(
  source: ImportedRigSource,
  atlas: Atlas,
): { pageSource: (page: string) => TexImageSource | null; broken: string[] } {
  const [, setLoaded] = useState(0);
  const pageSource = useCallback(
    (page: string) => {
      const url = source.page(page);
      const hit = textures.get(url);
      if (hit instanceof HTMLImageElement) return hit;
      if (!hit) {
        const img = new Image();
        img.crossOrigin = "anonymous";
        textures.set(url, "loading");
        img.onload = () => {
          const ok = fits(
            img,
            atlas.pages.find((p) => p.name === page),
          );
          textures.set(url, ok ? img : "wrong");
          setLoaded((n) => n + 1);
        };
        img.onerror = () => {
          textures.set(url, "failed");
          setLoaded((n) => n + 1);
        };
        img.src = url;
      }
      return null;
    },
    [source, atlas],
  );
  const broken = atlas.pages
    .filter((p) => {
      const t = textures.get(source.page(p.name));
      return t === "failed" || t === "wrong";
    })
    .map((p) => p.name);
  return { pageSource, broken };
}
