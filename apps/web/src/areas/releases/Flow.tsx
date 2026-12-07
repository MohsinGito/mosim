import { type CSSProperties, type DragEvent, type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useArt, useProjectId } from "@/data/project";
import type { Release } from "@/generated/Release";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import { Dot, type Tone, toneOf, toneText } from "@/kit";
import {
  BookOpen,
  Bug,
  CircleCheck,
  Cpu,
  LayoutTemplate,
  Palette,
  Plus,
  Send,
  Sparkles,
  Wand2,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { artUrl, useArtStamps } from "../art/stamps";
import { Bridge } from "./Bridge";
import { BoardCanvas, contentBounds, useCanvasFit, useCanvasView, usePlanBoard } from "./board";
import {
  type EdgeState,
  type FlowEdge,
  type FlowNode,
  flowLayout,
  isBlocked,
  needsYou,
  progress,
  shipVersion,
  versionLabel,
  waitingFor,
} from "./model";
import { taskPictures } from "./pictures";
import { BRIDGE } from "./plan";

/** A release's two halves, as tabs next to its name. */
export type ReleaseTab = "board" | "tasks";

export const KIND_ICON = {
  feature: Sparkles,
  preproduction: LayoutTemplate,
  polish: Wand2,
  fix: Bug,
  content: BookOpen,
  art: Palette,
  tech: Cpu,
} as const;

/**
 * The release as a canvas of nodes: release → features → tasks → ship, joined by edges that light
 * up as work moves. Drag or scroll to pan, pinch or ⌘-scroll to zoom, click a node to open it.
 */
export function Flow({
  release,
  current,
  sessions,
  planning,
  canAdd,
  selected,
  focus,
  show,
  onSelect,
}: {
  /** Which half of the release shows: its plan board, or its tasks. */
  show: ReleaseTab;
  release: Release;
  current: boolean;
  sessions: SessionRecord[];
  /** The release's planning session runs now. */
  planning: boolean;
  canAdd: boolean;
  selected: string | null;
  /** The node the canvas opens zoomed in on (until the user pans, zooms or fits). */
  focus?: string | null;
  onSelect: (key: string | null) => void;
}) {
  const layout = useMemo(() => flowLayout(release, { canAdd }), [release, canAdd]);
  const projectId = useProjectId();
  const arts = useArt();
  useArtStamps();
  // Each task's card shows the last picture it made.
  const pictures = useMemo(
    () =>
      new Map(
        release.tasks.map((t) => [t.id, taskPictures(t.checklist, arts ?? []).at(-1)?.image]),
      ),
    [release.tasks, arts],
  );
  const pictureOf = (id: string) => {
    const image = pictures.get(id);
    return image && projectId ? artUrl(projectId, image) : null;
  };
  const onBoard = show === "board";
  // Opens where the user left it, unless it was opened on a task.
  const canvas = useCanvasView(!onBoard && focus ? undefined : `${release.id}:${show}`);
  const plan = usePlanBoard(
    { key: release.id, board: release.plan },
    layout.width,
    canvas.viewCenter,
  );
  // What's in view: the board's content (as a session's board), or the flow with its bar above.
  const board = contentBounds(plan.layout);
  const bounds = useMemo(
    () =>
      onBoard
        ? { x: board.x, y: board.y, w: board.w, h: board.h }
        : { x: 0, y: -BRIDGE, w: layout.width, h: layout.height + BRIDGE },
    [onBoard, board.x, board.y, board.w, board.h, layout.width, layout.height],
  );
  // Until the user pans or zooms, the canvas keeps the whole release in view (or the node it
  // opened on, zoomed in).
  const focused = useMemo(() => layout.nodes.find((n) => n.key === focus), [layout.nodes, focus]);
  const refit = useCanvasFit(canvas, bounds, onBoard ? undefined : focused, !onBoard && !!focus);
  // `after:` links draw only for the task under the pointer or the open one, so the canvas stays
  // a clean tree; each task card still says what it waits for.
  const [hovered, setHovered] = useState<string | null>(null);

  const byKey = useMemo(() => new Map(layout.nodes.map((n) => [n.key, n])), [layout.nodes]);
  const near = useMemo(() => {
    if (!selected) return null;
    const keys = new Set([selected]);
    for (const e of layout.edges) {
      if (e.from === selected) keys.add(e.to);
      if (e.to === selected) keys.add(e.from);
    }
    return keys;
  }, [selected, layout.edges]);

  return (
    <BoardCanvas
      canvas={canvas}
      refit={refit}
      plan={plan}
      label={`${versionLabel(release)} ${onBoard ? "board" : "tasks"}`}
      board={onBoard}
      frame={false}
      onBackground={() => onSelect(null)}
    >
      {onBoard ? null : (
        <>
          <Bridge release={release} board={plan.board} sessions={sessions} width={layout.width} />
          <svg
            aria-hidden
            width={layout.width}
            height={layout.height}
            className="pointer-events-none absolute top-0 left-0 overflow-visible"
          >
            {layout.edges
              .filter(
                (e) =>
                  e.shape !== "after" ||
                  [selected, hovered].some((k) => k !== null && (e.from === k || e.to === k)),
              )
              .sort((p, q) => EDGE_ORDER[p.state] - EDGE_ORDER[q.state])
              .map((e) => {
                const a = byKey.get(e.from);
                const b = byKey.get(e.to);
                if (!a || !b) return null;
                const lit = near !== null && (e.from === selected || e.to === selected);
                return (
                  <Edge
                    key={e.key}
                    edge={e}
                    from={a}
                    to={b}
                    lit={lit}
                    dim={near !== null && !lit}
                  />
                );
              })}
          </svg>
          {layout.nodes.map((n) => (
            <div
              key={n.key}
              data-node
              className={cn(
                "absolute transition-opacity duration-[var(--dur-panel)]",
                near && !near.has(n.key) && "opacity-45",
              )}
              style={{ left: n.x, top: n.y, width: n.w, height: n.h }}
              onPointerEnter={() => n.kind === "task" && setHovered(n.key)}
              onPointerLeave={() => setHovered((h) => (h === n.key ? null : h))}
            >
              <NodeBody
                node={n}
                release={release}
                current={current}
                sessions={sessions}
                planning={planning}
                picture={n.kind === "task" ? pictureOf(n.task.id) : null}
                selected={n.key === selected}
                onSelect={() => onSelect(n.key === selected ? null : n.key)}
              />
            </div>
          ))}
        </>
      )}
    </BoardCanvas>
  );
}

const EDGE_STROKE: Record<EdgeState, string> = {
  idle: "var(--line-2)",
  done: "color-mix(in srgb, var(--ok) 60%, var(--line-2))",
  live: "var(--iris)",
  wait: "var(--warn)",
};

/** Live and waiting edges draw over the rest where they share a path. */
const EDGE_ORDER: Record<EdgeState, number> = { idle: 0, done: 1, wait: 2, live: 3 };

/** Where an edge leaves `from` and meets `to`, as an SVG path. */
function edgePath(
  edge: FlowEdge,
  from: FlowNode,
  to: FlowNode,
): { d: string; end: [number, number] } {
  if (edge.shape === "down") {
    // An org-chart elbow: down, across a shared rail, down. Edges into the same node share their
    // rail, so the columns merge into one line instead of a fan of curves.
    const x1 = from.x + from.w / 2;
    const y1 = from.y + from.h;
    const x2 = to.x + to.w / 2;
    const y2 = to.y;
    const rail = to.kind === "ship" ? Math.max(y1 + 12, y2 - 44) : y1 + (y2 - y1) / 2;
    return { d: elbow(x1, y1, x2, y2, rail), end: [x2, y2] };
  }
  if (edge.shape === "spine") {
    // Down the feature's left side, then a rounded turn into the task.
    const x = from.x + SPINE;
    const y1 = from.y + from.h;
    const x2 = to.x;
    const y2 = to.y + to.h / 2;
    return {
      d: `M ${x} ${y1} L ${x} ${y2 - 10} Q ${x} ${y2} ${x + 10} ${y2} L ${x2} ${y2}`,
      end: [x2, y2],
    };
  }
  const y1 = from.y + from.h / 2;
  const y2 = to.y + to.h / 2;
  if (Math.abs(from.x - to.x) < 1) {
    // Same column: an arc on its right.
    const x = from.x + from.w;
    const bulge = 28 + Math.min(64, Math.abs(y2 - y1) * 0.2);
    return {
      d: `M ${x} ${y1} C ${x + bulge} ${y1}, ${x + bulge} ${y2}, ${x} ${y2}`,
      end: [x, y2],
    };
  }
  const rightward = from.x < to.x;
  const x1 = rightward ? from.x + from.w : from.x;
  const x2 = rightward ? to.x : to.x + to.w;
  const dx = Math.max(30, Math.abs(x2 - x1) / 2) * (rightward ? 1 : -1);
  return { d: `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`, end: [x2, y2] };
}

/** Down from (x1, y1) to `rail`, across to x2, down to y2, with rounded corners. */
function elbow(x1: number, y1: number, x2: number, y2: number, rail: number): string {
  const dx = x2 - x1;
  if (Math.abs(dx) < 1) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const dir = Math.sign(dx);
  const r = Math.max(0, Math.min(12, Math.abs(dx) / 2, rail - y1, y2 - rail));
  return [
    `M ${x1} ${y1}`,
    `L ${x1} ${rail - r}`,
    `Q ${x1} ${rail} ${x1 + dir * r} ${rail}`,
    `L ${x2 - dir * r} ${rail}`,
    `Q ${x2} ${rail} ${x2} ${rail + r}`,
    `L ${x2} ${y2}`,
  ].join(" ");
}

/** How far in from a feature's left edge its spine runs (clear of the rounded corner). */
const SPINE = 14;

function Edge({
  edge,
  from,
  to,
  lit,
  dim,
}: {
  edge: FlowEdge;
  from: FlowNode;
  to: FlowNode;
  lit: boolean;
  dim: boolean;
}) {
  const { d, end } = edgePath(edge, from, to);
  const after = edge.shape === "after";
  const stroke = lit && edge.state === "idle" ? "var(--muted)" : EDGE_STROKE[edge.state];
  const dashed = edge.state === "live" || after;
  return (
    <g
      className="transition-opacity duration-[var(--dur-panel)]"
      style={{ opacity: dim ? 0.18 : 1 }}
    >
      {edge.state === "live" || lit ? (
        <path d={d} fill="none" stroke={stroke} strokeWidth={6} strokeOpacity={0.12} />
      ) : null}
      <path
        d={d}
        fill="none"
        stroke={stroke}
        strokeWidth={lit ? 2.25 : 1.5}
        strokeLinecap="round"
        strokeDasharray={dashed ? (edge.state === "live" ? "6 6" : "3 5") : undefined}
        className={edge.state === "live" ? "animate-flow" : undefined}
      />
      <circle cx={end[0]} cy={end[1]} r={2.5} fill={stroke} />
    </g>
  );
}

/* ---------- Nodes ---------- */

function NodeBody({
  node,
  release,
  current,
  sessions,
  planning,
  picture,
  selected,
  onSelect,
}: {
  node: FlowNode;
  release: Release;
  current: boolean;
  sessions: SessionRecord[];
  planning: boolean;
  picture: string | null;
  selected: boolean;
  onSelect: () => void;
}) {
  switch (node.kind) {
    case "release":
      return (
        <ReleaseNode
          release={release}
          current={current}
          planning={planning}
          selected={selected}
          onSelect={onSelect}
        />
      );
    case "feature":
      return (
        <FeatureNode
          release={release}
          feature={node.feature}
          selected={selected}
          onSelect={onSelect}
        />
      );
    case "task":
      return (
        <TaskNode
          task={node.task}
          picture={picture}
          sessions={sessions}
          all={release.tasks}
          selected={selected}
          onSelect={onSelect}
        />
      );
    case "ship":
      return <ShipNode release={release} selected={selected} onSelect={onSelect} />;
    case "add":
      return <AddFeature release={release} />;
  }
}

type PortSide = "top" | "bottom" | "left";

/** The shared node frame: a raised card with ports where its edges meet it. */
function Frame({
  selected,
  onSelect,
  label,
  className,
  style,
  ports,
  draggable,
  onDragStart,
  children,
}: {
  selected: boolean;
  onSelect: () => void;
  label: string;
  className?: string;
  style?: CSSProperties | undefined;
  ports: PortSide[];
  /** Set (with `onDragStart`) to drag the node into Ask Mosim. */
  draggable?: boolean | undefined;
  onDragStart?: ((e: DragEvent) => void) | undefined;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      draggable={draggable}
      onDragStart={onDragStart}
      aria-label={label}
      aria-pressed={selected}
      onClick={onSelect}
      style={style}
      className={cn(
        "group relative size-full rounded-[var(--radius-sheet)] border border-line-2 bg-surface text-left shadow-[0_4px_14px_rgb(0_0_0/0.18)] transition-[border-color,box-shadow] duration-[var(--dur-fast)] ease-out hover:border-[color-mix(in_srgb,var(--fg)_22%,var(--line-2))]",
        selected &&
          "border-accent shadow-[0_0_0_3px_color-mix(in_srgb,var(--accent)_18%,transparent),0_4px_14px_rgb(0_0_0/0.18)] hover:border-accent",
        className,
      )}
    >
      {ports.map((p) => (
        <Port key={p} side={p} />
      ))}
      {children}
    </button>
  );
}

function Port({ side }: { side: PortSide }) {
  return (
    <span
      aria-hidden
      className={cn(
        "absolute size-2 rounded-full border border-line-2 bg-bg-2",
        side === "left" && "top-1/2 -left-1 -translate-y-1/2",
        side === "top" && "-top-1 left-1/2 -translate-x-1/2",
        side === "bottom" && "-bottom-1 left-1/2 -translate-x-1/2",
      )}
    />
  );
}

/** A thin progress bar: `value` of `max`. */
function Bar({ value, max }: { value: number; max: number }) {
  return (
    <span className="h-1 min-w-0 flex-1 overflow-hidden rounded-full bg-surface-3">
      <span
        className="block h-full rounded-full bg-accent transition-[width] duration-500 ease-out"
        style={{ width: `${max > 0 ? (value / max) * 100 : 0}%` }}
      />
    </span>
  );
}

function ReleaseNode({
  release,
  current,
  planning,
  selected,
  onSelect,
}: {
  release: Release;
  current: boolean;
  planning: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const { done, total } = progress(release.tasks);
  const tone = toneOf(release.status);
  return (
    <Frame
      selected={selected}
      onSelect={onSelect}
      label={`${versionLabel(release)} ${release.name}`}
      {...dragRef(`release:${release.id}`, release.name)}
      ports={["bottom"]}
    >
      <span className="flex h-full flex-col gap-1 px-4 py-3.5">
        <span className="flex items-center gap-1.5">
          <span className="rounded-full bg-surface-3 px-2 py-px font-mono text-2xs text-muted">
            {versionLabel(release)}
          </span>
          {current ? (
            <span className="rounded-full bg-[color-mix(in_srgb,var(--accent)_18%,transparent)] px-2 py-px text-2xs font-medium text-accent">
              now
            </span>
          ) : null}
          {release.phase ? (
            <span className="truncate text-2xs text-faint">{release.phase}</span>
          ) : null}
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted">
            <Dot tone={planning ? "iris" : tone} live={planning || tone === "iris"} />
            {planning ? "planning" : release.status}
          </span>
        </span>
        <span className="truncate text-md font-semibold text-fg">{release.name}</span>
        <span className="line-clamp-2 text-xs text-muted">{release.goal || "No goal yet."}</span>
        <span className="mt-auto flex items-center gap-3">
          <Bar value={done} max={total} />
          <span className="shrink-0 text-2xs text-muted tabular-nums">
            {total > 0 ? `${done} of ${total} tasks done` : "No tasks yet"}
          </span>
        </span>
      </span>
    </Frame>
  );
}

function FeatureNode({
  release,
  feature,
  selected,
  onSelect,
}: {
  release: Release;
  feature: Release["features"][number] | null;
  selected: boolean;
  onSelect: () => void;
}) {
  const tasks = feature
    ? { done: feature.done, total: feature.tasks }
    : progress(release.tasks.filter((t) => !release.features.some((f) => f.id === t.feature)));
  return (
    <Frame
      selected={selected}
      onSelect={onSelect}
      label={feature?.title ?? "Other tasks"}
      {...(feature ? dragRef(`feature:${feature.id}`, feature.title) : {})}
      ports={["top", "bottom"]}
      className={cn(!feature && "border-dashed bg-surface/60")}
    >
      <span className="flex h-full flex-col gap-1 px-3.5 py-3">
        <span className={cn("truncate text-sm font-semibold", feature ? "text-fg" : "text-muted")}>
          {feature?.title ?? "Other"}
        </span>
        <span className="line-clamp-2 text-xs text-faint">
          {feature ? feature.why || "No why yet." : "Tasks not under a feature."}
        </span>
        <span className="mt-auto flex items-center gap-2.5">
          <Bar value={tasks.done} max={tasks.total} />
          <span className="shrink-0 text-2xs text-faint tabular-nums">
            {tasks.total > 0 ? `${tasks.done} of ${tasks.total}` : "No tasks"}
          </span>
        </span>
      </span>
    </Frame>
  );
}

/** A task card's one line about where it is, and its colour. */
function taskWord(
  task: Task,
  sessions: SessionRecord[],
  all: Task[],
): { text: string; tone: Tone; title?: string } {
  if (isBlocked(task)) return { text: "Your turn: answer", tone: "bad" };
  if (needsYou(task, sessions)) return { text: "Needs you", tone: "warn" };
  if (task.status === "review") return { text: "Your turn: review", tone: "warn" };
  if (task.status === "done") return { text: "Done", tone: "neutral" };
  if (task.status === "building") {
    if (task.step === "failed") return { text: "Failed", tone: "bad" };
    if (task.step === "stopped") return { text: "Stopped", tone: "neutral" };
    return { text: "Agent working", tone: "iris" };
  }
  const waits = waitingFor(task, all);
  if (waits.length > 0)
    return {
      text: `Waits for ${waits.length === 1 ? "1 task" : `${waits.length} tasks`}`,
      tone: "neutral",
      title: `after ${waits.map((id) => all.find((t) => t.id === id)?.title ?? id).join(", ")}`,
    };
  return { text: "To do", tone: "neutral" };
}

function TaskNode({
  task,
  picture,
  sessions,
  all,
  selected,
  onSelect,
}: {
  task: Task;
  /** The newest picture it made, as a URL. */
  picture: string | null;
  sessions: SessionRecord[];
  all: Task[];
  selected: boolean;
  onSelect: () => void;
}) {
  const Icon = KIND_ICON[task.kind as keyof typeof KIND_ICON] ?? Sparkles;
  const word = taskWord(task, sessions, all);
  return (
    <Frame
      selected={selected}
      onSelect={onSelect}
      label={`${task.title} · ${word.text}`}
      {...dragRef(`task:${task.id}`, task.title)}
      ports={["left"]}
      className={cn(
        "overflow-hidden",
        !selected && word.tone === "warn" && "border-warn/50",
        !selected && word.tone === "bad" && "border-bad/50",
        !selected && word.tone === "iris" && "border-iris/50",
        task.status === "todo" && !selected && "opacity-85",
      )}
    >
      <span className="flex h-full items-center gap-2.5 px-2.5">
        {picture ? (
          <img
            src={picture}
            alt=""
            loading="lazy"
            draggable={false}
            className="h-8 w-11 shrink-0 rounded-[var(--radius-small)] bg-bg-2 object-cover"
          />
        ) : (
          <span className="grid h-8 w-11 shrink-0 place-items-center rounded-[var(--radius-small)] border border-dashed border-line-2 text-faint">
            {task.status === "done" ? (
              <CircleCheck className="size-3.5 text-ok" />
            ) : (
              <Icon className="size-3.5" aria-label={task.kind} />
            )}
          </span>
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span
            className={cn(
              "truncate text-sm font-medium",
              task.status === "done" ? "text-muted" : "text-fg",
            )}
          >
            {task.title}
          </span>
          <span
            title={word.title}
            className={cn(
              "truncate text-2xs",
              word.tone === "neutral" ? "text-faint" : toneText[word.tone],
            )}
          >
            {word.text}
          </span>
        </span>
      </span>
    </Frame>
  );
}

function ShipNode({
  release,
  selected,
  onSelect,
}: {
  release: Release;
  selected: boolean;
  onSelect: () => void;
}) {
  const shipped = release.status === "shipped";
  const open = release.tasks.filter((t) => t.status !== "done").length;
  const tone = shipped
    ? "var(--ok)"
    : release.status === "shipping"
      ? "var(--accent)"
      : "var(--faint)";
  return (
    <Frame
      selected={selected}
      onSelect={onSelect}
      label={shipped ? "Shipped" : "Ship"}
      ports={["top"]}
    >
      <span className="flex h-full items-center gap-3.5 px-4">
        <span
          className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-3"
          style={{ color: tone }}
        >
          {shipped ? <CircleCheck className="size-4" /> : <Send className="size-4" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-baseline gap-2">
            <span className="font-semibold text-fg">{shipped ? "Shipped" : "Ship"}</span>
            <span className="font-mono text-xs text-faint">
              {versionLabel({ version: shipVersion(release.version) })}
            </span>
          </span>
          <span className="truncate text-xs text-muted">
            {shipped
              ? release.shipped
                ? `on ${release.shipped}`
                : "done"
              : open > 0
                ? `${open === 1 ? "1 task" : `${open} tasks`} left before it can go out`
                : release.kind === "content"
                  ? "Content only: no new build"
                  : "Ready: opens Build with the notes"}
          </span>
        </span>
      </span>
    </Frame>
  );
}

/** A ghost node: click, type a feature, Enter. */
function AddFeature({ release }: { release: Release }) {
  const projectId = useProjectId();
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const add = async () => {
    const t = title.trim();
    if (!t || !projectId) return;
    try {
      await rpc("release.feature.add", {
        project: projectId,
        release: release.id,
        title: t,
        why: "",
      });
      setTitle("");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  if (editing)
    return (
      <input
        // biome-ignore lint/a11y/noAutofocus: opened by a click on purpose
        autoFocus
        aria-label="New feature"
        value={title}
        placeholder="Feature…"
        onChange={(e) => setTitle(e.target.value)}
        onBlur={() => !title.trim() && setEditing(false)}
        onKeyDown={(e) => {
          if (e.key === "Enter") void add();
          if (e.key === "Escape") {
            setTitle("");
            setEditing(false);
          }
        }}
        className="size-full rounded-[var(--radius-sheet)] border border-accent/60 bg-surface px-3.5 text-base text-fg outline-none"
      />
    );
  return (
    <button
      type="button"
      onClick={() => setEditing(true)}
      className="flex size-full items-center justify-center gap-1.5 rounded-[var(--radius-sheet)] border border-dashed border-line-2 text-sm text-faint transition-colors hover:border-accent/60 hover:text-accent"
    >
      <Plus className="size-3.5" />
      Feature
    </button>
  );
}
