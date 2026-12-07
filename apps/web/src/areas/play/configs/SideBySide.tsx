import type { PatchOp, Take } from "@mosim/runtime";
import { useEffect, useRef } from "react";
import { useProjectId } from "@/data/project";
import type { Device } from "@/generated/Device";
import { Badge, Button, IconButton } from "@/kit";
import { Pause, Play, RefreshCw, StepForward, X } from "@/kit/icons";
import { GameFrame } from "../GameFrame";
import { gameUrl, sendLink, useDevUrl, useSession } from "../link";
import { PanZoom } from "../PanZoom";
import { type Change, comparePatches, formatValue } from "./model";
import { endCompare, useTune } from "./store";

/** One side-by-side run: the take both copies replay and the changes between them. */
export interface Run {
  /** New per run, so each copy's link session is its own page (no stale connection). */
  id: number;
  take: Take;
  changes: Change[];
}

/**
 * Old and new, side by side (doc 18): two fresh copies of the game, one with the values before
 * the unsaved changes and one with them. Each replays the same take (the scenario it
 * started from, the same random seed and the player's inputs), so the only difference on screen
 * is the change.
 */
export function SideBySide({
  run,
  device,
  muted,
  inset,
}: {
  run: Run;
  device: Device;
  muted: boolean;
  /** Space kept clear at the top for the open knob. */
  inset: number;
}) {
  const patches = comparePatches(run.changes);
  return (
    <div className="flex min-h-0 min-w-0 flex-1">
      <Side
        session={`compare-old-${run.id}`}
        label="Old"
        lines={run.changes.map((c) => `${c.knob.name} ${formatValue(c.was, c.knob)}`)}
        patches={patches.old}
        take={run.take}
        device={device}
        inset={inset}
        muted
      />
      <div className="w-px shrink-0 bg-line" />
      <Side
        session={`compare-new-${run.id}`}
        label="New"
        lines={run.changes.map((c) => `${c.knob.name} ${formatValue(c.now, c.knob)}`)}
        patches={patches.new}
        take={run.take}
        device={device}
        inset={inset}
        muted={muted}
        accent
      />
    </div>
  );
}

/**
 * Play's transport while old and new show side by side: pause, step and play again work on both
 * copies at once, and the way back to the game.
 */
export function CompareTransport({ run }: { run: Run }) {
  const projectId = useProjectId();
  const names = [`compare-old-${run.id}`, `compare-new-${run.id}`];
  const now = useSession(names[1] ?? "");
  const set = useTune((s) => s.set);
  if (!projectId) return null;
  const live = !!now?.connected;
  const paused = now?.status?.paused ?? false;
  const send = (msg: Parameters<typeof sendLink>[2]) => {
    for (const n of names) void sendLink(projectId, n, msg);
  };
  return (
    <div className="flex items-center gap-0.5 rounded-[var(--radius-control)] border border-line bg-bg-2 p-0.5">
      <IconButton
        size="sm"
        icon={paused ? Play : Pause}
        label={paused ? "Play both" : "Pause both"}
        disabled={!live}
        className="h-6 w-[30px] text-accent hover:text-accent"
        onClick={() => send({ type: paused ? "play" : "pause" })}
      />
      <IconButton
        size="sm"
        icon={StepForward}
        label="Step both one frame"
        disabled={!live || !paused}
        className="h-6 w-[30px]"
        onClick={() => send({ type: "step" })}
      />
      <IconButton
        size="sm"
        icon={RefreshCw}
        label="Play both again"
        className="h-6 w-[30px]"
        onClick={() => set({ run: { ...run, id: Date.now() } })}
      />
      <span className="mx-0.5 h-4 w-px bg-line" />
      <Button size="sm" variant="ghost" icon={X} onClick={() => endCompare(projectId)}>
        Exit side by side
      </Button>
    </div>
  );
}

function Side({
  session: name,
  label,
  lines,
  patches,
  take,
  device,
  inset,
  muted,
  accent,
}: {
  session: string;
  label: string;
  lines: string[];
  patches: Record<string, PatchOp[]>;
  take: Take;
  device: Device;
  inset: number;
  muted: boolean;
  accent?: boolean;
}) {
  const projectId = useProjectId();
  const devUrl = useDevUrl();
  const session = useSession(name);
  const connected = session?.connected ?? false;
  const started = useRef(false);

  // Once this copy is up: its values, then the take.
  useEffect(() => {
    if (!connected || !projectId || started.current) return;
    started.current = true;
    void (async () => {
      for (const [file, ops] of Object.entries(patches))
        await sendLink(projectId, name, { type: "patch", file, ops });
      await sendLink(projectId, name, { type: "replay", take });
    })();
  }, [connected, projectId, name, patches, take]);

  if (!devUrl || !projectId) return null;
  const bezel = device.kind !== "desktop" ? 14 : 0;
  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <PanZoom width={device.width + bezel} height={device.height + bezel} inset={inset}>
        {(scale) => (
          <GameFrame
            title={`Game, ${label.toLowerCase()}`}
            src={gameUrl(devUrl, projectId, { mode: "game", session: name, device: device.id })}
            width={device.width}
            height={device.height}
            scale={scale}
            bezel={device.kind !== "desktop"}
            session={session}
            muted={muted}
          />
        )}
      </PanZoom>
      <div className="pointer-events-none absolute inset-x-3 top-3 flex items-center justify-center gap-2">
        <Badge tone={accent ? "accent" : "neutral"}>{label}</Badge>
        <span className="truncate font-mono text-xs text-muted">{lines.join(" · ")}</span>
      </div>
      {!connected ? (
        <p className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 text-2xs text-faint">
          Starting…
        </p>
      ) : null}
    </div>
  );
}
