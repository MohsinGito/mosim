import { showInDock } from "@/dock/ask";

/** Opens a Start session's chat in Ask Mosim. */
export function openInDock(project: string | null, session: string) {
  if (project) showInDock(project, `session:${session}`);
}
