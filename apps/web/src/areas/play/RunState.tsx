import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { rpc } from "@/data/core";
import { useProcs, useProjectId } from "@/data/project";
import type { ProcInfo } from "@/generated/ProcInfo";
import { Button, Spinner } from "@/kit";
import { CircleAlert, RotateCw, ScrollText } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { type GameSession, useGame } from "@/stores/game";
import { usePlay } from "@/stores/play";
import { useDevProc } from "./DevServer";
import { type Session, useDevUrl } from "./link";

/*
 * Where a run stands, step by step, so the user always sees what is happening (doc 28): the
 * game's server starting (with its own output), the page loading, the game connecting back, and
 * running. The server starts on its own when a game opens; the Game view waits for Play.
 */

export type RunPhase =
  /** No run command, or nothing asked for yet. */
  | "idle"
  /** The game's server is starting (Mosim launched it, its port doesn't answer yet). */
  | "server"
  /** The server answers; the game page is loading and hasn't connected back yet. */
  | "loading"
  /** The game is connected. */
  | "running"
  /** The server exited or failed to start. */
  | "failed"
  /** Mosim's server is off and nothing is starting it (stopped by hand, or not started yet
   * while something Mosim didn't start holds the port). */
  | "off";

export interface RunState {
  phase: RunPhase;
  proc: ProcInfo | undefined;
  /** Mosim's own server answers on its port. */
  up: boolean;
}

/** A start Mosim asked for and the core hasn't reported yet (so "off" doesn't flash meanwhile). */
const useStarting = create<{ starting: boolean; set: (starting: boolean) => void }>()((set) => ({
  starting: false,
  set: (starting) => set({ starting }),
}));

/**
 * The run's phase for a link session: the server's state first, then the session's. `asked` is
 * whether this view wants the game loaded (Play pressed, or the Scene view showing).
 */
export function useRunState(session: Session | undefined, asked: boolean): RunState {
  const proc = useDevProc();
  const devUrl = useDevUrl();
  // Only a server Mosim started counts: a copy started elsewhere has no link back to Mosim.
  // Without a known process (a URL-only run command) the server counts as up.
  const mine = proc?.status === "running";
  const up = proc ? mine && proc.portOpen : !!devUrl;
  const failed = !!proc && !mine && (proc.status === "failed" || proc.status === "exited");
  const starting = useStarting((s) => s.starting);
  const off = !!proc && !mine && proc.status === "stopped" && !starting;
  const phase: RunPhase =
    !devUrl || !asked
      ? "idle"
      : session?.connected
        ? "running"
        : failed
          ? "failed"
          : off
            ? "off"
            : up
              ? "loading"
              : "server";
  return { phase, proc, up };
}

/**
 * Starts every run command Mosim isn't running yet (the game and its backend), each on a free
 * port; errors show as a toast. `free` stops what Mosim didn't start on a command's port and
 * starts Mosim's own there.
 */
export function useStartServer() {
  const project = useProjectId();
  const procs = useProcs();
  const proc = useDevProc();
  const busy = useStarting((s) => s.starting);
  // Read fresh: two views asking in the same moment start it once.
  const starting = () => useStarting.getState().starting;
  const run = (calls: Promise<unknown>[]) => {
    useStarting.getState().set(true);
    void Promise.all(calls).finally(() => useStarting.getState().set(false));
  };
  const free = (name = proc?.name) => {
    if (!project || !name || starting()) return;
    run([rpc("proc.free", { project, name }).catch((e: Error) => toast.error(e.message))]);
  };
  const start = () => {
    if (!project || !procs || starting()) return;
    const todo = procs.filter((p) => p.status !== "running");
    if (todo.length === 0) return;
    run(
      todo.map((p) =>
        rpc("proc.start", { project, name: p.name }).catch((e: Error) =>
          toast.error(
            procs.length > 1 ? `${p.name}: ${e.message}` : e.message,
            p.portOpen ? { action: { label: "Stop it", onClick: () => free(p.name) } } : undefined,
          ),
        ),
      ),
    );
  };
  /** Stops every process the game runs (its dev server and any game server beside it). */
  const stop = () => {
    if (!project || !procs) return;
    for (const p of procs.filter((p) => p.status === "running"))
      void rpc("proc.stop", { project, name: p.name }).catch((e: Error) => toast.error(e.message));
  };
  return { start, free, stop, busy };
}

/**
 * The one way the game's server starts on its own, for the shared game and the Scene view alike:
 * each time a view that needs it is on screen, if Mosim's server isn't
 * running (never started, stopped, exited or failed), start it; one try each time, so a failing server
 * doesn't loop (the view's progress card offers Try again). A copy Mosim didn't start that holds
 * its port is stopped first, so Mosim's own takes the port.
 */
export function useAutoServer(shown: boolean) {
  const project = useProjectId();
  const proc = useDevProc();
  const { start, free } = useStartServer();
  const tried = useRef<string | null>(null);
  const off = !!proc && proc.status !== "running";
  const taken = !!proc?.portOpen;
  // Coming on screen may try again (one try each time, so a failing server doesn't loop).
  useEffect(() => {
    if (shown) tried.current = null;
  }, [shown]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per game opened or shown while off
  useEffect(() => {
    if (!shown || !project || !off || tried.current === project) return;
    tried.current = project;
    if (taken) free();
    else start();
  }, [project, off, shown]);
}

/** Loads the shared game fresh on a Scenario, so nothing from where it was gets in the way. */
export function playScenarioInGame(
  id: string,
  session: GameSession = "game",
  /** What the user set for it to start with ("Start with"). */
  inputs?: Record<string, unknown>,
) {
  useGame.getState().reload(session, id, inputs);
}

/**
 * Plays the Game view from a Scenario (`null`: from the game's start), starting the game if it is
 * off. The Game view runs it once the game is connected.
 */
export function useShowScenario(): (id: string | null) => void {
  const { start } = useStartServer();
  return (id) => {
    const { route, navigate } = useApp.getState();
    const play = usePlay.getState();
    if (!play.playing) {
      play.setPlaying(true);
      start();
    }
    const { scenario: _, ...rest } = route.area === "play" ? route.params : {};
    if (id) {
      play.setSide("scenarios");
    } else if (useGame.getState().on.game) useGame.getState().reload("game", null);
    const path = route.area === "play" && route.path[0] === "split" ? route.path : ["game"];
    navigate("play", path, id ? { ...rest, scenario: id } : rest);
  };
}

/**
 * What shows inside the game's screen while a run gets ready: a small "Starting…" note, or, when
 * the server stopped, what happened with Try again and the log.
 */
export function RunProgress({
  state,
  what,
  onRetry,
  onLog,
  className,
}: {
  state: RunState;
  /** "game" or "scene": what is getting ready. */
  what: string;
  onRetry: () => void;
  onLog?: () => void;
  className?: string;
}) {
  const { phase, proc } = state;
  const { free } = useStartServer();
  if (phase === "idle" || phase === "running") return null;
  if (phase === "server" || phase === "loading")
    return (
      <span
        role="status"
        className={cn(
          "flex items-center gap-2 rounded-full border border-line-2 bg-surface/95 px-3 py-1.5 text-sm text-muted shadow-float backdrop-blur-md",
          className,
        )}
      >
        <Spinner className="text-accent" />
        Starting the {what}…
      </span>
    );
  // Something Mosim didn't start holds the port Mosim's server would use.
  const taken = phase === "off" && !!proc?.portOpen;
  return (
    <div
      role="status"
      className={cn(
        "grid w-[min(300px,90%)] justify-items-center gap-3 rounded-[var(--radius-sheet)] border border-line-2 bg-surface/95 p-4 text-center shadow-float backdrop-blur-md",
        className,
      )}
    >
      <p className="flex items-center gap-2 text-sm font-semibold text-fg">
        <CircleAlert className="size-4 shrink-0 text-bad" />
        {taken
          ? `Something else is using port ${proc?.port ?? ""}`
          : phase === "off"
            ? "The game's server is off"
            : "The game's server stopped"}
      </p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" variant="primary" icon={RotateCw} onClick={onRetry}>
          {taken ? "Start Mosim's" : phase === "off" ? "Start it" : "Try again"}
        </Button>
        {taken ? (
          <Button size="sm" variant="ghost" onClick={() => free()}>
            Stop the other one
          </Button>
        ) : null}
        {onLog ? (
          <Button size="sm" variant="ghost" icon={ScrollText} onClick={onLog}>
            Show the log
          </Button>
        ) : null}
      </div>
    </div>
  );
}
