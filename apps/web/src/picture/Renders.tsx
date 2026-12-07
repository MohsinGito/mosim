import { useEffect, useRef } from "react";
import { rpc } from "@/data/core";
import { topics, useOpenProjectId, useThumbs } from "@/data/project";
import { useTopic } from "@/data/topics";
import type { PicActivity } from "@/generated/PicActivity";
import type { PicDoc } from "@/generated/PicDoc";
import type { PictureFormat } from "@/generated/PictureFormat";
import type { RenderAsk } from "@/generated/RenderAsk";
import type { ThumbsState } from "@/generated/ThumbsState";
import { blobBase64 } from "@/lib/image";
import { designFiles, mainName, useFormats } from "./DesignPanels";
import { isDesign, sizesOf } from "./design";
import { PictureEngine } from "./engine/engine";
import { docUrls } from "./usePicture";

const TYPES: Record<string, { mime: string; ext: string }> = {
  png: { mime: "image/png", ext: "png" },
  jpg: { mime: "image/jpeg", ext: "jpg" },
  webp: { mime: "image/webp", ext: "webp" },
};

const stemOf = (p: string) =>
  (p.split("/").pop() ?? p)
    .replace(/\.[^.]+$/, "")
    .replace(/[^A-Za-z0-9_.-]+/g, "-")
    .replace(/^[-.]+/, "") || "picture";

/** The sizes an export asked for: ids (`main` for the design's own size) or `all`; default main. */
export function pickSizes(doc: PicDoc, format: PictureFormat | null, asked?: string[]) {
  const all = sizesOf(doc, mainName(doc, format));
  if (asked?.includes("all")) return all;
  const ids = asked?.length ? asked : ["main"];
  return ids.map((id) => {
    const s = all.find((x) => (x.id ?? "main") === id);
    if (!s) {
      const have = all.map((x) => x.id ?? "main").join(", ");
      throw new Error(`no size "${id}": this design has ${have}`);
    }
    return s;
  });
}

/**
 * Draws pictures agents ask for (`mosim pic export` / `save`) while Mosim's window is open: the
 * engine (Rust) keeps the document, but only the window can draw it. Mounted once; draws off
 * screen, whether the picture is open or not.
 */
export function PictureRenders() {
  const project = useOpenProjectId();
  const activity = useTopic<PicActivity>(project ? topics.part(project, "pictures") : null);
  const thumbs = useThumbs();
  const formats = useFormats();
  const taken = useRef(new Set<string>());
  useEffect(() => {
    if (!project) return;
    for (const ask of activity?.renders ?? []) {
      if (taken.current.has(ask.id)) continue;
      taken.current.add(ask.id);
      void draw(project, ask, thumbs, formats);
    }
  }, [project, activity, thumbs, formats]);
  return null;
}

async function draw(
  project: string,
  ask: RenderAsk,
  thumbs: ThumbsState | undefined,
  formats: PictureFormat[],
) {
  const engine = new PictureEngine();
  try {
    const st = await rpc("picture.open", { project, image: ask.image });
    const doc = st.doc;
    engine.setDoc(doc, docUrls(project, doc, st.blobs, thumbs));
    const stem = stemOf(st.image);
    let files: { name: string; blob: Blob }[] = [];
    if (ask.save) {
      // The picture is the main size, first versions, main language (as the editor saves it).
      const { blob } = await engine.ask<"export">({
        t: "exportDoc",
        doc,
        scale: 1,
        type: "image/png",
      });
      files = [{ name: `${stem}.png`, blob }];
    } else if (isDesign(doc)) {
      const format = formats.find((f) => f.id === doc.format) ?? null;
      files = (await designFiles(engine, doc, format, stem, pickSizes(doc, format, ask.sizes)))
        .files;
    } else {
      const type = TYPES[ask.format ?? "png"] ?? TYPES.png;
      if (!type) throw new Error(`can't export ${ask.format}`);
      for (const s of ask.scales) {
        const { blob } = await engine.ask<"export">({
          t: "exportDoc",
          doc,
          scale: s,
          type: type.mime,
          ...(type.mime === "image/png" ? {} : { quality: 0.92 }),
          ...(type.mime === "image/jpeg" && !doc.background ? { background: "#ffffff" } : {}),
        });
        files.push({ name: `${stem}${s !== 1 ? `@${s}x` : ""}.${type.ext}`, blob });
      }
    }
    await rpc("picture.rendered", {
      project,
      id: ask.id,
      files: await Promise.all(
        files.map(async (f) => ({ name: f.name, data: await blobBase64(f.blob) })),
      ),
    });
  } catch (e) {
    await rpc("picture.rendered", { project, id: ask.id, error: (e as Error).message }).catch(
      () => {},
    );
  } finally {
    engine.destroy();
  }
}
