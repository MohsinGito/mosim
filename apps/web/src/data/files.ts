import type { JsonObject } from "@mosim/runtime";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import type { FileVersions } from "@/generated/FileVersions";
import { fileUrl, parseFileUrl, setFileVersions } from "@/lib/core";
import { rpc, useSocketStatus } from "./core";
import {
  topics,
  useContent,
  useDirection,
  useDocs,
  useOpenProjectId,
  useProjectId,
} from "./project";
import { useRpc } from "./queries";
import { useTopic } from "./topics";

/** Reads and parses a project JSON file. Refreshes when the core reports content changes. */
export function useJsonFile<T = JsonObject>(
  path: string | null,
): { data: T | undefined; error: string | undefined; loading: boolean } {
  const projectId = useProjectId();
  const file = useRpc("file.read", projectId && path ? { project: projectId, path } : null);
  return useMemo(() => {
    if (!file.data) return { data: undefined, error: file.error?.message, loading: file.isLoading };
    try {
      return { data: JSON.parse(file.data.text) as T, error: undefined, loading: false };
    } catch (e) {
      return { data: undefined, error: `Invalid JSON: ${(e as Error).message}`, loading: false };
    }
  }, [file.data, file.error, file.isLoading]);
}

/** Reads several JSON files at once (kit components). */
export function useJsonFiles(paths: string[]): Record<string, JsonObject> {
  const projectId = useProjectId();
  const status = useSocketStatus();
  return useQueries({
    queries: paths.map((path) => ({
      queryKey: ["file.read", { project: projectId, path }],
      queryFn: () => rpc("file.read", { project: projectId ?? "", path }),
      enabled: Boolean(projectId) && status === "open",
      staleTime: 2_000,
    })),
    combine: (results) => {
      const out: Record<string, JsonObject> = {};
      results.forEach((r, i) => {
        const path = paths[i];
        if (!r.data || !path) return;
        try {
          out[path] = JSON.parse(r.data.text) as JsonObject;
        } catch {
          // an invalid file is reported by the schema check
        }
      });
      return out;
    },
  });
}

/**
 * Re-reads open files whenever the core pushes a change, so previews follow edits made in an
 * editor, by an agent, or by Mosim itself. Mounted once in the shell.
 */
export function useFileRefresh() {
  const client = useQueryClient();
  const content = useContent();
  const direction = useDirection();
  const docs = useDocs();
  useFreshPictures();
  // biome-ignore lint/correctness/useExhaustiveDependencies: the topics are the trigger, not inputs
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["file.read"] });
    void client.invalidateQueries({ queryKey: ["economy.files"] });
    void client.invalidateQueries({ queryKey: ["economy.reference"] });
    void client.invalidateQueries({ queryKey: ["index.where"] });
    void client.invalidateQueries({ queryKey: ["kit.affects"] });
    // Cards on boards are drawn from the files they show.
    void client.invalidateQueries({ queryKey: ["board.card"] });
  }, [client, content, direction, docs]);
}

/**
 * Keeps pictures current when their file changes under the same name (an agent redraws the art):
 * new `fileUrl`s carry the file's version, and pictures already on screen load the new one.
 */
function useFreshPictures() {
  const client = useQueryClient();
  const projectId = useOpenProjectId();
  const files = useTopic<FileVersions>(projectId ? topics.part(projectId, "files") : null);
  const seen = useRef<{ project: string; versions: Record<string, number> } | null>(null);
  useEffect(() => {
    if (!projectId || !files) return;
    // The core sends every file's version each time; only the ones that differ from the last
    // push changed (or were removed).
    const before = seen.current?.project === projectId ? seen.current.versions : null;
    const changed = new Set<string>();
    if (before) {
      for (const [path, v] of Object.entries(files.versions)) {
        if (before[path] !== v) changed.add(path);
      }
      for (const path of Object.keys(before)) {
        if (!(path in files.versions)) changed.add(path);
      }
    }
    seen.current = { project: projectId, versions: files.versions };
    setFileVersions(projectId, files.versions);
    if (before && changed.size === 0) return;
    // A picture added, redrawn or removed changes the game's image list (the Art tab).
    void client.invalidateQueries({ queryKey: ["index.assets"] });
    void client.invalidateQueries({ queryKey: ["art.sheets"] });
    // Any file added, changed or removed: the Code area's file list and open files follow.
    void client.invalidateQueries({ queryKey: ["code.files"] });
    void client.invalidateQueries({ queryKey: ["code.dir"] });
    void client.invalidateQueries({
      queryKey: ["file.read"],
      predicate: (q) => {
        if (!before) return true;
        const key = q.queryKey[1] as { path?: string } | undefined;
        return !key?.path || changed.has(key.path.replace(/^\.?\/+/, ""));
      },
    });
    for (const img of document.querySelectorAll("img")) {
      const file = parseFileUrl(img.src);
      if (file?.project !== projectId) continue;
      if (before && !changed.has(file.path.replace(/^\.?\/+/, ""))) continue;
      const fresh = fileUrl(projectId, file.path);
      if (fresh !== img.src) img.src = fresh;
    }
  }, [projectId, files, client]);
}
