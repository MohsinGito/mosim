import type { JsonObject, TreeNode } from "@mosim/runtime";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useContent, useKit, useProject, useProjectId } from "@/data/project";
import type { Device } from "@/generated/Device";
import {
  Badge,
  Button,
  confirmDelete,
  EmptyState,
  Handle,
  Pane,
  Resizable,
  Split,
  Tabs,
} from "@/kit";
import { Check, RotateCcw } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { usePlay } from "@/stores/play";
import { activeSceneSlot, useScene } from "@/stores/scene";
import { countBadge, LintList } from "./Bottom";
import { CodeInspector } from "./CodeInspector";
import type { Zoom } from "./GameFrame";
import { Hierarchy } from "./Hierarchy";
import { Inspector } from "./Inspector";
import {
  patchContent,
  refOfFile,
  sendLink,
  targetOf,
  useContentFile,
  useEdits,
  useSession,
} from "./link";
import { TOOLS } from "./SharedScene";

/*
 * The standard Scene editor (doc 05): the canvas (`SharedScene`, placed over a `SceneSlot`), its
 * options bar, the hierarchy, the inspector and the lint list. Play composes these with its Game
 * view; every other tab that opens a scene, actor or layout uses `SceneEditor`, so a change to the
 * editor shows everywhere and a layout looks and edits the same wherever it is opened.
 */

/** A view's top bar: its tab (or name), then its own options. */
export function ViewBar({ lead, children }: { lead: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1 border-b border-line px-3">
      {lead}
      {children ? (
        <>
          <span className="mx-2 h-4 w-px shrink-0 bg-line" />
          {children}
        </>
      ) : null}
    </div>
  );
}

/** Selects nodes in a session's canvas and in the Play store together. */
export function useSelectNode(session: "scene" | "game" | "scenario") {
  const projectId = useProjectId();
  return (id: string | null, all?: string[]) => {
    const play = usePlay.getState();
    if (all) play.setSelection(all, id);
    else play.setSelected(id);
    if (projectId) void sendLink(projectId, session, { type: "select", id });
  };
}

/**
 * Undo/redo while `active`, and with `tools` the scene tool keys (Q W E R T) and F to focus the
 * selection. The canvas sends its own keys.
 */
export function useSceneKeys(active: boolean, tools: boolean) {
  const projectId = useProjectId();
  const tree = useRef<TreeNode[]>([]);
  tree.current = useSession("scene")?.tree ?? [];
  useEffect(() => {
    if (!active || !projectId) return;
    const onKey = (e: KeyboardEvent) => {
      if (typing(e)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      if (mod && (key === "z" || key === "y")) {
        e.preventDefault();
        const redo = key === "y" || e.shiftKey;
        void rpc(redo ? "content.redo" : "content.undo", { project: projectId });
        return;
      }
      if (mod || !tools) return;
      const play = usePlay.getState();
      if ((e.key === "Delete" || e.key === "Backspace") && play.selected) {
        // Removes a node that sits in a file's list of children (an instance placed by hand).
        const node = tree.current.find((n) => n.id === play.selected);
        const source = node && "file" in node.source ? node.source : undefined;
        if (!source || !/\/children\/\d+$/.test(source.pointer)) return;
        e.preventDefault();
        play.setSelected(null);
        void sendLink(projectId, "scene", { type: "select", id: null });
        void patchContent(
          projectId,
          source.file,
          [{ op: "remove", path: source.pointer }],
          `Delete ${node?.name ?? "node"}`,
          undefined,
          true,
        );
        return;
      }
      const t = TOOLS.find((x) => x.key.toLowerCase() === key);
      if (t) play.setTool(t.tool);
      if (key === "f" && play.selected) {
        // A Scenario's stage frames it in Mosim; a scene's editor camera does in the game.
        if (activeSceneSlot(useScene.getState().slots)?.target.startsWith("scenario:"))
          play.frameSelection();
        else void sendLink(projectId, "scene", { type: "focus", id: play.selected });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [active, tools, projectId]);
}

function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}

/**
 * Play's Save and Reset: an edit in the Scene view (a drag, a field, a Scenario) shows at once but
 * stays unsaved until Save; Reset puts everything back as it was at the last Save.
 */
export function SceneOptions() {
  const edits = useEdits();
  const projectId = useProjectId();
  const [busy, setBusy] = useState(false);
  const unsaved = edits?.unsaved.length ?? 0;
  const save = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      await rpc("edits.save", { project: projectId });
      toast.success("Saved");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  const reset = async () => {
    if (!projectId) return;
    const yes = await confirmDelete({
      title: "Reset your changes?",
      description: "Everything you changed since your last save goes back to how it was.",
      action: "Reset",
    });
    if (!yes) return;
    setBusy(true);
    try {
      const out = await rpc("edits.reset", { project: projectId });
      if (out.skipped.length > 0)
        toast.warning("Some changes were left as they are: something else changed them since");
      else toast.success("Back to your last save");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  if (unsaved === 0)
    return (
      <SaveState
        dirty={(edits?.dirty.length ?? 0) > 0}
        error={edits?.error ?? null}
        saved={edits?.saved_at ?? null}
      />
    );
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <Badge tone="warn" title={edits?.unsaved.join("\n") ?? ""}>
        Unsaved changes
      </Badge>
      <Button
        size="sm"
        variant="ghost"
        icon={RotateCcw}
        disabled={busy}
        onClick={() => void reset()}
      >
        Reset
      </Button>
      <Button size="sm" variant="primary" icon={Check} disabled={busy} onClick={() => void save()}>
        Save
      </Button>
    </div>
  );
}

function SaveState({
  dirty,
  saved,
  error,
}: {
  dirty: boolean;
  saved: number | null;
  error: string | null;
}) {
  if (error)
    return (
      <Badge tone="bad" title={error}>
        Not saved
      </Badge>
    );
  if (dirty) return <Badge>Saving…</Badge>;
  if (!saved) return null;
  return (
    <Badge title={`Up to date as of ${new Date(saved).toLocaleTimeString()}`}>
      <Check className="size-3 text-ok" /> Saved
    </Badge>
  );
}

export interface SceneTarget {
  /** `scene:…`, `actor:…` or `ui:…`. */
  target: string | undefined;
  device: Device | undefined;
  /** A layout's sample state. */
  state?: string | undefined;
  safeOn: boolean;
  zoom: Zoom;
}

/** Where the shared Scene view shows in a tab while `active` (see `SharedScene`). */
function SceneSlotBox({ owner, active, ...at }: SceneTarget & { owner: string; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const setSlot = useScene((s) => s.setSlot);
  const { target, device, state, safeOn, zoom } = at;
  useEffect(() => {
    const el = ref.current;
    if (!el || !target) return;
    setSlot(owner, { el, active, target, device, state, safeOn, zoom });
  }, [owner, active, target, device, state, safeOn, zoom, setSlot]);
  useEffect(() => () => setSlot(owner, null), [owner, setSlot]);
  return <div ref={ref} className="relative min-h-0 min-w-0 flex-1 bg-bg" />;
}

/** The Scene view: its bar (with a `lead`: tab or name, then the save state) over the shared canvas. */
export function SceneView({
  owner,
  active,
  lead,
  className,
  ...at
}: SceneTarget & { owner: string; active: boolean; lead?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-1 flex-col", className)}>
      {lead ? <ViewBar lead={lead}>{at.target ? <SceneOptions /> : null}</ViewBar> : null}
      {at.target ? (
        <SceneSlotBox owner={owner} active={active} {...at} />
      ) : (
        <EmptyState art="compass" title="Nothing to edit yet">
          Ask the dock to make a scene.
        </EmptyState>
      )}
    </div>
  );
}

/** The hierarchy of what a session shows: the Scene view's, or the running game's. */
export function SceneHierarchy({
  session: name,
  current,
  onOpenRef,
}: {
  session: "scene" | "game" | "scenario";
  /** The ref open in the Scene view: double-clicking a node from another file opens that file. */
  current: string | undefined;
  onOpenRef: (ref: string) => void;
}) {
  const projectId = useProjectId();
  const session = useSession(name);
  const selected = usePlay((s) => s.selected);
  const selection = usePlay((s) => s.selection);
  const select = useSelectNode(name);
  // A stopped game's outliner is empty; the scene view keeps its tree.
  const live = name === "scene" || session?.connected;
  return (
    <Hierarchy
      tree={live ? (session?.tree ?? []) : []}
      selected={selected}
      selection={selection}
      onSelect={select}
      onOpen={(n: TreeNode) => {
        if (n.type === "actor" || /actor/i.test(n.type)) return;
        if ("file" in n.source) {
          const r = refOfFile(n.source.file);
          if (r && r !== current) onOpenRef(r);
        }
      }}
      onDropActor={(actor) => {
        if (projectId) void sendLink(projectId, "scene", { type: "drop", actor, x: 160, y: 160 });
      }}
    />
  );
}

/** The inspector for the Scene view's selection: a file node, a code-made object, or a hint. */
export function SceneInspector({
  target: ref,
  device,
  onOpenRef,
}: {
  target: string | undefined;
  device: Device | undefined;
  onOpenRef: (ref: string) => void;
}) {
  const project = useProject();
  const projectId = useProjectId();
  const items = useContent() ?? [];
  const kit = useKit() as JsonObject | undefined;
  const scene = useSession("scene");
  const selected = usePlay((s) => s.selected);
  const target = targetOf(ref);
  const sceneFile = useContentFile(target?.mode === "scene" ? target.file : null);
  const layers = Array.isArray(sceneFile?.layers) ? sceneFile.layers.map(String) : [];
  const node = scene?.tree.find((n) => n.id === selected);
  const source = node && "file" in node.source ? node.source : undefined;
  if (!project || !projectId) return null;
  if (node && source)
    return (
      <Inspector
        key={node.id}
        project={projectId}
        file={source.file}
        pointer={source.pointer}
        id={node.id}
        name={node.name}
        tokens={kit}
        slices={kit?.slices as JsonObject | undefined}
        moments={items.filter((i) => i.kind === "moment").map((i) => i.id)}
        rect={scene?.rects[node.id]}
        parentRect={node.parent ? scene?.rects[node.parent] : undefined}
        canvas={{ w: device?.width ?? 390, h: device?.height ?? 844 }}
        design={project.config.design}
        layers={layers}
        onPreviewMoment={(m) =>
          void sendLink(projectId, "scene", { type: "moment", id: m, at: { node: node.id } })
        }
        onOpenActor={onOpenRef}
      />
    );
  if (node?.id.startsWith("code:"))
    return <CodeInspector key={node.id} project={projectId} session={scene} node={node} />;
  if (node)
    return (
      <p className="text-xs text-muted">
        <span className="font-medium text-fg">{node.name}</span> is made by code. Ask the dock to
        change it, or move it into a screen or actor file.
      </p>
    );
  return (
    <EmptyState compact art="compass" title="Select a node">
      Click something to edit it.
    </EmptyState>
  );
}

export interface EditorTab {
  value: string;
  label: string;
  badge?: ReactNode;
  body: ReactNode;
}

/**
 * The whole Scene editor for one target: hierarchy, Scene view, inspector, and a bottom panel
 * with the live lint plus any `tabs` the host adds. Panels follow Play's (Layout menu).
 */
export function SceneEditor({
  owner,
  active,
  lead,
  tabs = [],
  onOpenRef,
  ...at
}: SceneTarget & {
  owner: string;
  active: boolean;
  lead: ReactNode;
  tabs?: EditorTab[];
  onOpenRef: (ref: string) => void;
}) {
  const panels = usePlay((s) => s.panels);
  const scene = useSession("scene");
  const select = useSelectNode("scene");
  const lint = scene?.lint ?? [];
  const all: EditorTab[] = [
    ...tabs,
    {
      value: "lint",
      label: "Lint",
      badge: countBadge(lint.length, "warn"),
      body: <LintList issues={lint} onSelect={(id) => select(id)} />,
    },
  ];
  const [tab, setTab] = useState(all[0]?.value ?? "lint");
  const shown = all.find((t) => t.value === tab) ?? all[0];
  useSceneKeys(active, true);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Split className="min-h-0 flex-1">
        {panels.hierarchy ? (
          <>
            <Pane defaultSize={220} minSize={160} className="overflow-hidden p-2">
              <SceneHierarchy session="scene" current={at.target} onOpenRef={onOpenRef} />
            </Pane>
            <Handle />
          </>
        ) : null}
        <Pane minSize={320} className="min-w-0">
          <div className="flex h-full min-h-0 min-w-0">
            <SceneView owner={owner} active={active} lead={lead} {...at} />
          </div>
        </Pane>
        {panels.inspector && at.target ? (
          <>
            <Handle />
            <Pane defaultSize={320} minSize={260} className="overflow-auto bg-surface p-4">
              <SceneInspector target={at.target} device={at.device} onOpenRef={onOpenRef} />
            </Pane>
          </>
        ) : null}
      </Split>
      {panels.bottom ? (
        <Resizable
          id={`${owner}.bottom`}
          edge="top"
          size={200}
          min={120}
          max={640}
          className="flex flex-col border-t border-line"
        >
          <div className="flex items-center gap-2 px-3 pt-1">
            <Tabs
              value={shown?.value ?? "lint"}
              onChange={setTab}
              tabs={all.map(({ value, label, badge }) => ({ value, label, badge }))}
            />
          </div>
          {shown?.body}
        </Resizable>
      ) : null}
    </div>
  );
}
