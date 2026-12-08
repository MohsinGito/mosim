import { type ReactNode, useEffect, useState } from "react";
import { useProject, useProjectId } from "@/data/project";
import { Button, FloatBar, FloatDivider, IconButton, Select } from "@/kit";
import {
  ExternalLink,
  Gauge,
  Pause,
  Play,
  RefreshCw,
  RotateCw,
  Smartphone,
  Square,
  StepForward,
  Volume2,
  VolumeX,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { type GameSession, useGame } from "@/stores/game";
import { usePlay } from "@/stores/play";
import { CaptureButtons, useRecordingFollowsTab } from "./Capture";
import { useDevProc } from "./DevServer";
import { CAN_MUTE, type Zoom } from "./GameFrame";
import {
  deviceFromParams,
  sendLink,
  sharedGameSrc,
  useDevUrl,
  usePlayParams,
  useSession,
} from "./link";
import { useStartServer } from "./RunState";
import { GameSlot } from "./SharedGame";

/*
 * The standard Game view (doc 05, doc 18): the one running game (`SharedGame`, placed over a
 * `GameSlot`) with the same transport, tools and device everywhere it shows. A tab builds its
 * Game view from these and adds only what is its own.
 */

const SPEEDS = ["0.25", "0.5", "1", "2", "4"];

/** Play's device, zoom and safe area (shared by every Game and Scene view). */
export function useGameDevice() {
  const project = useProject();
  const params = usePlayParams();
  return {
    device: deviceFromParams(project?.devices ?? [], params),
    zoom: (params.zoom as Zoom | undefined) ?? "fit",
    safeOn: params.safe !== "0",
  };
}

/** Sets Play's params from any tab (the device is the same wherever the game shows). */
export function useSetPlayParams() {
  const area = useApp((s) => s.route.area);
  const setParams = useApp((s) => s.setParams);
  const setAreaParams = useApp((s) => s.setAreaParams);
  return (p: Record<string, string | undefined>) =>
    area === "play" ? setParams(p) : setAreaParams("play", p);
}

/**
 * Play's transport, like an engine's play mode: Play starts the game (its server first when it is
 * off, then `onStart`, e.g. the Scene tab opens the Game tab) and turns into Stop; Pause, Step a
 * frame and Restart work on the running game; then the speed.
 */
export function GameTransport({
  onStart,
  session = "game",
}: {
  onStart?: (() => void) | undefined;
  /** The shared game it works on: the tab's. */
  session?: GameSession;
}) {
  const projectId = useProjectId();
  const devUrl = useDevUrl();
  const play = usePlay();
  const game = useSession(session);
  if (!devUrl || !projectId) return null;
  const send = (msg: Parameters<typeof sendLink>[2]) => void sendLink(projectId, session, msg);
  const live = play.playing && !!game?.connected;
  const paused = game?.status?.paused ?? false;
  return (
    <div className="flex items-center gap-0.5 rounded-[var(--radius-control)] border border-line bg-bg-2 p-0.5">
      <PlayButton onStart={onStart} session={session} />
      <IconButton
        size="sm"
        icon={Pause}
        label={paused ? "Resume" : "Pause"}
        active={live && paused}
        disabled={!live}
        className="h-6 w-[30px]"
        onClick={() => send({ type: paused ? "play" : "pause" })}
      />
      <IconButton
        size="sm"
        icon={StepForward}
        label="Step one frame"
        disabled={!live}
        className="h-6 w-[30px]"
        onClick={() => send({ type: "step" })}
      />
      <span className="mx-0.5 h-4 w-px bg-line" />
      <IconButton
        size="sm"
        icon={RefreshCw}
        label="Restart the game"
        disabled={!play.playing}
        className="h-6 w-[30px]"
        onClick={() => useGame.getState().reload(session)}
      />
      <Select
        size="sm"
        label="Speed"
        value={String(play.timescale)}
        onChange={(v) => {
          play.setTimescale(Number(v));
          void sendLink(projectId, undefined, { type: "timescale", scale: Number(v) });
        }}
        options={SPEEDS.map((v) => ({ value: v, label: `${v}×` }))}
      />
      <span className="mx-0.5 h-4 w-px bg-line" />
      <OpenInBrowser url={devUrl} />
    </div>
  );
}

/**
 * Opens the game on its own in the system browser. When the game's server is off it starts it
 * and opens the page once the server answers.
 */
function OpenInBrowser({ url }: { url: string }) {
  const proc = useDevProc();
  const { start } = useStartServer();
  const [waiting, setWaiting] = useState(false);
  // Without a known process (a URL-only run command) the page counts as up.
  const up = proc ? proc.status === "running" && proc.portOpen : true;
  const failed = proc?.status === "failed" || proc?.status === "exited";
  useEffect(() => {
    if (!waiting) return;
    if (up) {
      window.open(url, "_blank", "noopener");
      setWaiting(false);
    } else if (failed) setWaiting(false);
  }, [waiting, up, failed, url]);
  return (
    <IconButton
      size="sm"
      icon={ExternalLink}
      label={waiting ? "Starting the game…" : "Open in browser"}
      disabled={waiting}
      className="h-6 w-[30px]"
      onClick={() => {
        if (up) {
          window.open(url, "_blank", "noopener");
          return;
        }
        setWaiting(true);
        start();
      }}
    />
  );
}

/**
 * The game's Play/Stop button. Play starts the game's server when it is off; the Game view then
 * shows each step until the game runs. `onPlay` replaces what Play does (a knob plays old and
 * new side by side when values changed) and keeps a Play/Pause toggle.
 */
export function PlayButton({
  onStart,
  onPlay,
  label: playLabel = "Play",
  big = false,
  session = "game",
}: {
  /** The shared game it works on. */
  session?: GameSession;
  onStart?: (() => void) | undefined;
  onPlay?: (() => void) | undefined;
  label?: string;
  /** A labelled primary button (an empty view's call to action). */
  big?: boolean;
}) {
  const projectId = useProjectId();
  const devUrl = useDevUrl();
  const game = useSession(session);
  const play = usePlay();
  const { start, stop, busy } = useStartServer();
  if (!devUrl || !projectId) return null;
  const send = (msg: Parameters<typeof sendLink>[2]) => void sendLink(projectId, session, msg);
  if (onPlay) {
    const running = !!game?.connected && !(game.status?.paused ?? false);
    return (
      <Button
        size="sm"
        variant={running ? "primary" : "default"}
        icon={running ? Pause : Play}
        aria-label={running ? "Pause" : playLabel}
        title={running ? "Pause" : playLabel}
        className={cn("w-11 px-0", !running && "text-accent")}
        onClick={() => {
          if (running) send({ type: "pause" });
          else {
            start();
            onPlay();
          }
        }}
      />
    );
  }
  const on = play.playing;
  const label = on ? "Stop" : playLabel;
  const toggle = () => {
    if (on) {
      play.setPlaying(false);
      stop();
      return;
    }
    play.setPlaying(true);
    start();
    onStart?.();
    if (game?.connected) send({ type: "play" });
  };
  if (big) {
    return (
      <Button variant="primary" icon={on ? Square : Play} disabled={busy} onClick={toggle}>
        {label}
      </Button>
    );
  }
  return (
    <IconButton
      size="sm"
      icon={on ? Square : Play}
      label={label}
      disabled={busy}
      className={cn(
        "h-6 w-[30px]",
        on
          ? "bg-accent text-accent-fg hover:bg-accent hover:text-accent-fg"
          : "text-accent hover:text-accent",
      )}
      onClick={toggle}
    />
  );
}

/** The device (screen size) the game runs at: Play's, from any tab. */
export function DeviceSelect({
  custom = true,
  display,
  className,
}: {
  custom?: boolean;
  /** What the closed control shows instead of the device's name. */
  display?: ReactNode;
  className?: string;
}) {
  const project = useProject();
  const params = usePlayParams();
  const setParams = useSetPlayParams();
  const list = project?.devices ?? [];
  return (
    <Select
      size="sm"
      label="Device"
      display={display}
      {...(className ? { className } : {})}
      value={
        params.device === "custom" && custom
          ? "custom"
          : (list.find((d) => d.id === params.device)?.id ?? list[0]?.id ?? "custom")
      }
      onChange={(d) => setParams({ device: d })}
      options={[
        ...list.map((d) => ({
          value: d.id,
          label: d.name,
          hint: `${d.width}×${d.height} @${d.dpr}x`,
        })),
        ...(custom ? [{ value: "custom", label: "Custom…" }] : []),
      ]}
    />
  );
}

/** Play's device in the toolbar: the device (or a custom size) and its size. Landscape sits on the canvas. */
export function DevicePicker() {
  const params = usePlayParams();
  const setParams = useSetPlayParams();
  const { device } = useGameDevice();
  if (!device) return null;
  return (
    <>
      <Smartphone aria-hidden className="size-3.5 text-faint" />
      <DeviceSelect
        display={
          params.device === "custom" ? undefined : (
            <span className="flex items-center gap-2">{device.name}</span>
          )
        }
      />
      {params.device === "custom" ? (
        <span className="flex items-center gap-1 text-2xs text-muted">
          {(["w", "h", "dpr"] as const).map((k) => (
            <input
              key={k}
              aria-label={k}
              defaultValue={params[k] ?? (k === "w" ? "390" : k === "h" ? "844" : "2")}
              onBlur={(e) => setParams({ [k]: e.target.value })}
              className="h-6 w-12 rounded-[var(--radius-control)] border border-line bg-bg-2 px-1 font-mono"
            />
          ))}
        </span>
      ) : null}
    </>
  );
}

/** Turns Play's device between portrait and landscape (a canvas tool, top left). */
export function LandscapeButton() {
  const params = usePlayParams();
  const setParams = useSetPlayParams();
  const land = params.land === "1";
  return (
    <IconButton
      icon={RotateCw}
      label={land ? "Portrait" : "Landscape"}
      active={land}
      onClick={() => setParams({ land: land ? undefined : "1" })}
    />
  );
}

/**
 * The Game view (doc 28): the shared game over a slot, with landscape, safe area, Stats and the
 * tab's own `tools` floating top left, safe area, mute and pop-out top right; the canvas pans and zooms (PanZoom).
 * Before Play the device shows blank; while starting, the game's slot shows each step.
 */
export function GameView({
  owner,
  session = "game",
  active,
  tools,
  selected = null,
  tab = "game",
  className,
}: {
  owner: string;
  /** The tab it shows in (`game`): a clip records only while it shows. */
  tab?: string;
  /** Which shared game shows here. */
  session?: GameSession;
  active: boolean;
  tools?: ReactNode;
  /** A node to outline. */
  selected?: string | null;
  className?: string;
}) {
  const projectId = useProjectId();
  const devUrl = useDevUrl();
  const params = usePlayParams();
  const setParams = useSetPlayParams();
  const play = usePlay();
  const { device, zoom, safeOn } = useGameDevice();
  const src = sharedGameSrc(devUrl, projectId, device, params);
  const ready = !!devUrl && !!projectId && !!device;
  const game = useSession(session);
  const shown = ready && play.playing && active;
  useRecordingFollowsTab(shown ? { session, tab } : null);
  return (
    <div className={cn("relative flex min-w-0 flex-1 flex-col", className)}>
      {/* The game itself is shared (SharedGame): it is placed over this slot. */}
      <div className="flex min-h-0 min-w-0 flex-1">
        {ready ? (
          <GameSlot
            owner={owner}
            session={session}
            active={active}
            zoom={zoom}
            selected={selected}
            stats={play.stats}
            waitForPlay
            className="relative min-h-0 min-w-0 flex-1 bg-chrome"
          />
        ) : null}
      </div>
      {ready && active ? (
        // Landscape works before Play too: the game starts the way it will show.
        <FloatBar className="top-3 left-3 z-20">
          <LandscapeButton />
          {play.playing ? (
            <>
              <FloatDivider />
              <IconButton
                icon={Smartphone}
                label="Safe area"
                active={safeOn}
                onClick={() => setParams({ safe: safeOn ? "0" : undefined })}
              />
              <IconButton
                icon={Gauge}
                label="Stats"
                active={play.stats}
                onClick={() => play.setStats(!play.stats)}
              />
              {tools}
            </>
          ) : null}
        </FloatBar>
      ) : null}
      {ready && play.playing && active ? (
        <FloatBar className="top-3 right-3 z-20">
          {game?.connected ? (
            <>
              <CaptureButtons session={session} tab={tab} />
              <FloatDivider />
            </>
          ) : null}
          {CAN_MUTE ? (
            <>
              <IconButton
                icon={play.muted ? VolumeX : Volume2}
                label={play.muted ? "Unmute" : "Mute"}
                onClick={() => play.setMuted(!play.muted)}
              />
              <FloatDivider />
            </>
          ) : null}
          {src && device ? (
            <IconButton
              icon={ExternalLink}
              label="Pop out at true size"
              onClick={() =>
                window.open(
                  src.replace("session%3Dgame", "session%3Dpopout"),
                  "mosim-game",
                  `width=${device.width},height=${device.height}`,
                )
              }
            />
          ) : null}
        </FloatBar>
      ) : null}
    </div>
  );
}
