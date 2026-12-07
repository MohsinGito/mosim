import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { showTask } from "@/dock/ask";
import type { Task } from "@/generated/Task";
import { Textarea } from "@/kit";
import { Sparkles } from "@/kit/icons";

/**
 * A blocked task's two ways on: "Fixed, continue" (once every question has an answer) clears its
 * blockers and its session goes on with the answers; "Approve anyway" accepts it with them left
 * open (noted in the release log).
 */
export function useBlockerActions(task: Task) {
  const projectId = useProjectId();
  const [answers, setAnswers] = useState<string[]>([]);
  const [continuing, setContinuing] = useState(false);
  const [approving, setApproving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new task starts empty
  useEffect(() => setAnswers([]), [task.id]);
  const setAnswer = (i: number, text: string) =>
    setAnswers((a) => {
      const next = [...a];
      next[i] = text;
      return next;
    });
  const ready = task.blocked.every((_, i) => answers[i]?.trim());
  const fixed = async () => {
    if (!projectId) return;
    setContinuing(true);
    try {
      const note = task.blocked
        .map((b, i) => `${b.text}\nAnswer: ${answers[i]?.trim() ?? ""}`)
        .join("\n\n");
      await rpc("task.unblock", { project: projectId, id: task.id, ...(note ? { note } : {}) });
      setAnswers([]);
      showTask(projectId, task.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setContinuing(false);
    }
  };
  const approve = async () => {
    if (!projectId) return;
    setApproving(true);
    try {
      const out = await rpc("task.accept", { project: projectId, id: task.id });
      toast.success(`${task.title} is done`, {
        description: out.commit ? `Committed ${out.commit}` : undefined,
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setApproving(false);
    }
  };
  return { answers, setAnswer, ready, fixed, approve, continuing, approving };
}

/** Each question on its own card with its own answer box; "Use" puts the agent's suggestion in it. */
export function BlockerList({
  task,
  answers,
  onAnswer,
}: {
  task: Task;
  answers: string[];
  onAnswer: (i: number, answer: string) => void;
}) {
  return (
    <ul className="grid min-w-0 gap-3">
      {task.blocked.map((b, i) => (
        <li
          key={b.text}
          className="grid min-w-0 gap-1.5 rounded-[var(--radius-control)] border border-line bg-surface-2 px-3 py-2.5 text-sm"
        >
          <span className="break-words text-fg">{b.text}</span>
          {b.fix ? <span className="break-words text-xs text-muted">Fix: {b.fix}</span> : null}
          {b.suggest ? (
            <span className="flex min-w-0 items-start gap-1.5 rounded-[var(--radius-control)] bg-iris/10 px-2 py-1 text-xs text-iris-2">
              <Sparkles className="mt-px size-3 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1 break-words">Suggested: {b.suggest}</span>
              <button
                type="button"
                onClick={() => onAnswer(i, b.suggest ?? "")}
                className="shrink-0 font-medium text-iris hover:underline"
              >
                Use
              </button>
            </span>
          ) : null}
          <Textarea
            rows={2}
            value={answers[i] ?? ""}
            onChange={(e) => onAnswer(i, e.target.value)}
            placeholder={
              b.suggest ? "Your answer, or Use the suggestion" : "Your answer or what you did"
            }
            aria-label="Your answer"
            className="bg-surface"
          />
        </li>
      ))}
    </ul>
  );
}
