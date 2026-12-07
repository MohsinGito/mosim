import { type ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId, useQueue, useSessions } from "@/data/project";
import { showInDock } from "@/dock/ask";
import { releaseRef } from "@/dock/release";
import type { Feature } from "@/generated/Feature";
import type { Release } from "@/generated/Release";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import {
  Badge,
  Button,
  confirmDelete,
  Disclosure,
  IconButton,
  Input,
  Markdown,
  Meter,
  Status,
  Tooltip,
} from "@/kit";
import {
  ArrowUpRight,
  Bug,
  Hammer,
  Play,
  Plus,
  RefreshCw,
  Send,
  Sparkles,
  Square,
  Trash2,
  X,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { CommentBox, CommentThread } from "./Comments";
import { KIND_ICON } from "./Flow";
import {
  byFeature,
  featureProgress,
  featureTone,
  nextStep,
  openSession,
  progress,
  type Selection,
  versionLabel,
  waitingFor,
} from "./model";

/** The top of every side panel: a small line above, the title, a close button. */
export function PanelHeader({
  eyebrow,
  title,
  onClose,
  children,
}: {
  eyebrow: ReactNode;
  title: ReactNode;
  onClose: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 border-b border-line px-5 py-4">
      <div className="grid min-w-0 flex-1 gap-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-faint">{eyebrow}</div>
        <h2 className="text-[17px] leading-6 font-semibold tracking-[-0.01em] text-fg">{title}</h2>
        {children}
      </div>
      <IconButton icon={X} label="Close" onClick={onClose} />
    </div>
  );
}

/** A number and a word, side by side in a row of four. */
function Figure({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="grid gap-0.5 rounded-[var(--radius-card)] bg-surface-2 px-3 py-2">
      <span className="text-lg font-semibold text-fg tabular-nums">{value}</span>
      <span className="text-2xs text-faint">{label}</span>
    </div>
  );
}

/** Shows a release's plan session in Ask Mosim, in the release's chat (a reply there continues it). */
export function showPlanner(project: string, release: string, record: SessionRecord) {
  showInDock(project, releaseRef(release), record);
}

/**
 * The release's next step as one button: Plan, Build, Run / Stop, or Ship (opens the Ship node).
 */
export function StepButton({
  release,
  onSelect,
  size = "md",
}: {
  release: Release;
  onSelect: (sel: Selection) => void;
  size?: "sm" | "md";
}) {
  const projectId = useProjectId();
  const queue = useQueue();
  const sessions = useSessions() ?? [];
  const planner = openSession(sessions, "release", "plan", release.id);
  const [busy, setBusy] = useState(false);
  const step = nextStep(release);
  const running = Boolean(queue?.running) && release.status === "building";
  // Agents on this release's tasks now, whether the queue or the user started them.
  const live = release.tasks.flatMap((t) => {
    const s = sessions.find((x) => x.id === t.sessions.at(-1));
    return s && (s.status === "running" || s.status === "checking")
      ? [{ task: t, session: s }]
      : [];
  });
  const show = (l: (typeof live)[number]) => {
    if (projectId) showInDock(projectId, `task:${l.task.id}`, l.session);
  };
  // After Build or Run, the first session it starts or resumes opens in Ask Mosim.
  const [watching, setWatching] = useState(false);
  const first = live[0];
  useEffect(() => {
    if (!watching || !first || !projectId) return;
    setWatching(false);
    showInDock(projectId, `task:${first.task.id}`, first.session);
  }, [watching, first, projectId]);
  if (!step) return null;

  const act = async (f: () => Promise<unknown>) => {
    if (!projectId) return;
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const id = { project: projectId ?? "", id: release.id };
  if (step === "plan")
    return (
      <Button
        size={size}
        variant="iris"
        icon={Sparkles}
        loading={busy}
        onClick={() =>
          void act(async () => {
            showPlanner(id.project, release.id, planner ?? (await rpc("release.plan", id)));
          })
        }
      >
        {planner ? "Planning" : "Plan"}
      </Button>
    );
  if (step === "build")
    return (
      <Tooltip content="Builds the tasks in order; side by side only when they touch different content.">
        <Button
          size={size}
          variant="iris"
          icon={Hammer}
          loading={busy}
          disabled={Boolean(planner && planner.status !== "waiting")}
          onClick={() =>
            void act(async () => {
              const q = await rpc("release.build", id);
              if (!q.running && q.paused) toast(q.paused);
              else setWatching(true);
            })
          }
        >
          Build
        </Button>
      </Tooltip>
    );
  if (step === "run") {
    if (running || live.length > 0)
      return (
        <>
          <Tooltip content={first ? `Show ${first.task.title} in Ask Agent` : "Starting…"}>
            <Button
              size={size}
              variant="ghost"
              disabled={!first}
              onClick={() => {
                if (first) show(first);
              }}
            >
              <Status
                word="running"
                label={live.length > 1 ? `Running ${live.length}` : "Running"}
                className="text-iris-2"
              />
            </Button>
          </Tooltip>
          <Tooltip content="Stop the agents. Run picks them up again where they left off.">
            <IconButton
              icon={Square}
              label="Stop"
              size="sm"
              onClick={() =>
                void act(async () => {
                  const project = projectId ?? "";
                  // Pause first, so a stopped task doesn't start the next one.
                  await rpc("release.pause", { project });
                  await Promise.all(
                    live.map((l) => rpc("session.stop", { project, id: l.session.id })),
                  );
                })
              }
            />
          </Tooltip>
        </>
      );
    return (
      <>
        {queue?.paused ? (
          <Tooltip content={queue.paused}>
            <Badge tone="warn">paused</Badge>
          </Tooltip>
        ) : null}
        <Tooltip content="Does what's next: picks stopped tasks up again, then builds To do in order.">
          <Button
            size={size}
            variant="iris"
            icon={Play}
            loading={busy}
            onClick={() =>
              void act(async () => {
                const q = await rpc("release.build", id);
                if (!q.running && q.paused) toast(q.paused);
                else setWatching(true);
              })
            }
          >
            Run
          </Button>
        </Tooltip>
      </>
    );
  }
  return (
    <Button size={size} variant="primary" icon={Send} onClick={() => onSelect({ kind: "ship" })}>
      Ship
    </Button>
  );
}

/** The release node opened: goal, numbers, the next step, and the planner when it runs. */
export function ReleasePanel({
  release,
  onSelect,
  onClose,
}: {
  release: Release;
  onSelect: (sel: Selection) => void;
  onClose: () => void;
}) {
  const projectId = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const sessions = useSessions() ?? [];
  const planner = openSession(sessions, "release", "plan", release.id);
  const [busy, setBusy] = useState(false);
  const tasks = progress(release.tasks);
  const features = featureProgress(release.features);
  const exit = release.exit.filter((e) => e.done).length;
  const planning = release.status === "planned" || release.status === "planning";

  const act = async (f: () => Promise<void>) => {
    if (!projectId) return;
    setBusy(true);
    try {
      await f();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const planAgain = () =>
    act(async () => {
      const project = projectId ?? "";
      showPlanner(project, release.id, await rpc("release.plan", { project, id: release.id }));
    });
  const hotfix = () =>
    act(async () => {
      const r = await rpc("release.hotfix", { project: projectId ?? "", id: release.id });
      toast.success(`${versionLabel(r)} added`, { description: "Add only fix tasks to it." });
      navigate("releases", [r.id], { node: "release" });
    });

  return (
    <>
      <PanelHeader
        eyebrow={
          <>
            <span className="font-mono">{versionLabel(release)}</span>
            <Status word={release.status} />
            {release.phase ? <Badge>{release.phase}</Badge> : null}
            {release.kind === "content" ? <Badge tone="info">content</Badge> : null}
          </>
        }
        title={release.name}
        onClose={onClose}
      >
        {release.goal ? <p className="text-base text-muted">“{release.goal}”</p> : null}
      </PanelHeader>
      <div className="grid grid-cols-3 gap-1.5 border-b border-line px-5 py-3">
        <Figure value={`${tasks.done}/${tasks.total}`} label="tasks" />
        <Figure value={`${features.done}/${features.total}`} label="features" />
        <Figure value={`${exit}/${release.exit.length}`} label="exit lines" />
      </div>
      <div className="flex flex-wrap items-center gap-1.5 border-b border-line px-5 py-2.5">
        <StepButton release={release} onSelect={onSelect} size="sm" />
        {planning && release.tasks.length > 0 && !planner ? (
          <Button size="sm" variant="ghost" icon={RefreshCw} loading={busy} onClick={planAgain}>
            Plan again
          </Button>
        ) : null}
        {release.status === "shipped" ? (
          <Button size="sm" variant="ghost" icon={Bug} loading={busy} onClick={hotfix}>
            Hotfix
          </Button>
        ) : null}
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-auto px-5 py-4 text-sm text-faint">
        {planner ? (
          <div className="flex items-center gap-2 text-muted">
            <Sparkles className="size-3.5 shrink-0 text-iris" />
            <span className="min-w-0 flex-1">
              {planner.status === "waiting"
                ? "The plan is written. Ask for changes in Ask Agent."
                : "The agent is planning this release in Ask Agent."}
            </span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => showPlanner(projectId ?? "", release.id, planner)}
            >
              Open
            </Button>
          </div>
        ) : release.features.length === 0 && release.tasks.length === 0 ? (
          <p>
            Add features on the canvas, or Plan: one agent writes the exit lines and tasks from the
            goal.
          </p>
        ) : planning && release.tasks.length === 0 ? (
          <p>Plan turns these features into tasks, each one agent session with a checklist.</p>
        ) : null}
        {release.tasks.length > 0 ? (
          <div className="grid gap-1">
            {byFeature(release).map((g) => (
              <FeatureGroup
                key={g.feature?.id ?? "other"}
                release={release}
                feature={g.feature}
                tasks={g.tasks}
                onSelect={onSelect}
              />
            ))}
          </div>
        ) : null}
        {release.log.length > 0 ? (
          <Disclosure
            title="Log"
            defaultOpen={false}
            meta={<span className="tabular-nums">{release.log.length}</span>}
          >
            <ul className="grid gap-1 font-mono text-2xs">
              {release.log.slice(-12).map((l) => (
                <li key={l} className="truncate" title={l}>
                  {l}
                </li>
              ))}
            </ul>
          </Disclosure>
        ) : null}
      </div>
    </>
  );
}

/**
 * One feature's tasks in the release panel, folded. Open while it has work left; a click on a
 * task opens it, the arrow opens the feature.
 */
function FeatureGroup({
  release,
  feature,
  tasks,
  onSelect,
}: {
  release: Release;
  feature: Feature | null;
  tasks: Task[];
  onSelect: (sel: Selection) => void;
}) {
  const { done, total } = progress(tasks);
  const tone = `var(--${featureTone(release, feature?.id ?? null)})`;
  return (
    <Disclosure
      defaultOpen={done < total}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: tone }} />
          <span
            {...(feature ? dragRef(`feature:${feature.id}`, feature.title) : {})}
            className={cn("truncate", !feature && "text-muted")}
          >
            {feature?.title ?? "Other tasks"}
          </span>
        </span>
      }
      meta={
        <span className="flex w-20 items-center gap-1.5">
          <Meter value={done} max={total} tone={done === total ? "ok" : "accent"} />
          <span className="tabular-nums">
            {done}/{total}
          </span>
        </span>
      }
      actions={
        <Tooltip content="Open the feature">
          <IconButton
            icon={ArrowUpRight}
            label="Open the feature"
            size="sm"
            onClick={() => onSelect({ kind: "feature", id: feature?.id ?? null })}
          />
        </Tooltip>
      }
    >
      <ul className="-ml-2 grid gap-0.5">
        {tasks.map((t) => (
          <TaskRow
            key={t.id}
            task={t}
            all={release.tasks}
            onOpen={() => onSelect({ kind: "task", id: t.id })}
          />
        ))}
      </ul>
    </Disclosure>
  );
}

/**
 * Build feature: every task of the feature that can go starts now, each with its own agent; the
 * ones that wait for another start when it's built. While its agents work, how many.
 */
function FeatureBuild({
  release,
  feature,
  tasks,
}: {
  release: Release;
  feature: Feature;
  tasks: Task[];
}) {
  const projectId = useProjectId();
  const sessions = useSessions() ?? [];
  const planner = openSession(sessions, "release", "plan", release.id);
  const [busy, setBusy] = useState(false);
  const live = tasks.filter((t) => {
    const s = sessions.find((x) => x.id === t.sessions.at(-1));
    return s?.status === "running" || s?.status === "checking";
  });
  if (live.length > 0)
    return <Status word="running" label={`Running ${live.length}`} className="text-iris-2" />;
  if (!tasks.some((t) => t.status === "todo")) return null;
  const build = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      const q = await rpc("release.feature.build", {
        project: projectId,
        release: release.id,
        feature: feature.id,
      });
      if (!q.running && q.paused) toast(q.paused);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Tooltip content="Starts every task that can go now, each with its own agent. A task that waits for another starts when that one is built.">
      <Button
        size="sm"
        variant="iris"
        icon={Hammer}
        loading={busy}
        disabled={Boolean(planner && planner.status !== "waiting")}
        onClick={() => void build()}
      >
        Build
      </Button>
    </Tooltip>
  );
}

/**
 * A feature opened: why, docs, Build, its tasks (click one to open it), a box to add one, and
 * your comments on it (its tasks' agents read them).
 */
export function FeaturePanel({
  release,
  feature,
  onSelect,
  onClose,
}: {
  release: Release;
  feature: Feature | null;
  onSelect: (sel: Selection) => void;
  onClose: () => void;
}) {
  const projectId = useProjectId();
  const locked = release.status !== "planned" && release.status !== "planning";
  const tasks = byFeature(release).find((g) => g.feature?.id === feature?.id)?.tasks ?? [];
  const { done, total } = progress(tasks);
  const tone = `var(--${featureTone(release, feature?.id ?? null)})`;
  return (
    <>
      <PanelHeader
        eyebrow={
          <>
            <span
              aria-hidden
              className="size-2 rounded-full"
              style={{ background: tone, boxShadow: `0 0 8px ${tone}` }}
            />
            <span>Feature</span>
            {total > 0 ? (
              <span className="ml-auto flex w-28 items-center gap-2">
                <Meter value={done} max={total} tone={done === total ? "ok" : "accent"} />
                <span className="tabular-nums">
                  {done}/{total}
                </span>
              </span>
            ) : null}
          </>
        }
        title={feature?.title ?? "Other tasks"}
        onClose={onClose}
      >
        {feature?.docs.length ? (
          <div className="flex flex-wrap gap-1">
            {feature.docs.map((d) => (
              <Badge key={d} mono>
                {d}
              </Badge>
            ))}
          </div>
        ) : null}
        {feature ? (
          <div className="flex">
            <FeatureBuild release={release} feature={feature} tasks={tasks} />
          </div>
        ) : null}
      </PanelHeader>
      <div className="grid min-h-0 flex-1 content-start gap-4 overflow-auto px-5 py-4">
        {feature?.why ? (
          <Markdown dense>{feature.why}</Markdown>
        ) : feature ? (
          <p className="text-sm text-faint">No why yet: Plan writes it with the tasks.</p>
        ) : (
          <p className="text-sm text-faint">Tasks not under a feature.</p>
        )}
        <ul className="grid gap-0.5">
          {tasks.map((t) => (
            <TaskRow
              key={t.id}
              task={t}
              all={release.tasks}
              onOpen={() => onSelect({ kind: "task", id: t.id })}
            />
          ))}
          {!locked ? <NewTask release={release} feature={feature?.id ?? null} /> : null}
        </ul>
        {tasks.length === 0 && locked ? (
          <p className="text-sm text-faint">No tasks under this feature.</p>
        ) : null}
        {feature ? (
          <div className="grid gap-2">
            <span className="text-sm font-medium text-fg">Comments</span>
            <CommentThread
              comments={feature.comments}
              empty="What do you think about it? Every agent on this feature reads it."
            />
          </div>
        ) : null}
      </div>
      {feature && projectId ? (
        <CommentBox
          hint="Saved on the feature; its tasks' agents read it."
          onSend={async (text) => {
            await rpc("release.feature.comment", {
              project: projectId,
              release: release.id,
              feature: feature.id,
              text,
            });
          }}
        />
      ) : null}
    </>
  );
}

function TaskRow({ task, all, onOpen }: { task: Task; all: Task[]; onOpen: () => void }) {
  const projectId = useProjectId();
  const waits = waitingFor(task, all);
  const Icon = KIND_ICON[task.kind as keyof typeof KIND_ICON] ?? Sparkles;
  const ticked = task.checklist.filter((c) => c.done).length;
  const remove = async () => {
    if (!projectId) return;
    if (!(await confirmDelete({ title: `Delete the task "${task.title}"?` }))) return;
    try {
      await rpc("task.delete", { project: projectId, id: task.id });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <li className="group flex items-center gap-1">
      <button
        type="button"
        {...dragRef(`task:${task.id}`, task.title)}
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-surface-2"
      >
        <Icon className="size-3.5 shrink-0 text-faint" aria-label={task.kind} />
        <span className="truncate text-base text-fg">{task.title}</span>
        <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-faint">
          {waits.length > 0 ? (
            <span className="text-warn" title={`after ${waits.join(", ")}`}>
              waits
            </span>
          ) : null}
          {task.checklist.length > 0 ? (
            <span className="tabular-nums">
              {ticked}/{task.checklist.length}
            </span>
          ) : (
            <Badge tone="warn">no checklist</Badge>
          )}
          <Status word={task.status} label="" />
        </span>
      </button>
      {task.status === "todo" ? (
        <IconButton
          icon={Trash2}
          label="Remove task"
          size="sm"
          className={cn("opacity-0 group-hover:opacity-100")}
          onClick={() => void remove()}
        />
      ) : null}
    </li>
  );
}

function NewTask({ release, feature }: { release: Release; feature: string | null }) {
  const projectId = useProjectId();
  const [title, setTitle] = useState("");
  const create = async () => {
    const t = title.trim();
    if (!t || !projectId) return;
    try {
      await rpc("task.create", {
        project: projectId,
        task: { title: t, release: release.id, ...(feature ? { feature } : {}) },
      });
      setTitle("");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <li className="relative mt-1">
      <Input
        aria-label="Add task"
        value={title}
        placeholder="Add task…"
        onChange={(e) => setTitle(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void create();
          if (e.key === "Escape") setTitle("");
        }}
        className="pr-7"
      />
      <Plus className="pointer-events-none absolute top-1/2 right-2 size-3.5 -translate-y-1/2 text-faint" />
    </li>
  );
}
