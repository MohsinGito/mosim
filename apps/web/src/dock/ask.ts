import type { Job } from "@/areas/shared/JobDialog";
import { startSession } from "@/areas/shared/Session";
import type { SessionRecord } from "@/generated/SessionRecord";
import { useApp } from "@/stores/app";
import { chatKey, useDock } from "./store";

/**
 * Opens Ask Mosim with a job picked (a button like "Balance this"): the user says what they want
 * and the dock sends it with the job's task and where they are.
 */
export function askMosim(job: Job) {
  useDock.getState().setPreset({ ...job, area: useApp.getState().route.area });
  useApp.getState().toggleDock(true);
  requestAnimationFrame(() => document.getElementById("dock-input")?.focus());
}

/**
 * Runs a job a button picked (Draw it, Set up live ops) in Ask Mosim: one that asks for words
 * waits for them in the input; the rest start now, each in a chat of its own.
 */
export async function runJob(job: Job) {
  if (job.ask) {
    askMosim(job);
    return;
  }
  const project = useApp.getState().projectId;
  if (!project) return;
  const record = await startSession({
    project,
    title: job.title,
    request: {
      section: job.section,
      job: job.job,
      targets: job.targets ?? [],
      task: job.task,
      attachments: job.attachments ?? [],
      mentions: [],
      checklist: job.checklist ?? [],
    },
    ...(job.item ? { item: job.item } : {}),
    ...(job.card ? { card: job.card } : {}),
    ...(job.forTask ? { forTask: job.forTask } : {}),
    ...(job.media ? { media: job.media } : {}),
  });
  if (record) showInDock(project, `session:${record.id}`, record);
}

/**
 * Shows a chat in Ask Mosim and opens it: the newest session of `ref` (a task, a release's plan,
 * `session:<id>`), live as it works. `record`, when the caller just started one, is that chat's
 * session from now on (a reply there continues it).
 */
export function showInDock(project: string, ref: string, record?: SessionRecord) {
  const dock = useDock.getState();
  const chat = chatKey(project, ref, "");
  if (record) dock.link(chat, record.id);
  dock.show(chat);
  useApp.getState().toggleDock(true);
}

/** Shows a task's agent in Ask Mosim: the session it continues, or the one it starts next. */
export function showTask(project: string, task: string) {
  showInDock(project, `task:${task}`);
}

/** Opens a plain terminal (a PTY) in the dock. */
export function showTerminal(pty: string) {
  const project = useApp.getState().projectId;
  useDock.getState().show(chatKey(project, `pty:${pty}`, ""));
  useApp.getState().toggleDock(true);
}
