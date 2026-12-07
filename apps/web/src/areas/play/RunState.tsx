import { useEffect, useRef, useState } from "react";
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
  /** The server's last meaningful output line. */
  line: string | undefined;
}

/** A start Mosim asked for and the core hasn't reported yet (so "off" doesn't flash meanwhile). */
const useStarting = create<{ starting: boolean; set: (starting: boolean) => void }>()((set) => ({
  starting: false,
  set: (starting) => set({ starting }),
}));

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colour codes
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;

/** The last non-empty line a process printed, without colour codes. */
export function lastLine(lines: readonly string[]): string | undefined {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]?.replace(ANSI, "").trim();
    if (l) return l;
  }
  return undefined;
}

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
  return { phase, proc, up, line: proc ? lastLine(proc.lines) : undefined };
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
  return { start, free, busy };
}

/**
 * The one way the game's server starts on its own, for the shared game and the Scene view alike:
 * when a game opens, and each time a view that needs it comes on screen, if Mosim's server isn't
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
    if (!project || !off || tried.current === project) return;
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

/** Seconds since `from` (a Unix time in s or ms), ticking while `on`. */
function useElapsed(from: number | null | undefined, on: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [on]);
  if (!from) return null;
  const ms = from < 1e12 ? from * 1000 : from;
  return Math.max(0, Math.round((now - ms) / 1000));
}

const STEPS: { phase: RunPhase; label: string }[] = [
  { phase: "server", label: "Start the game's server" },
  { phase: "loading", label: "Load the game" },
  { phase: "running", label: "Connect to Mosim" },
];

/**
 * The live progress card over a view while a run gets ready: the steps, the server's latest
 * output, how long it has taken, and Try again / the log when it failed.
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
  const { phase, proc, line } = state;
  const { free } = useStartServer();
  const elapsed = useElapsed(proc?.started, phase === "server" || phase === "loading");
  if (phase === "idle" || phase === "running") return null;
  const at = STEPS.findIndex((s) => s.phase === phase);
  const failed = phase === "failed" || phase === "off";
  // Something Mosim didn't start holds the port Mosim's server would use.
  const taken = phase === "off" && !!proc?.portOpen;
  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "w-[min(380px,90%)] rounded-[var(--radius-sheet)] border border-line-2 bg-surface/95 p-4 shadow-float backdrop-blur-md",
        className,
      )}
    >
      <p className="flex items-center gap-2 text-base font-semibold text-fg">
        {failed ? <CircleAlert className="size-4 text-bad" /> : <Spinner className="text-accent" />}
        {taken
          ? `Something Mosim didn't start is using port ${proc?.port ?? ""}`
          : phase === "off"
            ? "The game's server is off"
            : failed
              ? `The game's server stopped${proc?.exitCode != null ? ` (code ${proc.exitCode})` : ""}`
              : `Getting the ${what} ready…`}
        {elapsed !== null && !failed ? (
          <span className="ml-auto font-mono text-2xs font-normal text-faint">{elapsed}s</span>
        ) : null}
      </p>
      {failed ? null : (
        <ol className="mt-3 grid gap-1.5">
          {STEPS.map((s, i) => (
            <li
              key={s.phase}
              className={cn(
                "flex items-center gap-2 text-sm",
                i < at ? "text-muted" : i === at ? "text-fg" : "text-faint",
              )}
            >
              <span
                className={cn(
                  "grid size-4 shrink-0 place-items-center rounded-full border text-[9px] font-bold",
                  i < at
                    ? "border-transparent bg-ok text-bg"
                    : i === at
                      ? "border-accent text-accent"
                      : "border-line-2",
                )}
              >
                {i < at ? "✓" : i + 1}
              </span>
              {s.label}
              {i === at ? (
                <span className="ml-auto size-1.5 animate-breathe rounded-full bg-accent" />
              ) : null}
            </li>
          ))}
        </ol>
      )}
      {line ? (
        <p
          className="selectable mt-3 truncate rounded-[var(--radius-control)] bg-bg-2 px-2 py-1 font-mono text-2xs text-muted"
          title={line}
        >
          {line}
        </p>
      ) : null}
      {failed ? (
        <div className="mt-3 flex items-center gap-2">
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
      ) : null}
    </div>
  );
}
