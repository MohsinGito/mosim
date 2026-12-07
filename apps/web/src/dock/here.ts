import { useEffect } from "react";
import { usePointing } from "@/areas/releases/pointing";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { usePlace } from "./context";

/** How long the place must hold before Mosim tells the agent's hook about it. */
const SETTLE_MS = 300;

/**
 * Mounts [`useHereSync`] on its own, beside the areas, never above them: the place changes
 * with every selection, and a parent that re-renders on it would re-render the area too (Play
 * selects again on each render, which looped).
 */
export function HereSync(): null {
  useHereSync();
  return null;
}

/**
 * Keeps Mosim's "where you are" line (doc 31) up to date for the agent's terminal: each time the
 * place changes, the one sentence is saved for the CLI's prompt hook, which adds it to the next
 * message typed there when it changed. Mounted once, whether the dock is open or not.
 */
export function useHereSync() {
  const project = useProjectId();
  // What they picked on a board goes along: their words are about it.
  const board = usePointing((s) => s.pointing);
  // The place is a new object on each render: it changes when its words do.
  const here = JSON.stringify({ ...usePlace().here, ...(board ? { board } : {}) });
  useEffect(() => {
    if (!project) return;
    const t = setTimeout(() => {
      rpc("here.set", { project, here: JSON.parse(here) }).catch(() => {
        // Best effort: the next change sends it again.
      });
    }, SETTLE_MS);
    return () => clearTimeout(t);
  }, [project, here]);
}
