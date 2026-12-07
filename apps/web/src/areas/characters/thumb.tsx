import {
  type BodyFile,
  bodyImages,
  buildBody,
  type DrawCommand,
  drawList,
  opaqueBox,
  type Region,
  Rig,
} from "@mosim/runtime/rig";
import { useEffect, useMemo, useRef, useState } from "react";
import { useAnim, useProjectId } from "@/data/project";
import { Spinner } from "@/kit";
import { Box } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { boxRegion, characterPath } from "./rig/assets";
import { cachedThumb, pictureOf, thumb } from "./rig/thumbs";

/** A rig's still, drawn from its body file (images read for the draw only, then dropped). */
export function RigThumb({ id, small }: { id: string; small?: boolean }) {
  const project = useProjectId();
  const body = useAnim(id)?.body as BodyFile | null | undefined;
  // The body's text is the key, so an edit draws a fresh thumbnail.
  const key = useMemo(
    () =>
      project && body?.joints.length
        ? `rig:${project}:${id}:${hashText(JSON.stringify(body))}`
        : null,
    [project, id, body],
  );
  const pictures = useRef(new Map<string, Promise<HTMLImageElement | null>>());
  const picture = (rel: string) => {
    let p = pictures.current.get(rel);
    if (!p) {
      p = pictureOf(fileUrl(project ?? "", characterPath(id, rel)));
      pictures.current.set(rel, p);
    }
    return p;
  };
  const url = useThumb(
    key,
    async () => {
      if (!body) return [];
      const rig = new Rig(buildBody(body).rig);
      rig.update(0, "off");
      const regions = new Map<string, Region>();
      await Promise.all(
        bodyImages(body).map(async (rel) => {
          const img = await picture(rel);
          if (img)
            regions.set(rel, boxRegion(rel, img.naturalWidth, img.naturalHeight, boxOf(img)));
        }),
      );
      return drawList(rig, (img) => regions.get(img));
    },
    picture,
  );
  if (body && !body.joints.length)
    return (
      <Box className={small ? "size-3.5 text-faint" : "size-7 text-faint"} strokeWidth={1.4} />
    );
  return <ThumbImage url={url} small={small} />;
}

/** An image's opaque box, like the editor's part regions. */
function boxOf(img: HTMLImageElement): [number, number, number, number] | null {
  const c = document.createElement("canvas");
  c.width = img.naturalWidth;
  c.height = img.naturalHeight;
  const ctx = c.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  const { data } = ctx.getImageData(0, 0, c.width, c.height);
  return opaqueBox({ width: c.width, height: c.height, data });
}

/** A tile's thumbnail URL: undefined while drawing, null when there is nothing to draw. */
export function useThumb(
  key: string | null,
  list: () => DrawCommand[] | Promise<DrawCommand[]>,
  page: (page: string) => Promise<TexImageSource | null>,
  persist = false,
): string | null | undefined {
  const [state, setState] = useState<{ key: string | null; url: string | null | undefined }>(
    () => ({ key, url: key ? (cachedThumb(key) ?? undefined) : undefined }),
  );
  const job = useRef({ list, page });
  job.current = { list, page };
  useEffect(() => {
    if (!key) return;
    let live = true;
    const hit = cachedThumb(key);
    if (hit) {
      setState({ key, url: hit });
      return;
    }
    setState((s) => (s.key === key ? s : { key, url: undefined }));
    // Tiles scrolled past quickly unmount before their turn and never draw.
    const timer = setTimeout(() => {
      thumb(key, {
        list: () => job.current.list(),
        page: (p) => job.current.page(p),
        persist,
      }).then(
        (url) => live && setState({ key, url }),
        () => live && setState({ key, url: null }),
      );
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [key, persist]);
  return state.key === key ? state.url : undefined;
}

/** A thumbnail filling its tile; `small` for a list row's avatar. */
export function ThumbImage({
  url,
  small,
}: {
  url: string | null | undefined;
  small?: boolean | undefined;
}) {
  if (url === undefined) return small ? null : <Spinner />;
  if (url === null)
    return (
      <Box className={small ? "size-3.5 text-faint" : "size-7 text-faint"} strokeWidth={1.4} />
    );
  return (
    <img
      src={url}
      alt=""
      className={cn("absolute inset-0 h-full w-full object-contain", small ? "p-0.5" : "p-3")}
    />
  );
}

/** A short stable hash (FNV-1a) for cache keys. */
export function hashText(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}
