import { useEffect } from "react";
import { rpc } from "@/data/core";
import { useOpenProjectId, useStudioExports, useStudioStills } from "@/data/project";
import type { StillsAsk } from "@/generated/StillsAsk";
import { blobBase64 } from "@/lib/image";
import { ExportPreviewer, takeAgentJobs } from "./engine/exports";
import { fillDoc } from "./engine/ops";

/**
 * Does the video work agents ask for while Mosim's window is open: renders their exports
 * (`mosim video export`) and draws stills of their edits (`mosim video look`).
 */
export function AgentExports() {
  const project = useOpenProjectId();
  const jobs = useStudioExports();
  const stills = useStudioStills();
  useEffect(() => {
    if (project && jobs) takeAgentJobs(project, jobs);
  }, [project, jobs]);
  useEffect(() => {
    if (!project) return;
    for (const ask of stills ?? []) {
      if (drawn.has(ask.id)) continue;
      drawn.add(ask.id);
      void drawStills(project, ask);
    }
  }, [project, stills]);
  return null;
}

/** Still asks this window has taken, so each is drawn once. */
const drawn = new Set<string>();

/** Draws an edit at each asked time, as the export would, and hands the pictures to the core. */
export async function drawStills(project: string, ask: StillsAsk) {
  const previewer = new ExportPreviewer();
  try {
    const state = await rpc("studio.edit", { project, id: ask.edit });
    const doc = fillDoc(state.doc);
    const output = {
      width: doc.settings.width,
      height: doc.settings.height,
      fit: "whole" as const,
    };
    const files: string[] = [];
    // One at a time: the worker draws on one canvas.
    for (const t of ask.times) {
      files.push(await blobBase64(await previewer.still(project, doc, output, t, ask.maxWidth)));
    }
    await rpc("studio.stillsDrawn", { project, id: ask.id, files });
  } catch (e) {
    await rpc("studio.stillsDrawn", { project, id: ask.id, error: (e as Error).message }).catch(
      () => {},
    );
  } finally {
    previewer.destroy();
  }
}
