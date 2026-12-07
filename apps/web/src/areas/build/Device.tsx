import type { TreeNode } from "@mosim/runtime";
import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import {
  type BuildDevice,
  useDeviceLogs,
  useDevices,
  useProject,
  useProjectId,
} from "@/data/project";
import { useDock } from "@/dock/store";
import type { DeviceAction } from "@/generated/DeviceAction";
import type { DeviceStats } from "@/generated/DeviceStats";
import type { LogLine } from "@/generated/LogLine";
import type { Profile } from "@/generated/Profile";
import type { Target } from "@/generated/Target";
import {
  Button,
  confirmDelete,
  Dot,
  EmptyState,
  Handle,
  Pane,
  SearchInput,
  Segmented,
  Split,
  toneText,
  VirtualList,
} from "@/kit";
import {
  ArrowDown,
  Camera,
  Circle,
  Code2,
  Copy,
  FileCode,
  Layers,
  LogOut,
  Pause,
  Play,
  RotateCw,
  Square,
  Trash2,
  Wand2,
  X,
  Zap,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useBuildPrefs } from "@/stores/build";
import { type Session, sendLink, useLink } from "../play/link";
import { deviceAction } from "./Devices";
import {
  deviceActions,
  deviceTone,
  deviceWord,
  filterLogs,
  fixDraft,
  frameLabel,
  LEVEL_LETTER,
  LEVEL_TONE,
  type LevelFilter,
  logTime,
  type SourceFilter,
  sparkline,
  topFrame,
  treeLines,
} from "./model";

/**
 * Build › Device (doc 16): the handy tools for one device and this target's app on it: buttons,
 * the merged log, stats and the live link's hierarchy. Reading its topic starts following.
 */
export function DevicePage({
  target,
  deviceId,
  profile,
  canBuild,
  whyNot,
}: {
  target: Target;
  deviceId: string | undefined;
  profile: Profile;
  canBuild: boolean;
  whyNot: string | undefined;
}) {
  const state = useDevices();
  const device = state?.devices.find((d) => d.id === deviceId);
  if (!deviceId) {
    return (
      <EmptyState art="compass" title="Pick a device" className="flex-1">
        Choose one under Devices on the left, or press Run: the game opens there with its log.
      </EmptyState>
    );
  }
  if (!device) {
    return (
      <EmptyState art="compass" title="That device isn't here" className="flex-1">
        {state?.ready
          ? "Plug it in (USB debugging on), pair it again over Wi-Fi, or pick another device on the left."
          : "Looking for devices…"}
      </EmptyState>
    );
  }
  return (
    <DeviceView
      key={device.id}
      device={device}
      target={target}
      profile={profile}
      canBuild={canBuild}
      whyNot={whyNot}
      recording={state?.recording.includes(device.id) ?? false}
      mirroring={state?.mirroring.includes(device.id) ?? false}
    />
  );
}

function DeviceView({
  device: d,
  target,
  profile,
  canBuild,
  whyNot,
  recording,
  mirroring,
}: {
  device: BuildDevice;
  target: Target;
  profile: Profile;
  canBuild: boolean;
  whyNot: string | undefined;
  recording: boolean;
  mirroring: boolean;
}) {
  const projectId = useProjectId();
  const logs = useDeviceLogs(d.id, target.id);
  const session = useLink().find((s) => s.id === `device-${target.id}`);
  const setLast = useBuildPrefs((s) => s.setLastDevice);
  const [busy, setBusy] = useState<DeviceAction | "run" | null>(null);
  const browser = d.kind === "browser";
  const online = d.state === "online";
  const actions = deviceActions(d);
  const has = (a: DeviceAction) => actions.has(a);

  const act = async (action: DeviceAction) => {
    if (!projectId) return;
    const ask =
      action === "clear"
        ? { title: `Clear the game's data on ${d.name}?`, action: "Clear data" }
        : action === "uninstall"
          ? { title: `Uninstall the game from ${d.name}?`, action: "Uninstall" }
          : null;
    if (ask && !(await confirmDelete(ask))) return;
    setBusy(action);
    await deviceAction(d.id, action, { project: projectId, target: target.id });
    setBusy(null);
  };
  const run = async () => {
    if (!projectId) return;
    setLast(target.platform, d.id);
    if (browser) return act("launch");
    setBusy("run");
    try {
      await rpc("build.run", { project: projectId, target: target.id, profile, device: d.id });
      toast.success(`Building ${profile} for ${d.name}`);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const btn = (
    action: DeviceAction,
    label: string,
    icon: typeof Play,
    opts: { disabled?: boolean; title?: string; active?: boolean } = {},
  ) => (
    <Button
      key={action}
      size="sm"
      icon={icon}
      variant={opts.active ? "primary" : "default"}
      loading={busy === action}
      disabled={busy !== null || (opts.disabled ?? !online)}
      title={opts.title}
      onClick={() => void act(action)}
    >
      {label}
    </Button>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid shrink-0 gap-2 border-b border-line px-5 py-3">
        <div className="flex items-center gap-2">
          <Dot tone={deviceTone(d)} live={d.state === "booting"} />
          <span className="font-semibold">{d.name}</span>
          <span className="text-sm text-muted">
            {[d.os, deviceWord(d)].filter(Boolean).join(" · ")}
          </span>
          {d.hint ? <span className="truncate text-sm text-warn">{d.hint}</span> : null}
          <span className="ml-auto flex items-center gap-1.5 text-xs text-muted">
            <Dot tone={logs?.link ? "ok" : "neutral"} />
            Live link: {logs?.link ? "on" : "off"}
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {d.kind === "virtual" || d.state === "off"
            ? btn("boot", "Boot", Zap, { disabled: false })
            : null}
          <Button
            size="sm"
            variant="primary"
            icon={Play}
            loading={busy === "run" || busy === "launch"}
            disabled={busy !== null || (!browser && !canBuild) || !(online || d.state === "off")}
            title={!browser && !canBuild ? whyNot : undefined}
            onClick={() => void run()}
          >
            Run
          </Button>
          {has("restart") ? btn("restart", "Restart", RotateCw) : null}
          {has("stop") ? btn("stop", "Stop", Square) : null}
          {has("install")
            ? btn("install", "Install latest build", ArrowDown, {
                title: "Installs the newest build of this target that fits this device",
              })
            : null}
          {has("uninstall") ? btn("uninstall", "Uninstall", X) : null}
          {has("clear") ? btn("clear", "Clear data", Trash2) : null}
          {has("shot") ? btn("shot", "Screenshot", Camera, { title: "Saved to Studio" }) : null}
          {has("record")
            ? recording
              ? btn("stop-record", "Stop recording", Square, { active: true })
              : btn("record", "Record", Circle)
            : null}
          {has("mirror")
            ? btn("mirror", mirroring ? "Close mirror" : "Mirror", Layers, { active: mirroring })
            : null}
          {has("devtools")
            ? btn("devtools", "DevTools", Code2, {
                title:
                  d.platform === "ios"
                    ? "Safari Web Inspector for the game's web layer"
                    : "DevTools for the game's web layer",
              })
            : null}
          {has("disconnect") ? btn("disconnect", "Disconnect", LogOut, { disabled: false }) : null}
        </div>
      </div>
      <Split>
        <Pane id="build.device.logs">
          <Logs lines={logs?.lines} note={logs?.note} target={target.id} device={d} />
        </Pane>
        <Handle />
        <Pane id="build.device.inspect" defaultSize="260px" minSize="180px" maxSize="480px">
          <Inspect session={session} project={projectId} />
        </Pane>
      </Split>
      <Stats stats={logs?.stats} running={logs?.running ?? false} />
    </div>
  );
}

function Logs({
  lines,
  note,
  target,
  device,
}: {
  lines: LogLine[] | undefined;
  note: string | undefined;
  target: string;
  device: BuildDevice;
}) {
  const [source, setSource] = useState<SourceFilter>("all");
  const [level, setLevel] = useState<LevelFilter>("all");
  const [search, setSearch] = useState("");
  const [frozen, setFrozen] = useState<LogLine[] | null>(null);
  const all = frozen ?? lines ?? [];
  const shown = filterLogs(all, { source, level, search });

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        <span className="text-xs font-medium text-muted">Logs</span>
        <Segmented
          label="Source"
          size="sm"
          value={source}
          onChange={setSource}
          options={[
            { value: "all", label: "All" },
            { value: "game", label: "Game" },
            { value: "system", label: "System" },
          ]}
        />
        <Segmented
          label="Level"
          size="sm"
          value={level}
          onChange={setLevel}
          options={[
            { value: "all", label: "All" },
            { value: "warn", label: "Warn+" },
            { value: "error", label: "Errors" },
          ]}
        />
        <SearchInput value={search} onChange={setSearch} placeholder="Search" className="w-48" />
        <Button
          size="sm"
          variant={frozen ? "primary" : "ghost"}
          icon={frozen ? Play : Pause}
          className="ml-auto"
          onClick={() => setFrozen(frozen ? null : (lines ?? []))}
        >
          {frozen ? "Resume" : "Pause"}
        </Button>
      </div>
      {shown.length === 0 ? (
        <p className="px-3 py-2 text-xs text-faint">
          {all.length > 0
            ? "No lines match these filters."
            : (note ?? "Nothing logged yet. Press Run to start the game on this device.")}
        </p>
      ) : (
        <VirtualList
          items={shown}
          rowHeight={22}
          followEnd={!frozen}
          getKey={(l) => String(l.seq)}
          className="bg-surface py-1"
          render={(l) => <LogRow line={l} target={target} device={device} />}
        />
      )}
    </div>
  );
}

function LogRow({
  line: l,
  target,
  device,
}: {
  line: LogLine;
  target: string;
  device: BuildDevice;
}) {
  const project = useProject();
  const setDraft = useDock((s) => s.setDraft);
  const toggleDock = useApp((s) => s.toggleDock);
  const frame = topFrame(l.frames);
  const error = l.level === "error";
  const copy = (text: string, what: string) =>
    void navigator.clipboard.writeText(text).then(() => toast.success(`${what} copied`));
  const openFile = () => {
    if (!frame) return;
    if (window.mosim && project) void window.mosim.reveal(`${project.root}/${frame.file}`);
    else copy(frameLabel(frame), frameLabel(frame));
  };
  const full = [l.text, ...(l.frames ?? []).map((f) => `  at ${f.func ?? ""} ${frameLabel(f)}`)];
  return (
    <div
      className="group flex min-h-[22px] items-center gap-2 px-3 font-mono text-2xs hover:bg-surface-2"
      title={full.join("\n")}
    >
      <span className="shrink-0 text-faint tabular-nums">{logTime(l.time)}</span>
      <span className={cn("w-2 shrink-0 font-semibold", toneText[LEVEL_TONE[l.level]])}>
        {LEVEL_LETTER[l.level]}
      </span>
      <span className="w-16 shrink-0 truncate text-muted">{l.tag ?? l.source}</span>
      <span
        className={cn(
          "selectable min-w-0 flex-1 truncate",
          error ? "text-bad" : l.level === "warn" ? "text-warn" : "text-fg",
        )}
      >
        {l.text}
      </span>
      {frame ? (
        <span
          className={cn("max-w-[40%] shrink-0 truncate", frame.local ? "text-muted" : "text-faint")}
          title={frame.mapped ? "Source-mapped" : "As printed"}
        >
          {frameLabel(frame)}
          {frame.mapped ? <span className="text-faint"> (mapped)</span> : null}
        </span>
      ) : null}
      {error ? (
        <span className="flex shrink-0 gap-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
          <Button
            size="sm"
            variant="ghost"
            icon={Wand2}
            className="text-iris"
            onClick={() => {
              setDraft(fixDraft(l, target, device.name));
              toggleDock(true);
            }}
          >
            Fix with agent
          </Button>
          <Button
            size="sm"
            variant="ghost"
            icon={Copy}
            onClick={() => copy(full.join("\n"), "Error")}
          >
            Copy
          </Button>
          {frame?.local ? (
            <Button size="sm" variant="ghost" icon={FileCode} onClick={openFile}>
              Open file
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  );
}

/** The live link's hierarchy: click a node to select it in the game (and in Scene view). */
function Inspect({ session, project }: { session: Session | undefined; project: string | null }) {
  const lines = treeLines<TreeNode>(session?.tree ?? []);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-2 border-b border-line px-3 text-xs">
        <span className="font-medium text-muted">Inspect</span>
        <span className="ml-auto flex items-center gap-1.5 text-faint">
          <Dot tone={session?.connected ? "ok" : "neutral"} />
          Live link: {session?.connected ? "on" : "off"}
        </span>
      </div>
      {lines.length === 0 ? (
        <p className="px-3 py-2 text-xs text-faint">
          {session?.connected
            ? "The game hasn't reported its hierarchy yet."
            : "Run the dev profile: the game connects back over the live link and its nodes show here."}
        </p>
      ) : (
        <VirtualList
          items={lines}
          rowHeight={24}
          getKey={(l) => l.node.id}
          render={({ node, depth }) => (
            <button
              type="button"
              onClick={() =>
                project &&
                session &&
                void sendLink(project, session.id, { type: "select", id: node.id })
              }
              className={cn(
                "flex h-6 w-full items-center gap-1.5 pr-2 text-left text-xs hover:bg-surface-2",
                session?.selected === node.id
                  ? "bg-selected hover:bg-selected-2 text-fg"
                  : "text-muted",
                !node.visible && "opacity-50",
              )}
              style={{ paddingLeft: 12 + depth * 12 }}
            >
              <span className="truncate">{node.name || node.id}</span>
              <span className="ml-auto shrink-0 font-mono text-2xs text-faint">{node.type}</span>
            </button>
          )}
        />
      )}
    </div>
  );
}

/** One line of numbers under the log: the runtime's over the live link, the OS's where given. */
function Stats({ stats, running }: { stats: DeviceStats | undefined; running: boolean }) {
  const s = stats;
  const num = (v: number | undefined, unit: string, digits = 0) =>
    v === undefined ? "–" : `${v.toFixed(digits)}${unit}`;
  const points = sparkline(s?.fpsHistory ?? [], 48, 14);
  return (
    <div className="flex h-9 shrink-0 items-center gap-5 overflow-x-auto border-t border-line px-4 text-xs text-muted">
      <span className="flex items-center gap-1.5">
        <Dot tone={running ? "ok" : "neutral"} />
        {running ? "running" : "not running"}
      </span>
      <span className="flex items-center gap-1.5">
        fps <span className="font-mono text-fg">{num(s?.fps, "")}</span>
        {points ? (
          <svg width={48} height={14} className="text-info" aria-hidden>
            <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.25} />
          </svg>
        ) : null}
      </span>
      <Stat label="frame" value={num(s?.frameMs, " ms", 1)} />
      <Stat label="draws" value={num(s?.draws, "")} />
      <Stat label="memory" value={num(s?.memoryMb, " MB")} />
      <Stat label="heap" value={num(s?.heapMb, " MB")} />
      <Stat label="battery" value={num(s?.battery, "%")} />
      <Stat label="temp" value={num(s?.batteryTempC, " °C", 1)} />
      <Stat label="thermal" value={s?.thermal ?? "–"} />
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <span className="shrink-0">
      {label} <span className="font-mono text-fg">{value}</span>
    </span>
  );
}
