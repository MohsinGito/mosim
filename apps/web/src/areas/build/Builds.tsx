import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useBuildLog, useProject, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { BuildCheck } from "@/generated/BuildCheck";
import type { BuildRecord } from "@/generated/BuildRecord";
import type { BuildReport } from "@/generated/BuildReport";
import type { RunningBuild } from "@/generated/RunningBuild";
import type { TargetState } from "@/generated/TargetState";
import {
  Badge,
  Button,
  Card,
  Dot,
  EmptyState,
  Handle,
  Meter,
  Pane,
  Row,
  Section,
  Skeleton,
  Spinner,
  Split,
  Stat,
  type Tone,
  VirtualList,
} from "@/kit";
import { Copy, FolderOpen, ScrollText } from "@/kit/icons";
import { ago, cn, plural } from "@/lib/utils";
import { AskMosimLink } from "./Agents";
import { buildTone, buildWord, bytes, delta, duration, share } from "./model";

/** A target's builds, newest first, and the selected one's report (or the live log). */
export function Builds({
  ts,
  running,
  selected,
  onSelect,
}: {
  ts: TargetState;
  running: RunningBuild | undefined;
  selected: string | undefined;
  onSelect: (id: string) => void;
}) {
  const builds = ts.builds;
  const current = builds.find((b) => b.id === selected) ?? builds[0];
  const live = running && (!selected || selected === running.build) ? running : undefined;

  if (builds.length === 0 && !running) {
    return (
      <EmptyState art="spark" title="No builds yet" className="flex-1">
        {ts.readyOk
          ? "Press Build: Mosim runs the game's build, packages it, measures every file and checks the size budget."
          : "Fix what the Ready card says, then press Build."}
      </EmptyState>
    );
  }
  return (
    <Split>
      <Pane id="build.list" defaultSize="260px" minSize="200px" maxSize="420px">
        <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-2">
          {builds.map((b) => (
            <Row
              key={b.id}
              selected={b.id === current?.id && !live}
              onClick={() => onSelect(b.id)}
              className="h-auto py-1.5"
            >
              <Dot tone={buildTone(b.status)} live={b.status === "running"} className="shrink-0" />
              <span className="grid min-w-0 flex-1">
                <span className="flex items-center gap-1.5 truncate text-fg">
                  {b.profile} {b.version}
                  <span className="text-faint">({b.build})</span>
                </span>
                <span className="truncate text-xs text-faint">
                  {buildWord(b)} · {ago(b.started)}
                  {b.download !== undefined ? ` · ${bytes(b.download)}` : ""}
                </span>
              </span>
            </Row>
          ))}
        </div>
      </Pane>
      <Handle />
      <Pane id="build.detail">
        {live ? <LiveLog running={live} /> : current ? <BuildDetail summary={current} /> : null}
      </Pane>
    </Split>
  );
}

/** The running build: its step, time and log as it streams. */
function LiveLog({ running }: { running: RunningBuild }) {
  const log = useBuildLog();
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const lines = log?.lines ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-line px-4 text-sm">
        <Spinner />
        <span className="font-medium text-iris-2">{running.step}</span>
        <span className="text-muted">
          {running.profile} · {duration(now - running.started)}
        </span>
      </div>
      <LogLines lines={lines} follow />
    </div>
  );
}

function LogLines({ lines, follow }: { lines: string[]; follow?: boolean }) {
  if (lines.length === 0) {
    return <div className="p-4 text-sm text-faint">No output yet.</div>;
  }
  return (
    <VirtualList
      items={lines}
      rowHeight={20}
      followEnd={follow ?? false}
      getKey={(_, i) => String(i)}
      className="min-h-0 flex-1 bg-surface py-2 font-mono text-xs"
      render={(line) => (
        <div
          className={cn(
            "truncate px-4 leading-5 whitespace-pre",
            line.startsWith("$ ") && "text-accent-2",
            /^check error|error/i.test(line) && "text-bad",
            /^check warning|^\(!\)|warning/i.test(line) && "text-warn",
          )}
          title={line}
        >
          {line}
        </div>
      )}
    />
  );
}

const LEVEL_TONE: Record<BuildCheck["level"], Tone> = {
  error: "bad",
  warning: "warn",
  info: "info",
};

/** One finished build: sizes, checks, the first error, size by group, biggest files, the log. */
function BuildDetail({ summary }: { summary: BuildRecord }) {
  const projectId = useProjectId();
  const project = useProject();
  const client = useQueryClient();
  const [showLog, setShowLog] = useState(false);
  const params = projectId
    ? { project: projectId, target: summary.target, build: summary.id }
    : null;
  const full = useRpc("build.get", params);
  const log = useRpc("build.log", showLog ? params : null);
  // A build that finishes while shown: fetch it again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refetch on status change only
  useEffect(() => {
    void client.invalidateQueries({ queryKey: ["build.get"] });
  }, [summary.status, client]);

  const record = full.data ?? summary;
  const report = record.report;
  const artifact = record.artifact && project ? `${project.root}/${record.artifact}` : undefined;

  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="grid max-w-[980px] gap-5 p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Dot tone={buildTone(record.status)} />
          <span className="font-semibold">{buildWord(record)}</span>
          <span className="text-sm text-muted">
            {record.profile} {record.version} ({record.build}) · {ago(record.started)}
            {record.finished ? ` · ${duration(record.finished - record.started)}` : ""}
            {record.commit ? ` · ${record.commit}` : ""} · by {record.by}
          </span>
          <span className="ml-auto flex gap-1.5">
            {record.status === "failed" ? <AskMosimLink label="Fix build" /> : null}
            {artifact && window.mosim ? (
              <Button
                size="sm"
                icon={FolderOpen}
                onClick={() => void window.mosim?.reveal(artifact)}
              >
                Reveal
              </Button>
            ) : null}
            {artifact ? (
              <Button
                size="sm"
                icon={Copy}
                onClick={() =>
                  void navigator.clipboard
                    .writeText(artifact)
                    .then(() => toast.success("Path copied"))
                }
              >
                Copy path
              </Button>
            ) : null}
            <Button size="sm" icon={ScrollText} onClick={() => setShowLog((s) => !s)}>
              {showLog ? "Hide log" : "Log"}
            </Button>
          </span>
        </div>

        {record.error ? (
          <Card className="border-[color-mix(in_srgb,var(--bad)_40%,var(--line))] p-3">
            <div className="mb-1 text-xs font-medium text-bad">
              {record.step === "checks" ? "Checks failed" : `Failed at ${record.step ?? "start"}`}
            </div>
            <pre className="font-mono text-xs whitespace-pre-wrap text-fg">{record.error}</pre>
          </Card>
        ) : null}

        {record.device ? (
          <div className="flex items-start gap-2 text-sm">
            <Dot tone={record.device.ok ? "ok" : "bad"} className="mt-1.5" />
            <span className="min-w-0">
              {record.device.ok
                ? `Installed and launched on ${record.device.name}`
                : `Run on ${record.device.name} failed`}
              {record.device.error ? (
                <span className="block font-mono text-xs whitespace-pre-wrap text-bad">
                  {record.device.error}
                </span>
              ) : null}
            </span>
          </div>
        ) : null}

        {showLog ? (
          <Card className="flex h-[360px] flex-col overflow-hidden">
            {log.data ? (
              <LogLines lines={log.data.lines} />
            ) : (
              <Skeleton lines={4} className="p-4" />
            )}
          </Card>
        ) : null}

        {report ? <Report report={report} /> : full.isLoading ? <Skeleton lines={5} /> : null}
      </div>
    </div>
  );
}

function Report({ report }: { report: BuildReport }) {
  const errors = report.checks.filter((c) => c.level === "error").length;
  return (
    <>
      <div className="grid grid-cols-4 gap-3">
        <Stat
          label="Download"
          value={bytes(report.download)}
          hint={delta(report.deltaDownload) || (report.comparedTo ? "no change" : "first build")}
        />
        <Stat
          label="Install"
          value={bytes(report.install)}
          hint={delta(report.deltaInstall) || undefined}
        />
        <Stat label="Files" value={report.files} />
        <Stat
          label="Checks"
          value={errors > 0 ? `${errors} failed` : "pass"}
          tone={errors > 0 ? "bad" : "ok"}
        />
      </div>

      {report.checks.length > 0 ? (
        <Section title="Checks">
          <Card className="grid gap-1.5 p-3">
            {report.checks.map((c) => (
              <div key={`${c.code}:${c.path ?? ""}`} className="flex items-start gap-2 text-sm">
                <Badge tone={LEVEL_TONE[c.level]} className="mt-px w-14 justify-center">
                  {c.level}
                </Badge>
                <span className="min-w-0 flex-1">{c.message}</span>
              </div>
            ))}
          </Card>
        </Section>
      ) : null}

      <Section
        title="Size by group"
        description="What players download, and the change since the last build."
      >
        <Card className="grid gap-2 p-3">
          {report.groups.map((g) => (
            <div
              key={g.group}
              className="grid grid-cols-[90px_1fr_80px_70px_60px] items-center gap-3 text-sm"
            >
              <span className="capitalize">{g.group}</span>
              <Meter value={share(g.download, report.download)} max={100} />
              <span className="text-right font-mono text-xs">{bytes(g.download)}</span>
              <span
                className={cn(
                  "text-right font-mono text-xs",
                  (g.delta ?? 0) > 0 ? "text-warn" : (g.delta ?? 0) < 0 ? "text-ok" : "text-faint",
                )}
              >
                {delta(g.delta)}
              </span>
              <span className="text-right text-xs text-faint">{plural(g.files, "file")}</span>
            </div>
          ))}
        </Card>
      </Section>

      {report.rigs.length > 0 ? (
        <Section
          title="Rigged characters"
          description="Baked rigs travel inside the bundle: download, atlas and moves per character."
        >
          <Card className="grid p-1">
            {report.rigs.map((r) => (
              <div
                key={r.id}
                className="grid grid-cols-[1fr_80px_90px_70px] items-center gap-3 rounded-[var(--radius-small)] px-2 py-1 text-sm hover:bg-surface-2"
              >
                <span className="truncate font-mono text-xs" title={r.path}>
                  {r.id}
                </span>
                <span className="text-right font-mono text-xs">{bytes(r.download)}</span>
                <span className="text-right font-mono text-xs text-faint" title="Packed atlas">
                  atlas {bytes(r.atlas)}
                </span>
                <span className="text-right text-xs text-faint">{plural(r.moves, "move")}</span>
              </div>
            ))}
          </Card>
        </Section>
      ) : null}

      <Section title="Biggest files">
        <Card className="grid p-1">
          {report.top.map((f) => (
            <div
              key={f.path}
              className="grid grid-cols-[1fr_80px_80px] items-center gap-3 rounded-[var(--radius-small)] px-2 py-1 text-sm hover:bg-surface-2"
            >
              <span className="truncate font-mono text-xs" title={f.path}>
                {f.path}
              </span>
              <span className="text-right font-mono text-xs">{bytes(f.download)}</span>
              <span className="text-right font-mono text-xs text-faint" title="On disk">
                {bytes(f.bytes)}
              </span>
            </div>
          ))}
        </Card>
      </Section>

      {report.warnings.length > 0 ? (
        <Section title="Build warnings">
          <Card className="grid gap-1 p-3 font-mono text-xs text-warn">
            {report.warnings.map((w) => (
              <div key={w}>{w}</div>
            ))}
          </Card>
        </Section>
      ) : null}
    </>
  );
}
