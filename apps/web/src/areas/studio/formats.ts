import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useRpc } from "@/data/queries";
import { type Attached, useDock } from "@/dock/store";
import type { StudioFormat } from "@/generated/StudioFormat";
import { useApp } from "@/stores/app";
import { type OpenFile, useStudioTabs } from "./items";

/*
 * Studio's formats (plan `studio-content`, Phase 5): every kind of thing Studio makes, as the
 * engine's format plugins list them, with the illustrated picture each Make card shows. The
 * pictures are app assets (`cards/<format>.svg`), the same in every project.
 */

const ART = import.meta.glob<string>("./cards/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

/** A format's card picture, if it has one. */
export function cardArt(id: string): string | undefined {
  return ART[`./cards/${id}.svg`];
}

/** Every format, in the Make cards' order. */
export function useStudioFormats(): StudioFormat[] {
  const q = useRpc("studio.formats", {}, { staleTime: Number.POSITIVE_INFINITY });
  return q.data ?? [];
}

/** Opens a file, edit or playable in its Studio tab. */
export function openInStudio(project: string, file: OpenFile) {
  useStudioTabs.getState().add(project, file);
  useApp.getState().navigate("studio", [file.kind, file.path]);
}

const STUDIO = ".mosim/studio/";

/** The folder a project-relative file is in, ending in `/`. */
const folderOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);

/**
 * Starts something from a format by hand, straight away: a design with every size it needs, a
 * video edit in its shape, a playable, or the Sound page. Answers the work it made.
 */
export async function makeFrom(project: string, f: StudioFormat): Promise<Attached | undefined> {
  try {
    if (f.editor === "picture") {
      const p = await rpc("picture.create", { project, format: f.id });
      openInStudio(project, { kind: "picture", path: p.image });
      return { name: f.name, kind: "picture", path: p.image, folder: folderOf(p.image) };
    }
    if (f.editor === "sound") {
      useApp.getState().navigate("play", [], { bottom: "audio" });
      return { name: f.name, kind: "sound" };
    }
    if (f.editor === "video") {
      const s = await rpc("studio.editCreate", {
        project,
        name: f.name,
        media: [],
        format: f.id,
      });
      openInStudio(project, { kind: "edit", path: s.id });
      return { name: f.name, kind: "edit", path: s.id, folder: `${STUDIO}edits/${s.id}/` };
    }
    const p = await rpc("playable.create", { project, name: f.name });
    openInStudio(project, { kind: "playable", path: p.id });
    return { name: f.name, kind: "playable", path: p.id, folder: `${STUDIO}${p.id}/` };
  } catch (e) {
    toast.error((e as Error).message);
    return undefined;
  }
}

/**
 * A Make card: makes its work, then opens the agent dock on it with the work `@`-named at the
 * prompt and what the card is for, ending where the user types what they want.
 */
export async function makeWithAgent(project: string, f: StudioFormat): Promise<void> {
  const work = await makeFrom(project, f);
  if (!work) return;
  const at = work.folder ? `@${work.folder} ` : "";
  const what = f.summary ? `${f.name} (${f.summary})` : f.name;
  const where = work.folder ? " in this Studio work" : "";
  useDock.getState().setStudioAsk({
    title: f.name,
    prompt: `${at}New ${what} to make${where}. Enter your request here: `,
    work,
  });
  useApp.getState().toggleDock(true);
}
