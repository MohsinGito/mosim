import type { LintIssue } from "@mosim/runtime";
import { useState } from "react";
import { useProjectId } from "@/data/project";
import { useDock } from "@/dock/store";
import type { Device } from "@/generated/Device";
import { Badge, Button, EmptyState, IconButton, Spinner } from "@/kit";
import {
  AlertTriangle,
  EyeOff,
  MonitorIcon as Monitor,
  Play,
  RefreshCw,
  RotateCw,
  Smartphone,
  Sparkles,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { GameFrame, useBox } from "../GameFrame";
import { gameUrl, orient, useLink, useSession } from "../link";
import { PanZoom } from "../PanZoom";
import { useRunState } from "../RunState";
import { DeviceBar } from "./DeviceBar";
import { arrange, MAX_SHOWN, useDeviceList, useDevicesView } from "./store";

const GAP = 36;
const LABEL = 34;
const BEZEL = 14;

interface DeviceProblem {
  device: Device;
  issue: LintIssue;
}

/**
 * Play › Devices (doc 05): the game on every device the game lists, side by side, each with its
 * own copy, frame, size and problems. The strip lists
 * problems with Show, and Fix all hands them to one dock job.
 */
export function DevicesView({ devUrl }: { devUrl: string }) {
  const projectId = useProjectId() ?? "";
  const playing = usePlay((s) => s.playing);
  const link = useLink();
  const setDraft = useDock((s) => s.setDraft);
  const toggleDock = useApp((s) => s.toggleDock);
  const { devices } = useDeviceList();
  const v = useDevicesView();
  const [ref, box] = useBox<HTMLDivElement>();
  const [shown, setShown] = useState<{ device: string; node: string } | null>(null);
  const onStage = devices.filter((d) => !v.hidden.includes(d.id)).slice(0, MAX_SHOWN);
  const placed = onStage.map((d) => orient(d, v.turned.includes(d.id)));
  const pad = v.frame ? BEZEL : 0;
  const fit = arrange(
    placed.map((d) => ({ w: d.width + pad, h: d.height + pad })),
    { w: box.w - 48, h: box.h - 32 },
    GAP,
    LABEL,
  );
  const problems: DeviceProblem[] = onStage.flatMap((d) =>
    (link.find((x) => x.id === `grid-${d.id}`)?.lint ?? []).map((issue) => ({ device: d, issue })),
  );
  // The world at scale 1: gaps and labels sized so they read the same at the fitted zoom.
  const k0 = fit.k || 1;
  const sizeOf = (i: number) => ({
    w: (placed[i]?.width ?? 0) + pad,
    h: (placed[i]?.height ?? 0) + pad,
  });
  const worldW = Math.max(
    1,
    ...fit.rows.map(
      (row) => row.reduce((a, i) => a + sizeOf(i).w, 0) + (GAP / k0) * (row.length - 1),
    ),
  );
  const worldH = Math.max(
    1,
    fit.rows.reduce((a, row) => a + Math.max(...row.map((i) => sizeOf(i).h)), 0) +
      ((GAP + LABEL) / k0) * fit.rows.length,
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DeviceBar shown={onStage} />
      <div ref={ref} className="relative flex min-h-0 min-w-0 flex-1">
        {devices.length === 0 ? (
          <EmptyState compact art="compass" title="No devices yet">
            Press Add device on the left to pick a phone, tablet or your own size.
          </EmptyState>
        ) : onStage.length === 0 ? (
          <EmptyState compact art="compass" title="Every device is hidden">
            Click a device on the left to show it.
          </EmptyState>
        ) : (
          <PanZoom
            width={worldW}
            height={worldH}
            fixed={v.zoom === "fit" ? undefined : Number(v.zoom) / 100}
            pad={48}
          >
            {(scale) => (
              // Only the devices take the pointer: the space between them drags the canvas.
              <div
                className="pointer-events-none flex flex-col items-center"
                style={{ gap: (GAP / k0) * scale }}
              >
                {fit.rows.map((row) => (
                  <div
                    key={row.join()}
                    className="flex items-end justify-center"
                    style={{ gap: (GAP / k0) * scale }}
                  >
                    {row.map((i) => {
                      const d = placed[i];
                      return d ? (
                        <div key={d.id} className="pointer-events-auto">
                          <DeviceCell
                            device={d}
                            devUrl={devUrl}
                            projectId={projectId}
                            scale={scale}
                            playing={playing}
                            selected={shown?.device === d.id ? shown.node : null}
                          />
                        </div>
                      ) : null;
                    })}
                  </div>
                ))}
              </div>
            )}
          </PanZoom>
        )}
      </div>
      <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-2 border-t border-line bg-bg px-3 py-2">
        <span className="text-2xs font-semibold tracking-[0.06em] text-faint uppercase">
          Problems across devices
        </span>
        {problems.length === 0 ? (
          <span className="text-xs text-faint">None found.</span>
        ) : (
          problems.slice(0, 8).map((p) => (
            <span
              key={`${p.device.id}-${p.issue.node}-${p.issue.code}`}
              className="flex items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface py-1 pr-1 pl-2 text-xs"
            >
              <AlertTriangle
                className={cn("size-3.5", p.issue.severity === "error" ? "text-bad" : "text-warn")}
              />
              <span className="max-w-72 truncate" title={p.issue.message}>
                {p.issue.message} · <b className="font-semibold">{p.device.name}</b>
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setShown({ device: p.device.id, node: p.issue.node })}
              >
                Show
              </Button>
            </span>
          ))
        )}
        {problems.length > 8 ? (
          <span className="text-xs text-faint">+{problems.length - 8} more</span>
        ) : null}
        {problems.length > 0 ? (
          <Button
            size="sm"
            variant="iris"
            icon={Sparkles}
            className="ml-auto"
            onClick={() => {
              setDraft(
                `Fix these problems the game shows across devices:\n${problems
                  .map(
                    (p) =>
                      `- ${p.device.name} (${p.device.width}×${p.device.height}): ${p.issue.message} [${p.issue.code} on ${p.issue.node}]`,
                  )
                  .join("\n")}`,
              );
              toggleDock(true);
            }}
          >
            Fix all {problems.length}
          </Button>
        ) : null}
      </div>
    </div>
  );
}

/** One device: its own copy of the game in its frame, then its name, size, problems and tools. */
function DeviceCell({
  device,
  devUrl,
  projectId,
  scale,
  selected,
  playing,
}: {
  device: Device;
  devUrl: string;
  projectId: string;
  scale: number;
  selected: string | null;
  playing: boolean;
}) {
  const session = useSession(`grid-${device.id}`);
  const run = useRunState(session, playing);
  const muted = usePlay((s) => s.muted);
  const v = useDevicesView();
  const navigate = useApp((s) => s.navigate);
  const params = useApp((s) => s.route.params);
  const turned = v.turned.includes(device.id);
  const count = session?.lint.length ?? 0;
  const Icon = device.kind === "desktop" ? Monitor : Smartphone;
  const bezel = v.frame && device.kind !== "desktop";
  return (
    <div className="group flex flex-col items-center gap-2">
      <div className={cn("relative rounded-[24px]", selected && "ring-2 ring-accent")}>
        <GameFrame
          title={`Game on ${device.name}`}
          src={
            playing
              ? gameUrl(devUrl, projectId, {
                  mode: "game",
                  session: `grid-${device.id}`,
                  device: device.id,
                  safe: device.safe,
                })
              : "about:blank"
          }
          width={device.width}
          height={device.height}
          scale={scale}
          bezel={bezel}
          safe={device.safe}
          showSafe={v.safe}
          nonce={v.nonce[device.id] ?? 0}
          session={playing ? session : undefined}
          selected={selected}
          showLint={v.lint}
          muted={muted}
        />
        {playing && run.phase !== "running" ? (
          <div className="absolute inset-0 grid place-items-center p-2 text-center text-2xs text-muted">
            {run.phase === "failed" ? (
              "The game's server stopped."
            ) : (
              <span className="flex items-center gap-1.5">
                <Spinner className="text-accent" />
                {run.phase === "server" ? "Starting the server…" : "Loading…"}
              </span>
            )}
          </div>
        ) : null}
      </div>
      <span className="flex h-6 items-center gap-1.5 text-xs">
        <Icon aria-hidden className="size-3.5 text-faint" />
        <b className="font-semibold text-fg">{device.name}</b>
        <span className="text-faint">
          {device.width}×{device.height}
        </span>
        {!playing || run.phase !== "running" ? null : count > 0 ? (
          <Badge tone="bad">
            {count} {count === 1 ? "problem" : "problems"}
          </Badge>
        ) : (
          <Badge tone="ok">ok</Badge>
        )}
        <span className="flex opacity-0 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
          <IconButton
            size="sm"
            icon={RotateCw}
            label={turned ? "Portrait" : "Landscape"}
            active={turned}
            onClick={() => v.toggle("turned", device.id)}
          />
          <IconButton
            size="sm"
            icon={RefreshCw}
            label="Reload"
            onClick={() => v.reload([device.id])}
          />
          <IconButton
            size="sm"
            icon={Play}
            label="Play on this device in Game"
            onClick={() => {
              const { land: _, ...rest } = params;
              navigate("play", ["game"], {
                ...rest,
                device: device.id,
                ...(turned ? { land: "1" } : {}),
              });
            }}
          />
          <IconButton
            size="sm"
            icon={EyeOff}
            label="Hide"
            onClick={() => v.toggle("hidden", device.id)}
          />
        </span>
      </span>
    </div>
  );
}
