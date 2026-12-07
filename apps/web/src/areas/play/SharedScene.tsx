import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { topics, useContent, useProject, useProjectId, useThumbs } from "@/data/project";
import { useRpc } from "@/data/queries";
import { useTopic } from "@/data/topics";
import { runJob } from "@/dock/ask";
import type { ScenariosState } from "@/generated/ScenariosState";
import { Button, FloatBar, FloatDivider, IconButton, Menu, Select, Spinner } from "@/kit";
import {
  Grid3x3,
  Hand,
  Move,
  Play,
  RotateCw,
  Scaling,
  Smartphone,
  Sparkles,
  SquareDashed,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { useApp } from "@/stores/app";
import { type PlayTool, usePlay } from "@/stores/play";
import { activeSceneSlot, type SceneSlot, useScene } from "@/stores/scene";
import { ServerLog } from "./DevServer";
import { GameFrame, scaleFor, useBox } from "./GameFrame";
import { LandscapeButton } from "./GameView";
import {
  deviceFromParams,
  gameUrl,
  isOwnedFile,
  sendLink,
  stageUrl,
  targetOf,
  useContentFile,
  useDevUrl,
  useFileOf,
  usePlayParams,
  useSession,
} from "./link";
import {
  RunProgress,
  useAutoServer,
  useRunState,
  useShowScenario,
  useStartServer,
} from "./RunState";
import { scenarioPicture } from "./ScenarioTiles";
import { useSlotBox } from "./SharedGame";

/** A URL with one more query parameter. */
const withQuery = (url: string, q: string) => `${url}${url.includes("?") ? "&" : "?"}${q}`;

export const TOOLS: { tool: PlayTool; icon: typeof Hand; label: string; key: string }[] = [
  { tool: "hand", icon: Hand, label: "Hand (pan, wheel zooms)", key: "Q" },
  { tool: "move", icon: Move, label: "Move", key: "W" },
  { tool: "rotate", icon: RotateCw, label: "Rotate", key: "E" },
  { tool: "scale", icon: Scaling, label: "Scale", key: "R" },
  { tool: "rect", icon: SquareDashed, label: "Rect (resize by edges and corners)", key: "T" },
];

/**
 * The one Scene view every tab shares (doc 05): a scene, actor or layout open in the game's
 * editor (link session `scene`). It is mounted once, beside the areas, and placed over the active
 * `SceneSlot`, like `SharedGame`; the slot says what to open. Selection, tool, snap and grid live
 * in the Play store, so the hierarchy and inspector beside any slot read the same state.
 */
export function SharedScene() {
  const projectId = useProjectId();
  const devUrl = useDevUrl();
  const project = useProject();
  const _contentDir = project?.config.content ?? "mosim";
  const slots = useScene((s) => s.slots);
  const overlays = usePlay((s) => s.overlays);
  const session = useSession("scene");
  const host = useRef<HTMLDivElement>(null);
  const slot = activeSceneSlot(slots);
  // The last slot shown: the editor stays loaded while no tab shows it.
  const [last, setLast] = useState<SceneSlot | null>(null);
  if (slot && slot !== last) setLast(slot);
  // Once Play is open, a game with Scenarios gets its game ready here, hidden and on no Scenario
  // yet, so the first one picked opens in place at once.
  const area = useApp((s) => s.route.area);
  const scenarios = useTopic<ScenariosState>(
    projectId ? topics.part(projectId, "scenarios") : null,
  );
  const params = usePlayParams();
  const [warm, setWarm] = useState(false);
  if (!warm && area === "play" && (scenarios?.scenarios.length ?? 0) > 0) setWarm(true);
  const at: Omit<SceneSlot, "el" | "active"> | null =
    slot ??
    last ??
    (warm
      ? {
          target: "scenario:",
          device: deviceFromParams(project?.devices ?? [], params),
          state: undefined,
          safeOn: params.safe !== "0",
          zoom: "fit",
        }
      : null);
  const box = useSlotBox(host, slot?.el);
  useCanvasSync(projectId, session?.connected ?? false);

  const target =
    at?.target === "scenario:" ? { mode: "scenario" as const, id: "" } : targetOf(at?.target);
  const layout = target?.mode === "layout";
  // A Scenario is the real game on the device, paused with its editor once the Scenario has run.
  const scenario = target?.mode === "scenario";
  const device = at?.device;
  const items = useContent();
  // One of the game's own content files may name the Scenario that shows it in the game.
  const fileOf = useFileOf();
  const own =
    target?.mode === "layout" || target?.mode === "actor"
      ? fileOf(target.mode === "layout" ? "ui" : "actor", target.id)
      : null;
  const ownFile = own && isOwnedFile(own) ? own : null;
  const see = useRpc(
    "content.see",
    projectId && ownFile ? { project: projectId, file: ownFile } : null,
  ).data?.scenarios;
  // Asked again when the file names another Scenario, and when the Scenarios change.
  const named = useContentFile(ownFile)?.see;
  const client = useQueryClient();
  // biome-ignore lint/correctness/useExhaustiveDependencies: these are the triggers
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["content.see"] });
  }, [client, named, scenarios]);
  const stateNames = (layout ? items?.find((i) => i.ref === at?.target)?.states : undefined) ?? [];
  const state = at?.state && stateNames.includes(at.state) ? at.state : undefined;

  // A state swap doesn't need a reload: the runtime replaces the sample data.
  const connected = session?.connected;
  // biome-ignore lint/correctness/useExhaustiveDependencies: resent when the game (re)connects
  useEffect(() => {
    if (layout && projectId)
      void sendLink(projectId, "scene", {
        type: "state",
        layout: target.id,
        state: state ?? "default",
      });
  }, [layout, projectId, target?.id, state, connected]);

  const safe = (layout || scenario) && device && at?.safeOn ? device.safe : undefined;
  // Phaser opens everything on the stage with the device's screen outlined (what the player
  // sees), a screen laid out inside it; others show a screen in a phone.
  const phaser = project?.config.engine === "phaser";
  const framed = phaser ? device : undefined;
  const staged = layout ? framed : undefined;
  // Scenarios share one open game (a pick runs the next one in it), so they don't reload it.
  // Scenes, actors and screens draw on Mosim's own stage from their files (no game server); a
  // Scenario, and a scene written as code (`.scene.ts`), need the game running.
  const codeScene =
    target?.mode === "scene" &&
    /\.scene\.[cm]?[jt]sx?$/.test(items?.find((i) => i.ref === at?.target)?.path ?? "");
  const onStage = phaser && !!target && !scenario && !codeScene;
  const key = `${onStage ? "stage" : "game"}|${scenario ? "scenario" : at?.target}|${layout || scenario || framed ? `${device?.id}~${device?.width}x${device?.height}` : ""}|${safe?.join(",") ?? ""}`;
  const loaded = useRef<{ key: string; src: string; scenario?: string } | null>(null);
  if ((devUrl || onStage) && projectId && target && loaded.current?.key !== key) {
    const page = (p: Parameters<typeof gameUrl>[2]) =>
      onStage ? stageUrl(projectId, p) : gameUrl(devUrl ?? "", projectId, p);
    loaded.current = {
      key,
      ...(scenario ? { scenario: target.id } : {}),
      src: page(
        target.mode === "scenario"
          ? {
              mode: "game",
              session: "scene",
              scenario: target.id,
              edit: true,
              ...(device ? { device: device.id } : {}),
              ...(safe ? { safe } : {}),
            }
          : {
              mode: target.mode,
              session: "scene",
              ...(target.mode === "scene" ? { scene: target.id } : { id: target.id }),
              ...(state ? { state } : {}),
              ...(layout && device ? { device: device.id } : {}),
              ...(safe ? { safe } : {}),
              ...(framed ? { frame: [framed.width, framed.height] as [number, number] } : {}),
            },
      ),
    };
  }

  // Another Scenario picked: the open game runs it in place. A game that settles on another one
  // lost the pick (a page reloading for an earlier pick took it), so it is asked again.
  const settledOn = session?.status?.paused ? session.status.scenario : undefined;
  useEffect(() => {
    const page = loaded.current;
    if (!scenario || !projectId || !connected || !page) return;
    const lost = !!settledOn && settledOn !== target.id;
    if (page.scenario === target.id && !lost) return;
    page.scenario = target.id;
    void sendLink(projectId, "scene", { type: "open-scenario", id: target.id });
  }, [scenario, projectId, connected, target?.id, settledOn]);

  const gameRun = useRunState(session, !!at && !!target);
  // The stage needs no server: it is running once it connects.
  const run: typeof gameRun = onStage
    ? { ...gameRun, phase: session?.connected ? "running" : "loading" }
    : gameRun;
  useAutoServer(!!slot && !onStage);
  const { start } = useStartServer();
  const [log, setLog] = useState(false);
  const thumbs = useThumbs();
  const firstDevice = project?.devices[0];
  // The scene's last saved picture shows while the live one gets ready.
  const thumbKey =
    target && (target.mode === "scene" || target.mode === "actor") && firstDevice
      ? `${target.mode}~${target.id}@cut.${firstDevice.id}`
      : "";
  const thumbAt = thumbKey ? thumbs?.shots[thumbKey] : undefined;
  // A Scenario's picture (its approved look, else its last replay) shows while the game gets there.
  const scenarioPic =
    scenario && projectId
      ? scenarioPicture(
          projectId,
          scenarios?.scenarios.find((s) => s.id === target.id),
        )
      : undefined;
  const placeholder =
    scenarioPic ??
    (thumbAt !== undefined && projectId
      ? withQuery(fileUrl(projectId, `${thumbs?.dir}/${thumbKey}.png`), `t=${thumbAt}`)
      : undefined);

  if (!at || !target || !loaded.current || !projectId) return <div ref={host} hidden />;
  const shown = !!slot && !!box;
  // A Scenario shows once its game has frozen on it, never while it gets there.
  const ready =
    run.phase === "running" &&
    (!scenario || (!!session?.status?.paused && session.status.scenario === target.id));
  const pane = { w: box?.width ?? 800, h: box?.height ?? 600 };
  const phone = (layout && !staged) || scenario ? device : undefined;
  const frame = (frameScale: number) => (
    <GameFrame
      title="Scene view"
      src={loaded.current?.src ?? ""}
      width={w}
      height={h}
      fluid={!phone}
      scale={frameScale}
      bezel={!scenario && !!phone && phone.kind !== "desktop"}
      flat={scenario}
      session={session}
      selected={null}
      safe={phone ? phone.safe : undefined}
      showSafe={!!phone && !scenario && overlays.safe && at.safeOn}
      showBounds={overlays.bounds}
      showLint={overlays.lint}
      onDrop={(actor, x, y) => void sendLink(projectId, "scene", { type: "drop", actor, x, y })}
    />
  );
  const w = phone ? phone.width : Math.max(320, Math.round(pane.w - 24));
  const h = phone ? phone.height : Math.max(240, Math.round(pane.h - 24));
  const scale = phone ? scaleFor(at.zoom, pane, w, h) : 1;
  return (
    <div
      ref={host}
      aria-hidden={!shown}
      className={
        shown
          ? "absolute z-10 grid place-items-center overflow-auto bg-bg-2"
          : "pointer-events-none invisible absolute"
      }
      style={box ?? { left: 0, top: 0, width: 1, height: 1 }}
    >
      {scenario ? (
        <ScenarioStage width={w} height={h} target={target.id} rects={session?.rects}>
          {frame}
        </ScenarioStage>
      ) : (
        frame(scale)
      )}
      {shown && !ready ? (
        <div className="absolute inset-0 grid place-items-center bg-bg">
          {placeholder ? (
            <img
              alt=""
              src={placeholder}
              className="absolute inset-0 m-auto max-h-[calc(100%-48px)] max-w-[calc(100%-48px)] object-contain opacity-60"
            />
          ) : null}
          {run.phase === "failed" || run.phase === "off" ? (
            <RunProgress
              state={run}
              what="scene"
              onRetry={start}
              onLog={() => setLog(true)}
              className="relative"
            />
          ) : (
            <span
              role="status"
              className="relative flex items-center gap-2 rounded-full border border-line-2 bg-surface/95 px-3 py-1.5 text-sm text-muted shadow-float backdrop-blur-md"
            >
              <Spinner className="text-accent" />
              Loading view…
            </span>
          )}
        </div>
      ) : null}
      <ServerLog open={log} onOpenChange={setLog} />
      {shown ? (
        <FloatingTools
          projectId={projectId}
          layout={layout}
          scenario={scenario ? target.id : undefined}
          see={ownFile ? (see ?? []) : undefined}
        />
      ) : null}
    </div>
  );
}

const MIN_ZOOM = 0.05;
const MAX_ZOOM = 8;
/** The scene grid's step (world px), doubled while it is drawn tighter than `GRID_MIN`, as in a scene. */
const GRID = 64;
const GRID_MIN = 12;

/**
 * A Scenario's game on a stage that looks and handles like a scene's (doc 29): the game stays at
 * the device's size (so it lays out as the player sees it), outlined as a scene outlines the
 * device's screen, and the grid around it pans and zooms. The hand tool, space or a
 * middle/right drag pans and the wheel zooms at the pointer, over the game too (its editor
 * passes them on as `mosim-stage`); a click on the empty stage clears the selection; F and Frame
 * selection centre the selection.
 */
function ScenarioStage({
  width,
  height,
  target,
  rects,
  children,
}: {
  width: number;
  height: number;
  target: string;
  rects: Record<string, { x: number; y: number; w: number; h: number }> | undefined;
  children: (scale: number) => ReactNode;
}) {
  const projectId = useProjectId();
  const [ref, box] = useBox<HTMLDivElement>();
  const tool = usePlay((s) => s.tool);
  const grid = usePlay((s) => s.overlays.grid);
  const selected = usePlay((s) => s.selected);
  const frameTick = usePlay((s) => s.frameTick);
  // Fitted as a scene fits the device's screen: a small margin around it.
  const fit = Math.max(MIN_ZOOM, Math.min(box.w / (width * 1.1), box.h / (height * 1.1), MAX_ZOOM));
  const [view, setView] = useState<{ zoom: number; x: number; y: number } | null>(null);
  const scale = view?.zoom ?? fit;
  const left = (box.w - width * scale) / 2 + (view?.x ?? 0);
  const top = (box.h - height * scale) / 2 + (view?.y ?? 0);
  const [space, setSpace] = useState(false);
  const drag = useRef<{ x: number; y: number } | null>(null);
  const [panning, setPanning] = useState(false);

  // Another Scenario starts framed again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on a new Scenario
  useEffect(() => setView(null), [target]);

  const pan = (dx: number, dy: number) =>
    setView((v) => ({ zoom: v?.zoom ?? fit, x: (v?.x ?? 0) + dx, y: (v?.y ?? 0) + dy }));
  /** Zooms by `k` keeping the stage point (`px`, `py`) still. */
  const zoomAt = (k: number, px: number, py: number) =>
    setView((v) => {
      const from = v?.zoom ?? fit;
      const to = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, from * k));
      const r = to / from;
      const cx = px - box.w / 2;
      const cy = py - box.h / 2;
      const x = v?.x ?? 0;
      const y = v?.y ?? 0;
      return { zoom: to, x: cx - (cx - x) * r, y: cy - (cy - y) * r };
    });
  /** Centres the selection (canvas CSS px), zoomed to fit it with room around. */
  const frameSelection = () => {
    const r = selected ? rects?.[selected] : undefined;
    if (!r) return setView(null);
    const z = Math.min(
      MAX_ZOOM,
      Math.max(MIN_ZOOM, Math.min(box.w / (r.w * 2.5 || 1), box.h / (r.h * 2.5 || 1))),
    );
    setView({
      zoom: z,
      x: (width / 2 - (r.x + r.w / 2)) * z,
      y: (height / 2 - (r.y + r.h / 2)) * z,
    });
  };
  const frameRef = useRef(frameSelection);
  frameRef.current = frameSelection;
  useEffect(() => {
    if (frameTick) frameRef.current();
  }, [frameTick]);

  // The game's editor passes its wheel, pans and F on (iframe CSS px).
  const live = useRef({ pan, zoomAt, left, top, scale });
  live.current = { pan, zoomAt, left, top, scale };
  useEffect(() => {
    const on = (e: MessageEvent) => {
      const el = ref.current;
      const d = e.data as {
        type?: string;
        pan?: [number, number];
        zoom?: number;
        at?: [number, number];
        frame?: boolean;
      };
      if (!el || d?.type !== "mosim-stage") return;
      if (e.source !== el.querySelector("iframe")?.contentWindow) return;
      const l = live.current;
      if (d.pan) l.pan(d.pan[0] * l.scale, d.pan[1] * l.scale);
      if (d.zoom && d.at) l.zoomAt(d.zoom, l.left + d.at[0] * l.scale, l.top + d.at[1] * l.scale);
      if (d.frame) frameRef.current();
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [ref]);

  // Space held over the stage pans, as in a scene.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.code === "Space" && !(e.target instanceof HTMLInputElement)) setSpace(true);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpace(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const handOn = tool === "hand" || space;
  let step = GRID * scale;
  while (step < GRID_MIN) step *= 2;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a pointer stage (pan and zoom); F and the bar's buttons are the keyboard path
    <div
      ref={ref}
      className={`absolute inset-0 touch-none overflow-hidden bg-stage ${handOn || panning ? (panning ? "cursor-grabbing" : "cursor-grab") : ""}`}
      style={
        grid
          ? {
              backgroundImage:
                "linear-gradient(var(--stage-grid) 1px, transparent 1px), linear-gradient(90deg, var(--stage-grid) 1px, transparent 1px)",
              backgroundSize: `${step}px ${step}px`,
              backgroundPosition: `${left}px ${top}px`,
            }
          : undefined
      }
      onWheel={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        zoomAt(Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
      }}
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        // As in a scene: the hand, space or a middle/right drag pans; a click on the empty stage
        // with another tool clears the selection; over the game the editor has it (the cover
        // below is the hand's).
        if (e.button === 0 && !handOn) {
          if (e.target === e.currentTarget && projectId) {
            usePlay.getState().setSelected(null);
            void sendLink(projectId, "scene", { type: "select", id: null });
          }
          return;
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY };
        setPanning(true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        pan(e.clientX - d.x, e.clientY - d.y);
        drag.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={() => {
        drag.current = null;
        setPanning(false);
      }}
    >
      {/* The device's screen, outlined as a scene outlines it. */}
      <div className="absolute ring-[1.5px] ring-stage-frame" style={{ left, top }}>
        {children(scale)}
        {/* The hand covers the game so a drag pans instead of editing. */}
        {handOn ? <div className="absolute inset-0" /> : null}
      </div>
    </div>
  );
}

/**
 * The editor and Mosim agree on selection, tool, space, snap and grid: changes made in the
 * canvas land in the Play store, and the store's are sent to the canvas (again on reconnect).
 */
function useCanvasSync(projectId: string | null, connected: boolean) {
  const scene = useSession("scene");
  const tool = usePlay((s) => s.tool);
  const snap = usePlay((s) => s.snap);
  const space = usePlay((s) => s.space);
  const grid = usePlay((s) => s.overlays.grid);
  const canvasSelected = scene?.selected;
  const canvasTool = scene?.tool;
  const canvasSpace = scene?.space;
  useEffect(() => {
    if (canvasSpace === "local" || canvasSpace === "world")
      usePlay.getState().setSpace(canvasSpace);
  }, [canvasSpace]);
  useEffect(() => {
    if (canvasSelected !== undefined) usePlay.getState().setSelected(canvasSelected);
  }, [canvasSelected]);
  useEffect(() => {
    if (canvasTool) usePlay.getState().setTool(canvasTool as PlayTool);
  }, [canvasTool]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resent when the game reconnects
  useEffect(() => {
    if (projectId) void sendLink(projectId, "scene", { type: "tool", tool, snap, space });
  }, [projectId, tool, snap, space, connected]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: resent when the game reconnects
  useEffect(() => {
    if (projectId) void sendLink(projectId, "scene", { type: "grid", show: grid });
  }, [projectId, grid, connected]);
}

/**
 * Make editable: shown while nothing on a Scenario's screen comes from a content file (all of it is
 * made by game code), so Scene view can't open any of it on its own. Starts the Play agent on
 * turning it into content files (a screen, actors); the selected code-made object, if any, is what it starts from.
 */
function MakeEditable({ projectId, scenario }: { projectId: string; scenario: string }) {
  const tree = useSession("scene")?.tree;
  const selected = usePlay((s) => s.selected);
  const scenarios = useTopic<ScenariosState>(topics.part(projectId, "scenarios"));
  if (!tree || tree.length === 0 || tree.some((n) => "file" in n.source)) return null;
  const path = scenarios?.scenarios.find((s) => s.id === scenario)?.path;
  const node = tree.find((n) => n.id === selected);
  const site = node && "code" in node.source ? node.source.code : undefined;
  const traced = site && !site.startsWith("untraced") ? site : undefined;
  const make = () =>
    void runJob({
      section: "play",
      job: "create",
      title: `Make ${scenario} editable`,
      task: [
        `Scenario \`${scenario}\`${path ? ` (\`${path}\`)` : ""} shows only objects built by game code, so Scene view can't open them on their own.`,
        node
          ? `Make ${node.name}${traced ? ` (made at \`${traced}\`)` : ""} and what belongs with it editable as content files: a screen for a whole page, an actor for a piece that is placed or reused.`
          : "Make what this Scenario shows editable as content files: a screen for a whole page, an actor for a piece that is placed or reused.",
        `Have the code build them from those files, keep behaviour in code, and name \`${scenario}\` in each file's \`see\`.`,
      ].join(" "),
      ...(path ? { attachments: [path] } : {}),
    });
  return (
    <IconButton
      icon={Sparkles}
      label="Make editable: the agent turns what this Scenario shows into screens or actors you can open and edit here"
      className="text-iris-2 hover:text-iris-2"
      onClick={make}
    />
  );
}

/**
 * The canvas's floating bars (doc 28): tools, gizmo space, snap and grid top left; safe area,
 * layout bounds, lint markers and Frame selection top right. A Scenario's paused game has the
 * same tools as a scene, plus Open in Play, which plays it in the Game view.
 */
function FloatingTools({
  projectId,
  layout,
  scenario,
  see,
}: {
  projectId: string;
  layout: boolean;
  scenario: string | undefined;
  /**
   * For one of the game's own content files: the Scenarios that show it in the running game,
   * the best first (none: the game just plays).
   */
  see: string[] | undefined;
}) {
  const play = usePlay();
  const engine = useProject()?.config.engine;
  const showScenario = useShowScenario();
  return (
    <>
      <FloatBar className="top-3 left-3">
        {TOOLS.map((t) => (
          <IconButton
            key={t.tool}
            icon={t.icon}
            label={t.label}
            shortcut={t.key}
            active={play.tool === t.tool}
            onClick={() => play.setTool(t.tool)}
          />
        ))}
        <FloatDivider />
        {engine !== "other" ? (
          <Button
            size="sm"
            variant="ghost"
            title="Gizmo axes (X)"
            onClick={() => play.setSpace(play.space === "world" ? "local" : "world")}
          >
            {play.space === "world" ? "World" : "Local"}
          </Button>
        ) : null}
        <Select
          size="sm"
          label="Snap"
          value={String(play.snap)}
          onChange={(v) => play.setSnap(Number(v))}
          options={["0", "4", "8", "16", "32"].map((v) => ({
            value: v,
            label: v === "0" ? "No snap" : `Snap ${v}`,
          }))}
        />
        <IconButton
          icon={Grid3x3}
          label="Grid"
          active={play.overlays.grid}
          onClick={() => play.toggleOverlay("grid")}
        />
        <FloatDivider />
        <LandscapeButton />
      </FloatBar>
      {scenario || see || layout ? (
        <FloatBar className="top-3 right-3">
          {scenario ? (
            <>
              <IconButton
                icon={Play}
                label="Play this Scenario"
                className="text-accent hover:text-accent"
                onClick={() => showScenario(scenario)}
              />
              <MakeEditable projectId={projectId} scenario={scenario} />
            </>
          ) : null}
          {see ? (
            <>
              {see.length > 1 ? (
                <Menu
                  trigger={
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={Play}
                      title="Plays the game up to a moment that shows this, with your edits in it"
                    >
                      See it in the game
                    </Button>
                  }
                  items={see.map((id) => ({ label: id, onSelect: () => showScenario(id) }))}
                />
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={Play}
                  title={
                    see[0]
                      ? `Plays the game up to "${see[0]}", with your edits in it`
                      : "Plays the game, with your edits in it (no Scenario shows this yet)"
                  }
                  onClick={() => showScenario(see[0] ?? null)}
                >
                  See it in the game
                </Button>
              )}
              {layout ? <FloatDivider /> : null}
            </>
          ) : null}
          {layout ? (
            <IconButton
              icon={Smartphone}
              label="Safe area"
              active={play.overlays.safe}
              onClick={() => play.toggleOverlay("safe")}
            />
          ) : null}
        </FloatBar>
      ) : null}
    </>
  );
}
