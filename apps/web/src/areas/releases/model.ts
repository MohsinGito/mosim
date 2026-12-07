import type { Feature } from "@/generated/Feature";
import type { Release } from "@/generated/Release";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { Task } from "@/generated/Task";
import type { TaskStatus } from "@/generated/TaskStatus";
import type { TraceReport } from "@/generated/TraceReport";

/** A release shows as a flow of nodes or as the Board's columns (`#/releases/<id>/board`). */

/**
 * The node open in the side panel. Tasks use `?task=<id>` (other areas link to it); the rest use
 * `?node=release|ship|f:<feature>`.
 */
export type Selection =
  | { kind: "release" }
  | { kind: "ship" }
  | { kind: "feature"; id: string | null }
  | { kind: "task"; id: string };

export function parseSelection(params: Record<string, string | undefined>): Selection | null {
  if (params.task) return { kind: "task", id: params.task };
  const node = params.node;
  if (node === "release" || node === "ship") return { kind: node };
  if (node === "f:") return { kind: "feature", id: null };
  if (node?.startsWith("f:")) return { kind: "feature", id: node.slice(2) };
  return null;
}

/** The route params for a selection (clears the other key). */
export function selectionParams(sel: Selection | null): Record<string, string | undefined> {
  if (!sel) return { task: undefined, node: undefined };
  if (sel.kind === "task") return { task: sel.id, node: undefined };
  return { task: undefined, node: sel.kind === "feature" ? `f:${sel.id ?? ""}` : sel.kind };
}

/** The release's next step, as one action (the canvas toolbar and the release panel). */
export type Step = "plan" | "build" | "run" | "ship" | null;

export function nextStep(release: Release): Step {
  if (release.status === "planned" || release.status === "planning")
    return release.tasks.length > 0 ? "build" : "plan";
  if (release.status === "building") return "run";
  if (release.status === "shipping") return "ship";
  return null;
}

/** Feature colours (tokens), by the feature's place in the release. */
export const FEATURE_TONES = [
  "accent",
  "iris",
  "info",
  "ok",
  "warn",
  "accent-2",
  "iris-2",
] as const;
export type FeatureTone = (typeof FEATURE_TONES)[number] | "line-2";

export function featureTone(
  release: Pick<Release, "features">,
  feature: string | null,
): FeatureTone {
  const i = release.features.findIndex((f) => f.id === feature);
  return i < 0 ? "line-2" : (FEATURE_TONES[i % FEATURE_TONES.length] ?? "line-2");
}

/** A Board column: a task status, or Blocked (Building tasks waiting on what only the user fixes). */
export type ColumnKey = TaskStatus | "blocked";

/** A Building task held back by something only the user can fix. */
export function isBlocked(task: Task): boolean {
  return task.status === "building" && task.blocked.length > 0;
}

/** `v0.3`. */
export const versionLabel = (r: Pick<Release, "version">) => `v${r.version}`;

/** Tasks done of all. */
export function progress(tasks: readonly Task[]): { done: number; total: number } {
  return { done: tasks.filter((t) => t.status === "done").length, total: tasks.length };
}

/** Features done of all (a feature is done when all its tasks are). */
export function featureProgress(features: readonly Feature[]): { done: number; total: number } {
  return { done: features.filter((f) => f.status === "done").length, total: features.length };
}

/** The `after:` tasks a To do task still waits for (not yet in Review or Done). */
export function waitingFor(task: Task, all: readonly Task[]): string[] {
  return task.after.filter((id) => {
    const t = all.find((x) => x.id === id);
    return t !== undefined && t.status !== "review" && t.status !== "done";
  });
}

/** `34 objects · 28 hand-editable · 6 computed (Level.ts:42 ×5, Hud.ts:10)` (doc 25 Part G). */
export function traceLine(r: TraceReport): string {
  const short = (site: string) => {
    const parts = site.split(":");
    const file = parts.slice(0, -2).join(":");
    return `${file.split("/").pop() ?? file}:${parts.at(-2) ?? ""}`;
  };
  const out = [`${r.objects} objects`];
  if (r.content > 0) out.push(`${r.content} from content`);
  out.push(`${r.editable} hand-editable`);
  if (r.computed > 0) {
    const sites = r.computedSites
      .slice(0, 4)
      .map((s) => (s.count > 1 ? `${short(s.site)} ×${s.count}` : short(s.site)));
    out.push(`${r.computed} computed (${sites.join(", ")})`);
  }
  if (r.untraced > 0) out.push(`${r.untraced} untraced`);
  return out.join(" · ");
}

const STARTED: Record<string, number> = { done: 0, review: 1, building: 2 };

/**
 * The order the release builds in: started tasks first (done, review, building), then To do as
 * the run queue takes it: the first task, in To do order, whose `after:` are all placed.
 */
export function buildOrder(tasks: readonly Task[]): Task[] {
  const started = tasks
    .filter((t) => t.status !== "todo")
    .sort((a, b) => (STARTED[a.status] ?? 3) - (STARTED[b.status] ?? 3));
  const ids = new Set(tasks.map((t) => t.id));
  const placed = new Set(started.map((t) => t.id));
  const out = [...started];
  const todo = tasks.filter((t) => t.status === "todo");
  while (todo.length > 0) {
    // A cycle in `after:` places the first task anyway.
    const i = Math.max(
      todo.findIndex((t) => t.after.every((a) => placed.has(a) || !ids.has(a))),
      0,
    );
    const [next] = todo.splice(i, 1);
    if (!next) break;
    placed.add(next.id);
    out.push(next);
  }
  return out;
}

/** The task to look at next: the one building, then one waiting for review, then the next To do. */
export function nextTask(tasks: readonly Task[]): Task | undefined {
  return (
    tasks.find((t) => t.status === "building") ??
    tasks.find((t) => t.status === "review") ??
    buildOrder(tasks).find((t) => t.status === "todo")
  );
}

/**
 * Tasks grouped under their feature, read in build order: features by their first task to
 * build, tasks within one by theirs. Features with no tasks follow; tasks with no feature last.
 */
export function byFeature(
  release: Pick<Release, "features" | "tasks">,
): { feature: Feature | null; tasks: Task[] }[] {
  const ordered = buildOrder(release.tasks);
  const n = new Map(ordered.map((t, i) => [t.id, i]));
  const first = (tasks: Task[]) =>
    tasks[0] ? (n.get(tasks[0].id) ?? 0) : Number.POSITIVE_INFINITY;
  const groups: { feature: Feature | null; tasks: Task[] }[] = release.features
    .map((f) => ({ feature: f, tasks: ordered.filter((t) => t.feature === f.id) }))
    .sort((a, b) => first(a.tasks) - first(b.tasks));
  const known = new Set(release.features.map((f) => f.id));
  const loose = ordered.filter((t) => !t.feature || !known.has(t.feature));
  if (loose.length > 0) groups.push({ feature: null, tasks: loose });
  return groups;
}

const LIVE = new Set(["running", "checking"]);

/** The open (running, checking or waiting) session of `section.job` for `item`, newest first. */
export function openSession(
  sessions: readonly SessionRecord[],
  section: string,
  job: string,
  item: string,
): SessionRecord | undefined {
  return sessions
    .filter(
      (s) =>
        s.section === section &&
        s.job === job &&
        s.item === item &&
        (LIVE.has(s.status) || s.status === "waiting"),
    )
    .sort((a, b) => b.started - a.started)[0];
}

/**
 * Whether a Building task waits for the user: checks still fail, or its last session asks something.
 * Review and Done never do: opening a finished session's terminal reopens its CLI idle
 * (`waiting`), but nothing was asked.
 */
export function needsYou(task: Task, sessions: readonly SessionRecord[]): boolean {
  if (task.status !== "building") return false;
  if (task.needsYou) return true;
  // Stopped or failed: its CLI may sit open (`waiting`), but nothing was asked; Run goes on.
  if (task.step === "stopped" || task.step === "failed") return false;
  const last = task.sessions.at(-1);
  return sessions.some((s) => s.id === last && s.status === "waiting");
}

/** What a Building task's card says about its step. */
export function stepLabel(task: Task): { text: string; working: boolean } | null {
  if (!task.step || task.status !== "building") return null;
  return { text: task.step, working: false };
}

/** "What's new" drafted from the release's done features (else its done tasks). */
export function whatsNew(release: Release): string {
  const features = release.features.filter((f) => f.status === "done").map((f) => `• ${f.title}`);
  if (features.length > 0) return features.join("\n");
  return release.tasks
    .filter((t) => t.status === "done")
    .map((t) => `• ${t.title}`)
    .join("\n");
}

/** The version Ship sets: `0.3` → `0.3.0`; a full `x.y.z` stays. */
export function shipVersion(version: string): string {
  const parts = version.replace(/^v/, "").split(".");
  return parts.length === 2 ? `${parts.join(".")}.0` : parts.join(".");
}

/* ---------- Flow layout ---------- */

/** Node sizes and gaps on the canvas, in canvas pixels. */
export const NODE = {
  release: { w: 420, h: 124 },
  feature: { w: 260, h: 104 },
  task: { w: 232, h: 56 },
  ship: { w: 320, h: 68 },
  add: { w: 148, h: 104 },
} as const;
/** Tasks hang under their feature, indented so the feature's spine runs down their left. */
export const TASK_INDENT = NODE.feature.w - NODE.task.w;
const COL_GAP = 36;
const ROW_GAP = 76;
/** Above ship: room for the columns' edges to drop to their shared rail and turn in. */
const SHIP_GAP = 96;
const TASK_TOP = 24;
const TASK_GAP = 10;

export type FlowNode =
  | { key: string; kind: "release"; x: number; y: number; w: number; h: number }
  | { key: string; kind: "ship"; x: number; y: number; w: number; h: number }
  | { key: string; kind: "add"; x: number; y: number; w: number; h: number }
  | {
      key: string;
      kind: "feature";
      feature: Feature | null;
      x: number;
      y: number;
      w: number;
      h: number;
    }
  | { key: string; kind: "task"; task: Task; x: number; y: number; w: number; h: number };

/** `done` (finished), `live` (being built), `wait` (an `after:` not met yet), `idle`. */
export type EdgeState = "done" | "live" | "wait" | "idle";

/**
 * `down`: bottom of one node to the top of the next (release → feature, column → ship).
 * `spine`: down a feature's left side into one of its tasks. `after`: an `after:` link.
 */
export type EdgeShape = "down" | "spine" | "after";

export interface FlowEdge {
  key: string;
  from: string;
  to: string;
  state: EdgeState;
  shape: EdgeShape;
}

export interface FlowLayout {
  nodes: FlowNode[];
  edges: FlowEdge[];
  width: number;
  height: number;
}

const taskEdge = (t: Task): EdgeState =>
  t.status === "done" ? "done" : t.status === "building" ? "live" : "idle";

const allDone = (tasks: readonly Task[]) =>
  tasks.length > 0 && tasks.every((t) => t.status === "done");

/**
 * The release as a tree read top to bottom: the release, its features side by side in one row,
 * each feature's tasks in a column under it, then ship. `after:` links join tasks. Positions are
 * fixed by the data, so the picture never jumps while tasks change state.
 */
export function flowLayout(release: Release, opts: { canAdd: boolean }): FlowLayout {
  const groups = byFeature(release);
  const cols = groups.length;
  const rowW =
    cols * NODE.feature.w +
    (opts.canAdd ? NODE.add.w : 0) +
    Math.max(0, cols + (opts.canAdd ? 1 : 0) - 1) * COL_GAP;
  const width = Math.max(rowW, NODE.release.w, NODE.ship.w);
  const left = (width - rowW) / 2;
  const yRow = NODE.release.h + ROW_GAP;

  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  let bottom = yRow;
  groups.forEach(({ feature, tasks }, i) => {
    const x = left + i * (NODE.feature.w + COL_GAP);
    const fKey = `f:${feature?.id ?? ""}`;
    nodes.push({ key: fKey, kind: "feature", feature, x, y: yRow, ...NODE.feature });
    edges.push({
      key: `release>${fKey}`,
      from: "release",
      to: fKey,
      shape: "down",
      state: allDone(tasks) ? "done" : tasks.some((t) => t.status === "building") ? "live" : "idle",
    });
    let y = yRow + NODE.feature.h + TASK_TOP;
    let last = fKey;
    for (const t of tasks) {
      const tKey = `t:${t.id}`;
      nodes.push({ key: tKey, kind: "task", task: t, x: x + TASK_INDENT, y, ...NODE.task });
      edges.push({
        key: `${fKey}>${tKey}`,
        from: fKey,
        to: tKey,
        shape: "spine",
        state: taskEdge(t),
      });
      y += NODE.task.h + TASK_GAP;
      last = tKey;
    }
    edges.push({
      key: `${last}>ship`,
      from: last,
      to: "ship",
      shape: "down",
      state: allDone(tasks) ? "done" : "idle",
    });
    bottom = Math.max(bottom, tasks.length > 0 ? y - TASK_GAP : yRow + NODE.feature.h);
  });
  if (opts.canAdd) {
    const x = left + cols * (NODE.feature.w + COL_GAP);
    nodes.push({ key: "add", kind: "add", x, y: yRow, ...NODE.add });
    if (cols === 0) {
      edges.push({ key: "release>add", from: "release", to: "add", shape: "down", state: "idle" });
      bottom = yRow + NODE.add.h;
    }
  }
  if (cols === 0 && !opts.canAdd)
    edges.push({ key: "release>ship", from: "release", to: "ship", shape: "down", state: "idle" });

  // `after:` links, from the task needed to the one that waits.
  const ids = new Set(release.tasks.map((t) => t.id));
  for (const t of release.tasks) {
    const waits = new Set(waitingFor(t, release.tasks));
    for (const a of t.after) {
      if (!ids.has(a)) continue;
      const before = release.tasks.find((x) => x.id === a);
      edges.push({
        key: `after:${a}>${t.id}`,
        from: `t:${a}`,
        to: `t:${t.id}`,
        shape: "after",
        state: waits.has(a) ? "wait" : before?.status === "done" ? "done" : "idle",
      });
    }
  }

  const yShip = cols === 0 && !opts.canAdd ? yRow : bottom + SHIP_GAP;
  nodes.unshift({
    key: "release",
    kind: "release",
    x: (width - NODE.release.w) / 2,
    y: 0,
    ...NODE.release,
  });
  nodes.push({ key: "ship", kind: "ship", x: (width - NODE.ship.w) / 2, y: yShip, ...NODE.ship });
  return { nodes, edges, width, height: yShip + NODE.ship.h };
}

/** The node key a selection highlights on the canvas. */
export function selectionKey(sel: Selection | null): string | null {
  if (!sel) return null;
  if (sel.kind === "task") return `t:${sel.id}`;
  if (sel.kind === "feature") return `f:${sel.id ?? ""}`;
  return sel.kind;
}

/** The selection a canvas node key opens. */
export function keySelection(key: string | null): Selection | null {
  if (key === null) return null;
  if (key === "release" || key === "ship") return { kind: key };
  if (key.startsWith("t:")) return { kind: "task", id: key.slice(2) };
  if (key.startsWith("f:")) return { kind: "feature", id: key.slice(2) || null };
  return null;
}
