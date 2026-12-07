import { type DragEvent, useCallback } from "react";
import { toast } from "sonner";
import { useProject, useProjectId } from "@/data/project";
import type { ResolveFile } from "@/kit";
import { coreUrls } from "@/lib/core";

/** A drag carrying a project file's path (an art image): the dock puts it in the text as `@name`. */
export const MOSIM_FILE = "application/x-mosim-file";

/** A drag carrying a ref (`character:hero`, `part:hero/head`, `file:<path>`): the dock attaches it
 * like an `@` pick, and the agent is told what it is and where its files are. */
export const MOSIM_REF = "application/x-mosim-ref";

/** The name a dragged ref shows by in the dock. */
export const MOSIM_LABEL = "application/x-mosim-label";

/**
 * Props that make a card draggable into Ask Mosim as `ref`, shown as `label`. Spread them on the
 * card's element; a card that already drags (reordering) calls `setRef` in its own handler.
 */
export function dragRef(ref: string, label?: string) {
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => setRef(e.dataTransfer, ref, label),
  };
}

/**
 * A Mosim item dropped on a terminal or a field (`actor:spiky`, `task:t3`), named to the agent by
 * its ref; null for a file (`file:<path>`, which goes in by its path) or anything else.
 */
export function itemRef(ref: string): string | null {
  return ref && !ref.startsWith("file:") && /^[a-z]+:\S+$/.test(ref) ? ref : null;
}

/** Puts `ref` (and its name) on a drag. */
export function setRef(data: DataTransfer, ref: string, label?: string) {
  data.setData(MOSIM_REF, ref);
  if (label) data.setData(MOSIM_LABEL, label);
  data.effectAllowed = "copyMove";
}

/** Saves a file for the agent (`PUT /attach/<project>`) and resolves to its project path. */
export async function uploadAttachment(project: string, file: File): Promise<string> {
  const query = new URLSearchParams({ name: file.name || "pasted.png" });
  if (coreUrls.token) query.set("token", coreUrls.token);
  const response = await fetch(`${coreUrls.http}/attach/${encodeURIComponent(project)}?${query}`, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  });
  if (!response.ok)
    throw new Error((await response.text()) || `Attach failed (${response.status})`);
  return ((await response.json()) as { path: string }).path;
}

/** The name a file is shown by: its last segment, without a saved attachment's time prefix. */
export function fileLabel(path: string): string {
  const base =
    path
      .replace(/[/\\]+$/, "")
      .split(/[/\\]/)
      .at(-1) ?? path;
  return base.replace(/^\d+-/, "");
}

/** Where a dropped file is on disk, from the desktop app (`""` in a browser or for pasted data). */
export function diskPath(file: File): string {
  try {
    return window.mosim?.pathForFile(file) ?? "";
  } catch {
    return "";
  }
}

/**
 * Finds a dropped file's full path: where it already is on disk (desktop), else a copy saved to
 * `.mosim/local/attachments/` (pasted images, the browser). A browser can't send folders.
 */
export function useResolveFile(): ResolveFile {
  const projectId = useProjectId();
  const root = useProject()?.root;
  return useCallback(
    (file, folder) => {
      const path = diskPath(file);
      if (path) return path;
      if (folder) {
        toast.info(`${file.name}: folders can be dropped in the desktop app.`);
        return null;
      }
      if (!projectId) return null;
      return uploadAttachment(projectId, file)
        .then((rel) => (root ? `${root.replace(/[/\\]+$/, "")}/${rel}` : rel))
        .catch((e: Error) => {
          toast.error(`${file.name}: ${e.message}`);
          return null;
        });
    },
    [projectId, root],
  );
}
