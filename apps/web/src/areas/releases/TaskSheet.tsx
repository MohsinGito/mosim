import { type ReactNode, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { SkinCheck } from "@/areas/reskin/SkinCheck";
import { TaskHandConflicts } from "@/areas/shared/HandConflicts";
import { rpc } from "@/data/core";
import { useProjectId, useSessions } from "@/data/project";
import { showInDock, showTask } from "@/dock/ask";
import type { Release } from "@/generated/Release";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import type { TaskPatch } from "@/generated/TaskPatch";
import {
  Badge,
  Button,
  Disclosure,
  IconButton,
  Markdown,
  Spinner,
  Status,
  Tabs,
  Textarea,
} from "@/kit";
import { AlertTriangle, Check, Plus, Sparkles, StepForward, X } from "@/kit/icons";
import { plural } from "@/lib/utils";
import { BlockerList, useBlockerActions } from "./Blockers";
import { CommentThread } from "./Comments";
import { isBlocked, needsYou, stepLabel } from "./model";
import { PlanCanvas } from "./PlanCanvas";
import { TaskChecklist } from "./TaskChecklist";
import { TaskMade } from "./TaskMade";
import { useTaskVisuals } from "./TaskVisuals";
import { subPlan } from "./visuals";

/** A task's sessions, oldest first. */
export function useTaskSessions(task: Task): SessionRecord[] {
  const sessions = useSessions();
  return useMemo(
    () => (sessions ?? []).filter((s) => s.task === task.id).sort((a, b) => a.started - b.started),
    [sessions, task.id],
  );
}

/** One task opened (the side panel): breadcrumb, title, status, properties, why, checklist, comments. */
export function TaskSheet({
  task: card,
  release,
  onClose,
}: {
  task: Task;
  release: Release | undefined;
  onClose: () => void;
}) {
  const projectId = useProjectId();
  const cardSessions = useTaskSessions(card);
  const blockers = useBlockerActions(card);
  const visuals = useTaskVisuals(card, release);
  // The task's corner of the plan board: its `from:` items, else the board pictures it names.
  const planItems = useMemo(() => {
    const named = card.from.length
      ? card.from
      : visuals.top.flatMap((v) => (v.item ? [v.item.id] : []));
    return subPlan(release?.plan, named);
  }, [release?.plan, card.from, visuals.top]);
  const blocked = isBlocked(card);
  const [tab, setTab] = useState<"questions" | "plan" | "checklist" | "made">(
    blocked ? "questions" : "plan",
  );
  // Opens on the agent's questions while it waits on them; back to Plan once they are answered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the task or its block changes
  useEffect(() => setTab(blocked ? "questions" : "plan"), [card.id, blocked]);

  const patch = async (p: TaskPatch) => {
    if (!projectId) return;
    try {
      await rpc("task.update", { project: projectId, id: card.id, patch: p });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const runJob = async (job: string) => {
    if (!projectId) return;
    try {
      const rec = await rpc("task.run", {
        project: projectId,
        id: card.id,
        job,
      });
      showInDock(projectId, `task:${card.id}`, rec);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <>
      <div className="grid gap-2.5 border-b border-line px-4 pt-3 pb-3">
        <div className="flex items-center gap-1">
          <div className="min-w-0 flex-1">
            <Actions
              card={card}
              sessions={cardSessions}
              running={cardSessions.some((r) => r.status === "running" || r.status === "checking")}
              onJob={(j) => void runJob(j)}
              blockers={blockers}
            />
          </div>
          <IconButton icon={X} label="Close" size="sm" onClick={onClose} />
        </div>
        <Title card={card} onSave={(title) => patch({ title })} />
        <WhyField card={card} onSave={(why) => patch({ why })} />
      </div>
      <Tabs
        value={tab}
        onChange={setTab}
        className="border-b border-line px-4"
        tabs={[
          ...(blocked ? [{ value: "questions" as const, label: "Questions" }] : []),
          { value: "plan", label: "Plan" },
          { value: "checklist", label: "Checklist" },
          { value: "made", label: "Made" },
        ]}
      />
      <div className="flex min-h-0 flex-1 flex-col gap-5 overflow-auto px-4 py-4 [&>*]:shrink-0">
        {tab === "questions" ? (
          <Blockers card={card} answers={blockers.answers} onAnswer={blockers.setAnswer} />
        ) : tab === "plan" ? (
          <>
            <TaskHandConflicts task={card.id} />
            {release && planItems.length > 0 ? (
              // The board fills the tab.
              <div className="flex min-h-80 flex-1 flex-col">
                <PlanCanvas key={card.id} task={card} board={release.plan} items={planItems} />
              </div>
            ) : (
              <Comments card={card} />
            )}
            {release?.skin ? (
              <Disclosure title="Skin check" defaultOpen={false}>
                <SkinCheck skin={release.skin} />
              </Disclosure>
            ) : null}
          </>
        ) : tab === "checklist" ? (
          <TaskChecklist card={card} pictures={visuals.items} />
        ) : (
          <TaskMade task={card} release={release} />
        )}
      </div>
    </>
  );
}

/** The title: wraps (never cut), edits in place, saves on blur or Enter. */
function Title({ card, onSave }: { card: Task; onSave: (title: string) => Promise<void> }) {
  const [title, setTitle] = useState(card.title);
  useEffect(() => setTitle(card.title), [card.title]);
  const save = () => {
    const t = title.trim();
    if (t && t !== card.title) void onSave(t);
    else setTitle(card.title);
  };
  return (
    <textarea
      aria-label="Title"
      rows={1}
      value={title}
      onChange={(e) => setTitle(e.target.value.replace(/\n/g, " "))}
      onBlur={save}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          (e.target as HTMLTextAreaElement).blur();
        }
        if (e.key === "Escape") {
          setTitle(card.title);
          (e.target as HTMLTextAreaElement).blur();
        }
      }}
      className="-mx-1.5 resize-none rounded-[var(--radius-control)] bg-transparent px-1.5 py-0.5 text-[17px] leading-6 font-semibold tracking-[-0.01em] text-fg outline-none [field-sizing:content] hover:bg-surface-2 focus:bg-surface-2"
    />
  );
}

function Actions({
  card,
  sessions,
  running,
  onJob,
  blockers,
}: {
  card: Task;
  sessions: SessionRecord[];
  running: boolean;
  onJob: (job: string) => void;
  blockers: ReturnType<typeof useBlockerActions>;
}) {
  const projectId = useProjectId();
  const [busy, setBusy] = useState(false);
  const [continuing, setContinuing] = useState(false);
  const resume = async () => {
    if (!projectId) return;
    setContinuing(true);
    try {
      await rpc("task.resume", { project: projectId, id: card.id });
      showTask(projectId, card.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setContinuing(false);
    }
  };
  // Stopped or failed: it goes on in its own session; a new one would start over.
  const halted = card.status === "building" && (card.step === "stopped" || card.step === "failed");
  const step = isBlocked(card) ? null : stepLabel(card);
  const accept = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      const out = await rpc("task.accept", { project: projectId, id: card.id });
      toast.success(`${card.title} is done`, {
        description: out.commit ? `Committed ${out.commit}` : undefined,
      });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // One button for the next step.
  let main: ReactNode = null;
  if (isBlocked(card)) {
    main = (
      <Button
        size="sm"
        variant="primary"
        icon={StepForward}
        loading={blockers.continuing}
        disabled={blockers.approving || !blockers.ready}
        title={blockers.ready ? undefined : "Answer every question first"}
        onClick={() => void blockers.fixed()}
      >
        Fixed, continue
      </Button>
    );
  } else if (halted) {
    main = (
      <Button
        size="sm"
        variant="iris"
        icon={StepForward}
        loading={continuing}
        disabled={running}
        onClick={() => void resume()}
      >
        Continue
      </Button>
    );
  } else {
    if (card.status === "todo" || card.status === "building") {
      main = (
        <Button
          size="sm"
          variant="iris"
          icon={Sparkles}
          disabled={running}
          onClick={() => onJob("build")}
        >
          Build now
        </Button>
      );
    }
    if (card.status === "review") {
      main = (
        <Button size="sm" variant="primary" icon={Check} loading={busy} onClick={accept}>
          Accept
        </Button>
      );
    }
  }
  return (
    <div className="flex items-center gap-1.5">
      <span className="inline-flex h-6 items-center gap-1.5 rounded-full border border-line bg-surface-2 px-2.5">
        <Status word={card.status} className="text-fg" />
        {step ? (
          <span className="inline-flex items-center gap-1 text-xs text-iris-2">
            · {step.working ? <Spinner className="size-3" /> : null}
            {step.text}
          </span>
        ) : null}
      </span>
      {needsYou(card, sessions) ? <Badge tone="warn">needs you</Badge> : null}
      <span className="ml-auto flex items-center gap-1">{main}</span>
    </div>
  );
}

/** What only the user can answer, in its own tab: "Fixed, continue" resumes the session with
 * the answers typed here once every question has one. */
function Blockers({
  card,
  answers,
  onAnswer,
}: {
  card: Task;
  answers: string[];
  onAnswer: (i: number, answer: string) => void;
}) {
  return (
    <div className="grid gap-3">
      <span className="flex items-center gap-1.5 text-xs font-medium text-warn">
        <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
        Blocked · {plural(card.blocked.length, "question")} only you can answer
      </span>
      <BlockerList task={card} answers={answers} onAnswer={onAnswer} />
    </div>
  );
}

function WhyField({ card, onSave }: { card: Task; onSave: (why: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(card.why);
  useEffect(() => {
    if (!editing) setText(card.why);
  }, [card.why, editing]);
  const save = () => {
    if (text !== card.why) void onSave(text);
    setEditing(false);
  };
  return (
    <section className="grid">
      {editing ? (
        <Textarea
          autoFocus
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={save}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) save();
            if (e.key === "Escape") {
              setText(card.why);
              setEditing(false);
            }
          }}
          placeholder="What the player gets from it, in a sentence."
        />
      ) : (
        <button
          type="button"
          title={card.why ? `${card.why}\n\nClick to edit` : "Click to edit"}
          onClick={() => setEditing(true)}
          className="-mx-1.5 rounded-[var(--radius-control)] px-1.5 py-0.5 text-left hover:bg-surface-2"
        >
          {card.why ? (
            <div className="line-clamp-2 text-sm text-muted">
              <Markdown dense>{card.why}</Markdown>
            </div>
          ) : (
            <span className="text-sm text-faint">
              No why yet. Click to say what the player gets from it; the agent reads it.
            </span>
          )}
        </button>
      )}
    </section>
  );
}

/** The task's comments, and a button that opens a box to add one (it resumes the task's session). */
function Comments({ card }: { card: Task }) {
  const projectId = useProjectId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const send = async () => {
    const t = text.trim();
    if (!t || !projectId) return;
    setBusy(true);
    try {
      await rpc("task.comment", { project: projectId, id: card.id, text: t });
      setText("");
      setOpen(false);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="grid gap-2">
      {open ? (
        <div className="grid gap-1.5">
          <Textarea
            autoFocus
            rows={3}
            value={text}
            disabled={busy}
            placeholder="Write a comment…"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void send();
              if (e.key === "Escape") setOpen(false);
            }}
          />
          <span className="flex justify-end gap-1.5">
            <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              size="sm"
              variant="primary"
              loading={busy}
              disabled={!text.trim()}
              onClick={() => void send()}
            >
              Add Comment
            </Button>
          </span>
        </div>
      ) : (
        <span className="flex justify-end">
          <Button size="sm" variant="ghost" icon={Plus} onClick={() => setOpen(true)}>
            Add Comment
          </Button>
        </span>
      )}
      {card.comments.length > 0 ? (
        <CommentThread
          comments={card.comments}
          empty=""
          onDelete={(i) => {
            if (!projectId) return;
            rpc("task.uncomment", {
              project: projectId,
              id: card.id,
              item: i + 1,
            }).catch((e: Error) => toast.error(e.message));
          }}
        />
      ) : null}
    </section>
  );
}
