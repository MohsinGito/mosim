import type { Scenario } from "@/generated/Scenario";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";

/** What a task made, for its Made tab (its art's pictures come from the art requests). */
export type Made = {
  /** The Scenarios its sessions wrote or it names. */
  scenarios: Scenario[];
  /** Sounds its sessions wrote or generated (project-relative). */
  sounds: string[];
};

const SOUND = /\.(mp3|ogg|wav|m4a|aac|flac)$/i;

/** What a task made: the Scenarios its sessions wrote or its touches name, and its sounds. */
export function taskMade(
  task: Task,
  ctx: { scenarios: readonly Scenario[]; sessions: readonly SessionRecord[] },
): Made {
  const written = [...new Set(ctx.sessions.flatMap((s) => (s.task === task.id ? s.touched : [])))];
  const wrote = new Set(written);
  const named = new Set(
    task.touches.filter((r) => r.startsWith("scenario:")).map((r) => r.slice(9)),
  );
  return {
    scenarios: ctx.scenarios.filter((s) => wrote.has(s.path) || named.has(s.id)),
    sounds: written.filter((f) => SOUND.test(f)),
  };
}
