import { type DragEvent, useEffect, useState } from "react";
import { useSettings } from "@/areas/settings/common";
import { setRef } from "@/data/attach";
import { useProjectId, useReleases, useSessions } from "@/data/project";
import { releaseRef } from "@/dock/release";
import type { Release } from "@/generated/Release";
import type { ReleasesState } from "@/generated/ReleasesState";
import {
  AreaHeader,
  Dot,
  EmptyState,
  IconButton,
  Resizable,
  Segmented,
  Select,
  Skeleton,
  Switch,
  Tooltip,
  toneOf,
} from "@/kit";
import { Plus } from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Flow, type ReleaseTab } from "./Flow";
import {
  isBlocked,
  keySelection,
  needsYou,
  nextTask,
  openSession,
  parseSelection,
  type Selection,
  selectionKey,
  selectionParams,
  versionLabel,
} from "./model";
import { NewRelease } from "./NewRelease";
import { FeaturePanel, ReleasePanel, StepButton } from "./Panels";
import { PlanActions } from "./PlanGame";
import { ShipPanel } from "./ShipPanel";
import { TaskGame } from "./TaskMade";
import { TaskSheet } from "./TaskSheet";

/**
 * Releases (doc 23): one release at a time, picked in the header, drawn as a flow of nodes
 * (release → features → tasks → ship) under its plan board. A clicked node opens on the left.
 */
export default function ReleasesArea() {
  const state = useReleases();
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const setParams = useApp((s) => s.setParams);
  const [newOpen, setNewOpen] = useState(false);
  const [tab, setTab] = useReleaseTab();
  const project = useProjectId();

  if (!state) return <Skeleton lines={6} className="p-8" />;
  const tasks = state.releases.flatMap((r) => r.tasks);
  const sel = parseSelection(route.params);
  const openTask = sel?.kind === "task" ? tasks.find((t) => t.id === sel.id) : undefined;
  const last = project ? localStorage.getItem(LAST_KEY + project) : null;
  const id =
    route.path[0] ||
    openTask?.release ||
    state.releases.find((r) => r.id === last)?.id ||
    state.current ||
    state.releases[0]?.id;
  const release = state.releases.find((r) => r.id === id);
  const select = (s: Selection | null) => setParams(selectionParams(s));

  return (
    <>
      <AreaHeader
        tabs={
          release ? (
            <span className="flex items-center gap-4 self-stretch">
              <ReleasePicker
                state={state}
                value={release.id}
                onChange={(r) => navigate("releases", [r], {})}
                onNew={() => setNewOpen(true)}
              />
              <Segmented<ReleaseTab>
                size="sm"
                label="Release view"
                value={tab}
                onChange={(t) => {
                  setTab(t);
                  // Switching to the board closes an open task.
                  if (t === "board" && sel?.kind === "task") select(null);
                }}
                options={[
                  { value: "board", label: "Board" },
                  { value: "tasks", label: "Tasks" },
                ]}
              />
            </span>
          ) : undefined
        }
        actions={
          <>
            <PlanActions state={state} />
            {release ? (
              <RunControls release={release} onSelect={select} />
            ) : (
              <Tooltip content="New release">
                <IconButton icon={Plus} label="New release" onClick={() => setNewOpen(true)} />
              </Tooltip>
            )}
          </>
        }
      />
      <NewRelease
        open={newOpen}
        onOpenChange={setNewOpen}
        onCreated={(r) => navigate("releases", [r.id], { node: "release" })}
      />
      {release ? (
        <ReleaseView
          key={release.id}
          release={release}
          state={state}
          sel={sel}
          tab={tab}
          onSelect={select}
        />
      ) : (
        <EmptyState art="compass" title="No releases yet">
          Plan the game: one session turns your docs into releases. Or add one with +.
        </EmptyState>
      )}
    </>
  );
}

function ReleaseView({
  release,
  state,
  sel,
  tab,
  onSelect,
}: {
  release: Release;
  state: ReleasesState;
  sel: Selection | null;
  tab: ReleaseTab;
  onSelect: (s: Selection | null) => void;
}) {
  const sessions = useSessions() ?? [];
  const planner = openSession(sessions, "release", "plan", release.id);
  const locked = release.status !== "planned" && release.status !== "planning";
  const task =
    sel?.kind === "task"
      ? // Task ids repeat across releases (each has its own `preproduction`); prefer this one's.
        (release.tasks.find((t) => t.id === sel.id) ??
        state.releases.flatMap((r) => r.tasks).find((t) => t.id === sel.id))
      : undefined;
  const feature =
    sel?.kind === "feature" ? (release.features.find((f) => f.id === sel.id) ?? null) : null;
  const close = () => onSelect(null);
  const project = useProjectId();
  // The release in view opens again next time, after a restart too.
  useEffect(() => {
    if (project) localStorage.setItem(LAST_KEY + project, release.id);
  }, [project, release.id]);
  // Tasks whose next step is the user's: to review, or an answer the agent waits for.
  const yours = release.tasks.filter(
    (t) => t.status === "review" || isBlocked(t) || needsYou(t, sessions),
  );
  const nextYours = yours.find((t) => !(sel?.kind === "task" && sel.id === t.id)) ?? yours[0];

  // Opening a release on its tasks opens the next one, with the canvas zoomed in on it.
  const [focus] = useState(() => {
    if (sel) return sel.kind === "task" ? `t:${sel.id}` : null;
    if (tab !== "tasks") return null;
    const next = nextTask(release.tasks);
    return next ? `t:${next.id}` : null;
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the release opens.
  useEffect(() => {
    if (!sel && focus) onSelect(keySelection(focus));
  }, []);

  // Escape closes the open node (unless a field has focus).
  useEffect(() => {
    if (!sel) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "Escape" && !t.closest("input,textarea,[contenteditable='true'],.xterm"))
        onSelect(null);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [sel, onSelect]);

  const panel =
    sel?.kind === "release" ? (
      <ReleasePanel release={release} onSelect={onSelect} onClose={close} />
    ) : sel?.kind === "ship" ? (
      <ShipPanel release={release} releases={state.releases} onClose={close} />
    ) : sel?.kind === "feature" && (feature || sel.id === null) ? (
      <FeaturePanel release={release} feature={feature} onSelect={onSelect} onClose={close} />
    ) : task ? (
      <TaskSheet
        task={task}
        release={state.releases.find((r) => r.id === task.release)}
        onClose={close}
      />
    ) : null;

  return (
    // A task's plan board expands to cover this whole area.
    <div id="releases-body" className="relative flex min-h-0 flex-1">
      {panel ? (
        <Resizable
          as="aside"
          id="releases.panel"
          edge="right"
          size={420}
          min={320}
          max={800}
          className="flex animate-rise flex-col border-r border-line bg-surface"
        >
          <div key={selectionKey(sel)} className="flex min-h-0 flex-1 flex-col">
            {panel}
          </div>
        </Resizable>
      ) : null}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {tab === "tasks" && nextYours ? (
          <button
            type="button"
            onClick={() => onSelect({ kind: "task", id: nextYours.id })}
            className="absolute top-3 left-3 z-10 flex h-7 items-center gap-2 rounded-full border border-warn/40 bg-surface px-3 text-xs font-medium text-fg shadow-[0_6px_20px_rgb(0_0_0/0.3)] transition-colors hover:border-warn/70"
          >
            <Dot tone="warn" />
            {plural(yours.length, "task")} waiting on you
          </button>
        ) : null}
        <Flow
          // Each tab keeps its own view, fitted to what it shows.
          key={tab}
          show={tab}
          release={release}
          current={release.id === state.current}
          sessions={sessions}
          planning={planner?.status === "running" || planner?.status === "checking"}
          canAdd={!locked}
          selected={selectionKey(sel)}
          focus={focus}
          onSelect={(k) => onSelect(keySelection(k))}
        />
        {task ? <TaskGame /> : null}
      </div>
    </div>
  );
}

/**
 * The header's right: Auto-run and the next step (Plan, Build, Run, Stop or Ship).
 */
function RunControls({
  release,
  onSelect,
}: {
  release: Release;
  onSelect: (s: Selection | null) => void;
}) {
  return (
    <>
      <AutoRun />
      <StepButton release={release} onSelect={onSelect} size="sm" />
    </>
  );
}

/** Auto-run: Run keeps building the release's tasks until it's done; off, one at a time. */
function AutoRun() {
  const [settings, save] = useSettings();
  if (!settings) return null;
  return (
    <Tooltip
      content={
        settings.autoRun
          ? "Auto-run is on: Run keeps starting the next task until the release is built."
          : "Auto-run is off: Run starts the next task; when it finishes, nothing else starts."
      }
    >
      {/* biome-ignore lint/a11y/noLabelWithoutControl: the Switch inside is the control. */}
      <label className="flex h-7 cursor-pointer items-center gap-2 px-1 text-xs text-muted">
        Auto-run
        <Switch
          label="Auto-run"
          checked={settings.autoRun}
          onChange={(v) => void save({ autoRun: v })}
        />
      </label>
    </Tooltip>
  );
}

const TAB_KEY = "mosim.releases.tab";
/** The release last in view, per project (`mosim.releases.last.<project>`). */
const LAST_KEY = "mosim.releases.last.";

/** Which half of a release shows (its board or its tasks); kept for next time. */
function useReleaseTab(): [ReleaseTab, (t: ReleaseTab) => void] {
  const [tab, setTab] = useState<ReleaseTab>(() =>
    localStorage.getItem(TAB_KEY) === "tasks" ? "tasks" : "board",
  );
  return [
    tab,
    (t) => {
      setTab(t);
      localStorage.setItem(TAB_KEY, t);
    },
  ];
}

/** The option that opens New release instead of switching. */
const NEW = "\u0000new";

/**
 * The release in view: a dropdown of all of them, in order, and New release last. Each release can
 * be dragged out of the list into an agent chat, which receives the release itself.
 */
function ReleasePicker({
  state,
  value,
  onChange,
  onNew,
}: {
  state: ReleasesState;
  value: string;
  onChange: (id: string) => void;
  onNew: () => void;
}) {
  const [open, setOpen] = useState(false);
  const drag = (r: Release) => ({
    draggable: true,
    onDragStart: (e: DragEvent) => {
      setRef(e.dataTransfer, releaseRef(r.id), r.name);
      // The open list blocks the rest of the page; close it once the drag has begun.
      setTimeout(() => setOpen(false));
    },
  });
  return (
    <Select
      label="Release"
      open={open}
      onOpenChange={setOpen}
      value={value}
      onChange={(id) => (id === NEW ? onNew() : onChange(id))}
      // A fixed width: the trigger and its list stay put whichever release is picked.
      className="h-7 w-64 font-normal [&>span:first-child]:min-w-0 [&>span:first-child]:truncate"
      options={[
        ...state.releases.map((r) => ({
          value: r.id,
          label: (
            <span className="flex min-w-0 items-center gap-2" {...drag(r)}>
              <Dot tone={toneOf(r.status)} live={r.status === "building"} />
              <span className="font-mono text-xs text-faint">{versionLabel(r)}</span>
              <span className={cn("truncate", r.status === "shipped" ? "text-muted" : "text-fg")}>
                {r.name}
              </span>
              {r.id === state.current ? <span className="text-2xs text-accent">now</span> : null}
            </span>
          ),
        })),
        {
          value: NEW,
          label: (
            <span className="flex items-center gap-2 text-muted">
              <Plus className="size-3.5" /> New release
            </span>
          ),
        },
      ]}
    />
  );
}
