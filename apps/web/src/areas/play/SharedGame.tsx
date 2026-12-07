import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useProject, useProjectId } from "@/data/project";
import { activeSlot, type GameSession, type GameSlot as Slot, useGame } from "@/stores/game";
import { usePlay } from "@/stores/play";
import { activeSceneSlot, useScene } from "@/stores/scene";
import { useCaptureNotes } from "./Capture";
import { ServerLog } from "./DevServer";
import { GameFrame, screenRadius, type Zoom } from "./GameFrame";
import {
  deviceFromParams,
  sendLink,
  sharedGameSrc,
  useDevUrl,
  usePlayParams,
  useSession,
} from "./link";
import { PanZoom } from "./PanZoom";
import { RunProgress, useAutoServer, useRunState, useStartServer } from "./RunState";

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where a slot is, relative to the shared view's parent. Panels resize and move a slot without
 * telling anyone, so it is measured when the slot, its ancestors or their neighbours change size,
 * when the window resizes or anything scrolls; a slow tick catches a shift none of those sees.
 */
export function useSlotBox(
  host: React.RefObject<HTMLElement | null>,
  el: HTMLElement | undefined,
): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    if (!el) return;
    let last = "";
    const place = () => {
      const parent = host.current?.parentElement;
      if (!parent) return;
      const r = el.getBoundingClientRect();
      const p = parent.getBoundingClientRect();
      const next = {
        left: r.left - p.left,
        top: r.top - p.top,
        width: r.width,
        height: r.height,
      };
      const key = `${next.left},${next.top},${next.width},${next.height}`;
      if (key !== last) {
        last = key;
        setBox(next);
      }
    };
    place();
    const watch = new ResizeObserver(place);
    const seen = new Set<Element>();
    const add = (n: Element | null) => {
      if (n && !seen.has(n)) {
        seen.add(n);
        watch.observe(n);
      }
    };
    for (let n: Element | null = el; n; n = n.parentElement) {
      add(n);
      add(n.previousElementSibling);
      add(n.nextElementSibling);
    }
    add(host.current?.parentElement ?? null);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    const tick = window.setInterval(place, 500);
    return () => {
      watch.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.clearInterval(tick);
    };
  }, [host, el]);
  return box;
}

/**
 * A running game the Game views share (doc 05): `game` (Play's Game tab, boards) or `scenario`
 * (Play's Scenarios tab). Each is mounted once, beside the areas, and placed over its active
 * `GameSlot`; switching tabs moves it instead of reloading it. With no slot of its own on screen
 * it stays loaded, hidden, and is paused (Play setting) until one shows, then picks up where it was.
 */
export function SharedGame({ session: name }: { session: GameSession }) {
  const projectId = useProjectId();
  const project = useProject();
  const devUrl = useDevUrl();
  const params = usePlayParams();
  const slots = useGame((s) => s.slots);
  const nonce = useGame((s) => s.nonce[name]);
  const on = useGame((s) => s.on[name]);
  const inputs = useGame((s) => s.inputs[name]);
  const pauseHidden = usePlay((s) => s.pauseHidden);
  const playing = usePlay((s) => s.playing);
  const session = useSession(name);
  useCaptureNotes(name);
  const host = useRef<HTMLDivElement>(null);
  const [started, setStarted] = useState(false);
  const slot = activeSlot(slots, name);
  const device = deviceFromParams(project?.devices ?? [], params);
  // It loads on its Scenario itself (`?scenario=`), so every pick starts from a fresh page.
  const src = sharedGameSrc(devUrl, projectId, device, params, name, on, inputs);
  // Play's Game view loads the game on Play and unloads it on Stop, like an engine's play mode.
  const wants = !!slot && (!slot.waitForPlay || playing);
  if (wants && !started) setStarted(true);
  if (started && !playing && slot?.waitForPlay) setStarted(false);
  const run = useRunState(session, started);
  // Wherever the game shows (Play, a board's live game), its server starts the same way.
  useAutoServer(started);
  const [log, setLog] = useState(false);
  const { start } = useStartServer();

  const box = useSlotBox(host, slot?.el);

  // Paused while no tab shows it, so it is where it was when its tab is back: resume only what
  // was paused here.
  const pausedHere = useRef(false);
  const connected = session?.connected ?? false;
  const paused = session?.status?.paused ?? false;
  useEffect(() => {
    if (!connected || !projectId) return;
    if (!slot && pauseHidden && !paused) {
      pausedHere.current = true;
      void sendLink(projectId, name, { type: "pause" });
    } else if (slot && pausedHere.current) {
      pausedHere.current = false;
      void sendLink(projectId, name, { type: "play" });
    }
  }, [slot, pauseHidden, connected, paused, projectId, name]);
  // Mute is the whole game's, whichever tab changed it. A game left behind the Scene view is quiet
  // while that shows.
  const sceneShown = useScene((s) => !!activeSceneSlot(s.slots));
  const muted = usePlay((s) => s.muted) || (!slot && sceneShown);

  if (!src || !device || (!started && !slot)) return <div ref={host} hidden />;
  // Before Play the device still shows, with a blank screen.
  const blank = !started;
  const shown = slot && box;
  const perf = session?.perf;
  const frame = (scale: number) => (
    <GameFrame
      title="Game view"
      src={blank ? "about:blank" : src}
      width={device.width}
      height={device.height}
      scale={scale}
      bezel={!slot?.bare && device.kind !== "desktop"}
      flat={!!slot?.bare}
      {...(slot?.bare ? { radius: screenRadius(device.kind) } : {})}
      session={blank ? undefined : session}
      selected={slot?.selected ?? null}
      nonce={nonce}
      muted={muted}
    >
      {shown && !blank && run.phase !== "running" ? (
        <div className="absolute inset-0 grid place-items-center p-3">
          <RunProgress state={run} what="game" onRetry={start} onLog={() => setLog(true)} />
        </div>
      ) : null}
    </GameFrame>
  );
  // A bare slot draws its own device around the game (the board's live game): no bezel here.
  const bezel = !slot?.bare && device.kind !== "desktop" ? 14 : 0;
  return (
    <div
      ref={host}
      aria-hidden={!shown}
      className={shown ? "absolute z-10 flex" : "pointer-events-none invisible absolute"}
      style={box ?? { left: 0, top: 0, width: 1, height: 1 }}
    >
      {/* The same element tree either way, so switching tabs never reloads the game. */}
      <PanZoom
        width={device.width + bezel}
        height={device.height + bezel}
        controls={!slot?.bare}
        fitMax={slot?.bare ? 4 : 2}
        locked={!!slot?.bare}
        pad={slot?.bare ? 0 : 32}
        {...(slot?.bare ? { className: "bg-transparent [background-image:none]" } : {})}
      >
        {frame}
      </PanZoom>
      {shown && !blank && slot.stats && perf ? (
        // Only what the runtime reports: fps, frame time, objects in its tree, draws, memory.
        <div className="absolute bottom-3 left-3 z-10 grid grid-cols-[auto_auto] gap-x-3.5 gap-y-0.5 rounded-[var(--radius-card)] border border-line-2 bg-surface/85 px-2.5 py-2 font-mono text-2xs shadow-float backdrop-blur-md">
          <span className="text-faint">FPS</span>
          <span className={perf.fps >= 55 ? "text-ok" : perf.fps >= 30 ? "text-warn" : "text-bad"}>
            {perf.fps}
          </span>
          <span className="text-faint">Frame</span>
          <span className="text-fg">{perf.ms} ms</span>
          <span className="text-faint">Objects</span>
          <span className="text-fg">{session?.tree.length ?? 0}</span>
          {perf.draws !== undefined ? (
            <>
              <span className="text-faint">Draw calls</span>
              <span className="text-fg">{perf.draws}</span>
            </>
          ) : null}
          {perf.mem !== undefined ? (
            <>
              <span className="text-faint">Memory</span>
              <span className="text-fg">{perf.mem} MB</span>
            </>
          ) : null}
        </div>
      ) : null}
      <ServerLog open={log} onOpenChange={setLog} />
    </div>
  );
}

/**
 * Where the shared game shows in a tab: an empty box the game is placed over while `active`.
 * Handlers may change every render; the latest ones are used.
 */
export function GameSlot({
  owner,
  session = "game",
  active,
  zoom = "fit",
  selected = null,
  stats = false,
  waitForPlay = false,
  bare = false,
  className,
}: {
  owner: string;
  /** Which shared game shows here. */
  session?: GameSession;
  active: boolean;
  zoom?: Zoom;
  selected?: string | null;
  stats?: boolean;
  /** Load the game only once Play is pressed (Play's Game view). */
  waitForPlay?: boolean;
  /** A small slot: no zoom buttons, no dot grid. */
  bare?: boolean;
  className?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const setSlot = useGame((s) => s.setSlot);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const slot: Slot = {
      el,
      session,
      active,
      zoom,
      selected,
      stats,
      waitForPlay,
      bare,
    };
    setSlot(owner, slot);
  }, [owner, session, active, zoom, selected, stats, waitForPlay, bare, setSlot]);
  useEffect(() => () => setSlot(owner, null), [owner, setSlot]);
  return <div ref={ref} className={className ?? "relative min-h-0 min-w-0 flex-1 bg-bg"} />;
}
