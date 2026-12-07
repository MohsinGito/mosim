import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { showTask } from "@/dock/ask";
import type { Task } from "@/generated/Task";
import { Textarea } from "@/kit";
import { CircleAlert, Sparkles } from "@/kit/icons";
import { cn } from "@/lib/utils";

/**
 * A blocked task's two ways on: "Fixed, continue" clears its blockers and its session goes on
 * with `answer` (shown in Ask Mosim); "Approve anyway" accepts it with them left open (noted in the release log).
 */
export function useBlockerActions(task: Task) {
  const projectId = useProjectId();
  const [answer, setAnswer] = useState("");
  const [continuing, setContinuing] = useState(false);
  const [approving, setApproving] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new task starts empty
  useEffect(() => setAnswer(""), [task.id]);
  const fixed = async () => {
    if (!projectId) return;
    setContinuing(true);
    try {
      const note = answer.trim();
      await rpc("task.unblock", { project: projectId, id: task.id, ...(note ? { note } : {}) });
      setAnswer("");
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
  return { answer, setAnswer, fixed, approve, continuing, approving };
}

/**
 * The blockers with the agent's suggested answers ("Use" puts one in the answer), and the answer
 * box "Fixed, continue" sends. `dense` for the Board card.
 */
export function BlockerList({
  task,
  answer,
  onAnswer,
  dense = false,
}: {
  task: Task;
  answer: string;
  onAnswer: (answer: string) => void;
  dense?: boolean;
}) {
  const use = (suggest: string) => {
    const now = answer.trim();
    if (now.includes(suggest)) return;
    onAnswer(now ? `${now}\n${suggest}` : suggest);
  };
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
      <ul className="grid min-w-0 gap-2">
        {task.blocked.map((b) => (
          <li
            key={b.text}
            className={cn(
              "flex min-w-0 items-start gap-2",
              dense ? "text-xs leading-4" : "text-sm",
            )}
          >
            {dense ? (
              <CircleAlert className="mt-px size-3.5 shrink-0 text-warn" aria-hidden />
            ) : null}
            <span className="grid min-w-0 gap-0.5">
              <span className="break-words text-fg">{b.text}</span>
              {b.fix ? (
                <span className={cn("break-words text-muted", !dense && "text-xs")}>
                  Fix: {b.fix}
                </span>
              ) : null}
              {b.suggest ? (
                <span
                  className={cn(
                    "pointer-events-auto mt-0.5 flex min-w-0 items-start gap-1.5 rounded-[var(--radius-control)] bg-iris/10 px-2 py-1 text-iris-2",
                    !dense && "text-xs",
                  )}
                >
                  <Sparkles className="mt-px size-3 shrink-0" aria-hidden />
                  <span className="min-w-0 flex-1 break-words">Suggested: {b.suggest}</span>
                  <button
                    type="button"
                    onClick={() => use(b.suggest ?? "")}
                    className="shrink-0 font-medium text-iris hover:underline"
                  >
                    Use
                  </button>
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      <Textarea
        rows={2}
        value={answer}
        onChange={(e) => onAnswer(e.target.value)}
        placeholder={
          task.blocked.some((b) => b.suggest)
            ? "Your answer, or Use the suggestion"
            : "Your answer or what you did"
        }
        aria-label="Your answer"
        className={cn("pointer-events-auto bg-surface", dense && "text-xs")}
      />
    </div>
  );
}
