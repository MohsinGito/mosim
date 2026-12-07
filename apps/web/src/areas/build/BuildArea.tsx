import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useBuild, useDevices, useProjectId, useToolchains } from "@/data/project";
import { showTerminal } from "@/dock/ask";
import type { BuildState } from "@/generated/BuildState";
import type { PlatformId } from "@/generated/PlatformId";
import type { Profile } from "@/generated/Profile";
import type { ReadyRow } from "@/generated/ReadyRow";
import type { TargetState } from "@/generated/TargetState";
import {
  AreaHeader,
  Badge,
  Button,
  Card,
  CardHead,
  Dot,
  EmptyState,
  Handle,
  Pane,
  Section,
  Segmented,
  Skeleton,
  Spinner,
  Split,
  Tabs,
} from "@/kit";
import { AlertTriangle, Check, Hammer, Square, Wand2 } from "@/kit/icons";
import { ago, cn, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { draftKey, useBuildPrefs } from "@/stores/build";
import { AskMosimLink } from "./Agents";
import { Builds } from "./Builds";
import { DevicePage } from "./Device";
import { DeviceList, RunButton } from "./Devices";
import {
  autoFixes,
  groupOf,
  JOB_LABEL,
  pickRunDevice,
  platformTabs,
  platformView,
  readyTone,
  runGroups,
  targetLabel,
} from "./model";
import { Overview } from "./Overview";
import { PLATFORM_ICON, PlatformRail, PlatformTiles } from "./Platforms";
import { CiSection, HostDialog, PublishPage } from "./Publish";
import { TargetSettings } from "./Settings";
import { installTool, LicenceDialog, type Licences, Toolchains, useLicences } from "./Toolchains";

export type Tab = "builds" | "device" | "settings" | "setup" | "publish";
/** The page tabs; Overview is the target's own route (no tab in the path). */
const TABS: readonly { value: Tab | "overview"; label: string }[] = [
  { value: "overview", label: "Overview" },
  { value: "builds", label: "Builds" },
  { value: "device", label: "Device" },
  { value: "publish", label: "Publish" },
  { value: "settings", label: "Settings" },
  { value: "setup", label: "Setup" },
];
const PROFILES = [
  { value: "dev", label: "Dev", hint: "Fast and debuggable" },
  { value: "release", label: "Release", hint: "Optimized: what ships" },
  { value: "profile", label: "Profile", hint: "Release plus stats" },
] as const;

/**
 * Build (doc 16), laid out like Unity's Build Settings: the platforms on the left (picking one
 * switches to it; platforms not added yet are one click away) and the selected target on the
 * right: its Ready line, its pages as tabs (Overview first, with the Options most people change),
 * and Build and Run pinned at the bottom.
 * Route: `#/build/<target>/<tab>/<build>`, `#/build/<target>/device/<device>`.
 */
export default function BuildArea() {
  const state = useBuild();
  const projectId = useProjectId();
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const view = state ? platformView(state, path[0]) : undefined;
  const current = view?.current;
  const platform = view?.platform;
  const remembered = platform ? state?.active.targets[platform] : undefined;
  const lastBuild = Math.max(0, ...(state?.targets ?? []).map((t) => t.builds[0]?.started ?? 0));

  // Remember the target in view as the platform's own (and the platform as the active one), so
  // switching away and back returns to it.
  useEffect(() => {
    if (!projectId || !current) return;
    const t = current.target;
    if (state?.active.platform === t.platform && remembered === t.id) return;
    void rpc("build.platform.switch", { project: projectId, platform: t.platform, target: t.id });
  }, [projectId, current, state?.active.platform, remembered]);

  const switchTo = async (p: PlatformId) => {
    if (!projectId || !state || p === platform) return;
    try {
      const active = await rpc("build.platform.switch", { project: projectId, platform: p });
      const id =
        active.targets[p] ?? platformTabs(state).find((t) => t.id === p)?.targets[0]?.target.id;
      // The open page carries over, except a device (devices are per platform).
      const page = path[1] === "device" ? "builds" : path[1];
      navigate("build", id ? (page ? [id, page] : [id]) : []);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <>
      <AreaHeader
        title="Build"
        actions={
          lastBuild ? (
            <span className="text-xs text-faint">Last build {ago(lastBuild)}</span>
          ) : undefined
        }
      />
      {!state ? (
        <Skeleton lines={6} className="p-8" />
      ) : !current ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <EmptyState
            art="spark"
            title="Pick where your game should run"
            action={
              <div className="w-[min(760px,90vw)] pt-2">
                <PlatformTiles
                  platforms={state.platforms}
                  onCreated={(id) => navigate("build", [id])}
                />
              </div>
            }
          >
            Start with one. Mosim fills its settings from your project, and you can add more
            platforms later from the list on the left.
          </EmptyState>
        </div>
      ) : (
        <Split>
          <Pane id="build.platforms" defaultSize="220px" minSize="52px" maxSize="360px">
            <PlatformRail
              state={state}
              platform={platform}
              current={current.target.id}
              onPlatform={(p) => void switchTo(p)}
              onTarget={(id) => navigate("build", path[1] ? [id, path[1]] : [id])}
              onCreated={(id) => navigate("build", [id])}
            />
          </Pane>
          <Handle />
          <Pane id="build.target">
            <TargetView
              key={current.target.id}
              ts={current}
              state={state}
              tab={path[1] as Tab | undefined}
              build={path[2]}
            />
          </Pane>
        </Split>
      )}
    </>
  );
}

function TargetView({
  ts,
  state,
  tab,
  build,
}: {
  ts: TargetState;
  state: BuildState;
  /** The page open; none shows the overview. */
  tab: Tab | undefined;
  build: string | undefined;
}) {
  const projectId = useProjectId();
  const navigate = useApp((s) => s.navigate);
  // The profile is remembered per platform (with the active platform), like the target.
  const [profile, setLocalProfile] = useState<Profile>(
    state.active.profiles[ts.target.platform] ?? "release",
  );
  const setProfile = (p: Profile) => {
    setLocalProfile(p);
    if (projectId)
      void rpc("build.platform.switch", {
        project: projectId,
        platform: ts.target.platform,
        target: ts.target.id,
        profile: p,
      });
  };
  const unsaved = useBuildPrefs((s) => !!s.drafts[draftKey(projectId, ts.target.id)]);
  const [starting, setStarting] = useState(false);
  const [fixing, setFixing] = useState(false);
  const licences = useLicences();
  const toolchains = useToolchains();
  const tools = toolchains?.tools;
  const installing = toolchains?.job?.running ? toolchains.job.label : undefined;
  const devices = useDevices()?.devices ?? [];
  const lastDevice = useBuildPrefs((s) => s.lastDevice[ts.target.platform]);
  const { target } = ts;
  const running = state.running?.target === target.id ? state.running : undefined;
  const busyElsewhere = !!state.running && !running;
  const go = (t?: Tab, b?: string) =>
    navigate("build", t ? (b ? [target.id, t, b] : [target.id, t]) : [target.id]);
  const whyNot = busyElsewhere
    ? `${state.running?.target} is building`
    : running
      ? "This target is building"
      : ts.readyOk
        ? undefined
        : "Fix what the Ready line says first";
  const deviceId =
    tab === "device"
      ? (build ?? pickRunDevice(runGroups(devices, target.platform), lastDevice)?.id)
      : undefined;
  const [hostOpen, setHostOpen] = useState(false);
  const onFix = (row: ReadyRow) =>
    fix(row, go, {
      account: (kind) => go("publish", `account:${kind}`),
      host: () => setHostOpen(true),
      install: (tool) => {
        if (tools?.find((t) => t.id === tool)?.state === "licence") licences.ask();
        else void installTool(tool);
      },
      run: (command) => void runInTerminal(command),
      apply: (name) => void apply(name),
    });
  // A 0-token fix (capabilities from the index): Mosim edits the target file.
  const apply = async (name: string) => {
    if (!projectId) return;
    try {
      const { changes } = await rpc("build.apply", {
        project: projectId,
        target: target.id,
        fix: name,
      });
      toast.success(changes.length ? changes.join(" · ") : "Nothing to change");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  // Fix all: every 0-token edit, then the first missing tool (one install runs at a time; the
  // Ready line offers Fix all again for the next). What needs the user stays as rows.
  const fixable = autoFixes(ts.ready);
  const canFixAll = fixable.apply.length + fixable.install.length > 0;
  const fixAll = async () => {
    if (!projectId) return;
    setFixing(true);
    try {
      const changes: string[] = [];
      for (const name of fixable.apply) {
        const r = await rpc("build.apply", { project: projectId, target: target.id, fix: name });
        changes.push(...r.changes);
      }
      if (changes.length) toast.success(changes.join(" · "));
      const tool = fixable.install[0];
      if (tool && !installing) {
        const needsLicence = tools?.some(
          (t) => fixable.install.includes(t.id) && t.state === "licence",
        );
        if (needsLicence) licences.ask();
        else await installTool(tool);
      }
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setFixing(false);
    }
  };
  // A fix that is a command to type (it asks for things, like a password): a terminal runs it.
  const runInTerminal = async (command: string) => {
    try {
      const pty = await rpc("pty.open", {
        ...(projectId ? { project: projectId } : {}),
        command: ["/bin/sh", "-c", command],
        title: command,
        cols: 100,
        rows: 30,
      });
      showTerminal(pty.id);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const start = async () => {
    if (!projectId) return;
    setStarting(true);
    try {
      const record = await rpc("build.run", { project: projectId, target: target.id, profile });
      go("builds", record.id);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const cancel = () => projectId && void rpc("build.cancel", { project: projectId });

  const page =
    tab === "settings" ? (
      <TargetSettings key={JSON.stringify(ts.target)} target={target} />
    ) : tab === "setup" ? (
      <Setup
        rows={ts.ready}
        onFix={onFix}
        platform={target.platform}
        project={projectId}
        target={target.id}
        licences={licences}
      />
    ) : tab === "publish" ? (
      <PublishPage
        target={target}
        account={build?.startsWith("account:") ? build.slice("account:".length) : undefined}
      />
    ) : tab === "device" ? (
      <div className="flex min-h-0 flex-1">
        <div className="scroll-thin w-56 shrink-0 overflow-y-auto border-r border-line p-2">
          <DeviceList
            platform={target.platform}
            selected={deviceId}
            onSelect={(d) => go("device", d)}
          />
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <DevicePage
            target={target}
            deviceId={deviceId}
            profile={profile}
            canBuild={whyNot === undefined}
            whyNot={whyNot}
          />
        </div>
      </div>
    ) : tab === "builds" ? (
      <Builds ts={ts} running={running} selected={build} onSelect={(id) => go("builds", id)} />
    ) : null;
  const Icon = PLATFORM_ICON[target.platform];
  const ready = (
    <ReadyCard
      rows={ts.ready}
      ok={ts.readyOk}
      onFix={onFix}
      onFixAll={canFixAll ? () => void fixAll() : undefined}
      fixing={fixing}
      installing={installing}
    />
  );
  const needs = ts.ready.filter((r) => r.status !== "ok").length;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 px-5 pt-3.5">
        <span className="grid size-9 shrink-0 place-items-center rounded-[var(--radius-card)] bg-[color-mix(in_srgb,var(--accent)_14%,transparent)] text-accent">
          <Icon className="size-5" />
        </span>
        <div className="grid min-w-0">
          <h2 className="truncate text-md font-semibold">{targetLabel(target)}</h2>
          <span className="truncate font-mono text-2xs text-faint">
            {target.identity.name} · {target.identity.version} ({target.identity.build})
          </span>
        </div>
        <span className="ml-auto flex shrink-0 items-center gap-2">
          <Segmented label="Profile" value={profile} onChange={setProfile} options={PROFILES} />
          <RunButton
            project={projectId}
            target={target.id}
            platform={target.platform}
            profile={profile}
            disabled={whyNot !== undefined}
            disabledWhy={whyNot}
            onRan={(d) => go("device", d)}
          />
          {running ? (
            <Button variant="danger" icon={Square} disabled={running.cancelling} onClick={cancel}>
              {running.cancelling ? "Cancelling…" : `Cancel (${running.step})`}
            </Button>
          ) : (
            <Button
              variant="primary"
              icon={Hammer}
              loading={starting}
              disabled={!ts.readyOk || busyElsewhere}
              title={whyNot}
              onClick={() => void start()}
            >
              Build
            </Button>
          )}
        </span>
      </div>
      <div className="mt-2 shrink-0 border-b border-line px-5">
        <Tabs
          value={tab ?? "overview"}
          onChange={(t) => go(t === "overview" ? undefined : t)}
          tabs={TABS.map((t) =>
            t.value === "settings" && unsaved
              ? { ...t, label: "Settings •" }
              : t.value === "builds" && ts.builds.length > 0
                ? {
                    ...t,
                    badge: (
                      <span className="text-xs text-faint tabular-nums">{ts.builds.length}</span>
                    ),
                  }
                : t,
          )}
          className="-mb-px"
        />
      </div>
      {tab && tab !== "setup" && !ts.readyOk ? (
        <button
          type="button"
          onClick={() => go()}
          className="flex shrink-0 items-center gap-2 border-b border-line bg-[color-mix(in_srgb,var(--bad)_8%,transparent)] px-5 py-1.5 text-left text-xs text-bad hover:underline"
        >
          <Dot tone="bad" />
          Not ready · {plural(needs, "thing")} to look at
        </button>
      ) : null}
      {tab ? (
        page
      ) : (
        <Overview
          ts={ts}
          info={state.platforms.find((p) => p.id === target.platform)}
          running={running}
          go={go}
          ready={ready}
        />
      )}
      <LicenceDialog licences={licences} />
      <HostDialog open={hostOpen} onClose={() => setHostOpen(false)} />
    </div>
  );
}

/**
 * What a Ready row's fix button does (`install`: the tool, shown in Setup › Toolchains; `run`: a
 * command in a terminal; `apply`: a 0-token fix; `open`: a page, or a
 * Mosim route like `#/monetization`).
 */
function fix(
  row: ReadyRow,
  go: (t?: Tab) => void,
  on: {
    install: (tool: string) => void;
    run: (command: string) => void;
    apply: (fix: string) => void;
    account: (kind: string) => void;
    host: () => void;
  },
) {
  const f = row.fix;
  if (!f) return;
  if (f.action === "open" && f.arg.startsWith("#/")) window.location.hash = f.arg;
  else if (f.action === "open") window.open(f.arg, "_blank", "noopener");
  else if (f.action === "run") on.run(f.arg);
  else if (f.action === "apply") on.apply(f.arg);
  else if (f.action === "account") on.account(f.arg);
  else if (f.action === "host") on.host();
  else if (f.action === "settings" && groupOf(f.arg)) go("settings");
  else {
    go("setup");
    if (f.action === "install") on.install(f.arg);
  }
}

/**
 * "Ready to build": every check as a row with its state and fix. "Fix all" does what needs no one
 * (0-token edits, tool installs); the rows left need the user.
 */
function ReadyCard({
  rows,
  ok,
  onFix,
  onFixAll,
  fixing,
  installing,
}: {
  rows: ReadyRow[];
  ok: boolean;
  onFix: (row: ReadyRow) => void;
  onFixAll: (() => void) | undefined;
  fixing: boolean;
  /** The tool being installed, if any. */
  installing: string | undefined;
}) {
  const needs = rows.filter((r) => r.status !== "ok");
  // Not ready: what blocks the build first.
  const shown = [...needs, ...rows.filter((r) => r.status === "ok")];
  return (
    <Card className="min-w-0 overflow-hidden">
      <CardHead
        title="Ready to build"
        badge={
          needs.length > 0 ? (
            <Badge tone={ok ? "warn" : "bad"}>{needs.length} to fix</Badge>
          ) : (
            <Badge tone="ok">ready</Badge>
          )
        }
        actions={
          installing ? (
            <span className="flex items-center gap-1.5 text-xs text-muted">
              <Spinner />
              Installing {installing}…
            </span>
          ) : onFixAll ? (
            <Button size="sm" variant="primary" icon={Wand2} loading={fixing} onClick={onFixAll}>
              Fix all
            </Button>
          ) : undefined
        }
      />
      {shown.map((r) => (
        <ReadyLine key={r.id} row={r} onFix={onFix} />
      ))}
    </Card>
  );
}

function ReadyLine({ row, onFix }: { row: ReadyRow; onFix: (row: ReadyRow) => void }) {
  const tone = readyTone(row.status);
  const Mark = row.status === "ok" ? Check : AlertTriangle;
  return (
    <div className="flex min-h-[38px] items-center gap-2.5 border-b border-line px-3.5 text-sm last:border-b-0">
      <span
        className={cn(
          "grid size-[18px] shrink-0 place-items-center rounded-full",
          tone === "ok" && "bg-[color-mix(in_srgb,var(--ok)_15%,transparent)] text-ok",
          tone === "warn" && "bg-[color-mix(in_srgb,var(--warn)_15%,transparent)] text-warn",
          tone === "bad" && "bg-[color-mix(in_srgb,var(--bad)_15%,transparent)] text-bad",
          tone === "neutral" && "bg-surface-3 text-faint",
        )}
      >
        <Mark className="size-3" />
      </span>
      <span className="shrink-0 text-fg">{row.label}</span>
      <span className="min-w-0 flex-1 truncate text-xs text-faint" title={row.detail}>
        {row.detail}
      </span>
      {row.status === "todo" ? <Badge>todo</Badge> : null}
      {row.fix?.action === "agent" ? (
        // Agent jobs run from Ask Mosim's tags; the row says which one.
        <AskMosimLink label={JOB_LABEL[row.fix.arg] ?? row.fix.label} />
      ) : row.fix ? (
        <Button
          size="sm"
          variant={row.status === "error" ? "primary" : "default"}
          onClick={() => onFix(row)}
        >
          {row.fix.label}
        </Button>
      ) : null}
    </div>
  );
}

/** Setup: every Ready row, with what each fix does, and the platform's toolchains. */
function Setup({
  rows,
  onFix,
  platform,
  project,
  target,
  licences,
}: {
  rows: ReadyRow[];
  onFix: (row: ReadyRow) => void;
  platform: PlatformId;
  project: string | null;
  target: string;
  licences: Licences;
}) {
  return (
    <div className="grid min-h-0 flex-1 content-start gap-6 overflow-auto p-5">
      <Section
        title="What this target needs"
        description="Checked again whenever the target, package.json or your tools change."
        className="max-w-[860px]"
      >
        <Card className="overflow-hidden">
          {rows.map((r) => (
            <ReadyLine key={r.id} row={r} onFix={onFix} />
          ))}
        </Card>
      </Section>
      <Toolchains platform={platform} project={project} target={target} licences={licences} />
      <CiSection />
    </div>
  );
}
