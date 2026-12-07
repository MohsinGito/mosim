import { Fragment, type ReactNode, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { AssetGroup } from "@/generated/AssetGroup";
import type { BuildReport } from "@/generated/BuildReport";
import type { PlatformInfo } from "@/generated/PlatformInfo";
import type { RunningBuild } from "@/generated/RunningBuild";
import type { Target } from "@/generated/Target";
import type { TargetState } from "@/generated/TargetState";
import {
  Badge,
  Button,
  Card,
  CardHead,
  Input,
  Kpi,
  KpiStrip,
  Meter,
  Select,
  Spinner,
  Switch,
  Table,
  Td,
  Tr,
} from "@/kit";
import { Check, ChevronRight, Sparkles } from "@/kit/icons";
import { ago, cn, plural } from "@/lib/utils";
import { draftKey, useBuildPrefs } from "@/stores/build";
import { AskMosimLink } from "./Agents";
import type { Tab } from "./BuildArea";
import {
  buildTone,
  buildWord,
  bytes,
  delta,
  duration,
  type QuickField,
  quickFields,
  quickValue,
  setAt,
  share,
} from "./model";

const RECENT = 5;
/** The Select value for a store with the empty id (Radix needs a non-empty value). */
const NONE = "none";
/** Fields a build can't do without: emptying one puts the old value back. */
const REQUIRED = new Set(["identity.name", "identity.version"]);

const GROUP_LABEL: Record<AssetGroup, string> = {
  code: "Code",
  textures: "Images and atlases",
  audio: "Audio",
  video: "Video",
  models: "Models",
  fonts: "Fonts",
  data: "Data",
  other: "Other",
};

/**
 * Build's first page: the latest build's numbers (only measured ones), what the target still
 * needs, the size by group, the Options most people change and recent builds.
 */
export function Overview({
  ts,
  info,
  running,
  go,
  ready,
}: {
  ts: TargetState;
  info: PlatformInfo | undefined;
  running: RunningBuild | undefined;
  go: (tab?: Tab, build?: string) => void;
  /** The Ready card (its fixes live with the target). */
  ready: ReactNode;
}) {
  const projectId = useProjectId();
  const last = ts.builds.find((b) => b.status !== "running");
  const full = useRpc(
    "build.get",
    projectId && last ? { project: projectId, target: ts.target.id, build: last.id } : null,
  );
  const report = full.data?.id === last?.id ? full.data?.report : undefined;
  return (
    <div className="@container min-h-0 flex-1 overflow-auto">
      <div className="grid max-w-[1200px] gap-4 px-5 py-4">
        <Numbers ts={ts} running={running} report={report} go={go} />
        <div
          className={cn(
            "grid items-start gap-4",
            report && report.groups.length > 0 && "@4xl:grid-cols-[minmax(0,1fr)_340px]",
          )}
        >
          <div className="grid min-w-0 gap-4">
            {ready}
            <Card className="overflow-hidden">
              <CardHead
                title="Options"
                actions={
                  <Button size="sm" variant="ghost" onClick={() => go("settings")}>
                    All settings
                    <ChevronRight className="size-3.5" />
                  </Button>
                }
              />
              <div className="p-3.5">
                <QuickOptions target={ts.target} info={info} />
              </div>
            </Card>
          </div>
          {report && report.groups.length > 0 ? <SizeCard report={report} /> : null}
        </div>
        <RecentBuilds ts={ts} go={go} />
      </div>
    </div>
  );
}

/** The latest build, its download against the budget, and its checks. */
function Numbers({
  ts,
  running,
  report,
  go,
}: {
  ts: TargetState;
  running: RunningBuild | undefined;
  report: BuildReport | undefined;
  go: (tab?: Tab, build?: string) => void;
}) {
  const last = ts.builds.find((b) => b.status !== "running");
  const budget = ts.target.budget.downloadMB;
  const download = report?.download ?? last?.download;
  const errors = report?.checks.filter((c) => c.level === "error").length;
  const warnings = report?.checks.filter((c) => c.level === "warning").length ?? 0;
  if (!last && !running) {
    return (
      <Card className="px-3.5 py-3 text-sm text-muted">
        {ts.readyOk
          ? "No builds yet. Press Build to make one, or Run to build and open it on a device."
          : "No builds yet. Fix what Ready to build says, then press Build."}
      </Card>
    );
  }
  return (
    <KpiStrip>
      {running ? (
        <Kpi
          label="Building now"
          value={running.profile}
          badge={<Spinner className="text-iris" />}
          hint={
            <button
              type="button"
              onClick={() => go("builds", running.build)}
              className="hover:text-fg"
            >
              {running.step} · started {ago(running.started)} · Log
            </button>
          }
        />
      ) : null}
      {last ? (
        <Kpi
          label="Latest build"
          value={last.version}
          badge={<Badge tone={buildTone(last.status)}>{buildWord(last)}</Badge>}
          hint={
            <button type="button" onClick={() => go("builds", last.id)} className="hover:text-fg">
              #{last.build} · {last.profile}
              {last.finished !== undefined ? ` · ${duration(last.finished - last.started)}` : ""} ·{" "}
              {ago(last.started)}
              {last.device ? (
                <span className={last.device.ok ? undefined : "text-bad"}>
                  {" "}
                  · {last.device.ok ? "ran" : "failed to run"} on {last.device.name}
                </span>
              ) : null}
            </button>
          }
        />
      ) : null}
      {last ? (
        <Kpi
          label="Download size"
          value={download !== undefined ? bytes(download) : undefined}
          hint={
            <>
              {budget !== undefined ? `Budget ${budget} MB` : "No budget set"}
              {report?.deltaDownload ? (
                <span className={report.deltaDownload > 0 ? "text-warn" : "text-ok"}>
                  {" "}
                  · {delta(report.deltaDownload)} vs last
                </span>
              ) : null}
            </>
          }
        >
          {download !== undefined && budget !== undefined ? (
            <Meter value={download / 1024 / 1024} max={budget} className="mt-1" />
          ) : null}
        </Kpi>
      ) : null}
      {last ? (
        <Kpi
          label="Checks"
          value={errors === undefined ? undefined : errors > 0 ? `${errors} failed` : "pass"}
          badge={
            errors === undefined ? null : errors > 0 ? (
              <Badge tone="bad">fix</Badge>
            ) : (
              <Badge tone="ok">
                <Check className="size-3" />
              </Badge>
            )
          }
          hint={
            report
              ? `${plural(report.checks.length, "finding")}${warnings ? ` · ${plural(warnings, "warning")}` : ""}`
              : undefined
          }
        />
      ) : null}
    </KpiStrip>
  );
}

const GROUP_COLOR = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--faint)",
  "var(--line-2)",
];

/** What players download, by kind of file: one stacked bar and its legend. */
function SizeCard({ report }: { report: BuildReport }) {
  const groups = [...report.groups]
    .filter((g) => g.download > 0)
    .sort((a, b) => b.download - a.download);
  return (
    <Card className="overflow-hidden">
      <CardHead
        title="Size by group"
        actions={<span className="font-mono text-xs text-faint">{bytes(report.download)}</span>}
      />
      <div className="grid gap-3 p-3.5">
        <div className="flex h-3.5 gap-0.5 overflow-hidden rounded-[var(--radius-small)]">
          {groups.map((g, i) => (
            <span
              key={g.group}
              title={`${GROUP_LABEL[g.group]} · ${bytes(g.download)}`}
              style={{ flex: g.download, background: GROUP_COLOR[i] }}
            />
          ))}
        </div>
        <div className="grid grid-cols-[10px_minmax(0,1fr)_auto_auto] items-center gap-x-2.5 gap-y-1.5 text-xs">
          {groups.map((g, i) => (
            <Fragment key={g.group}>
              <span className="size-2.5 rounded-[3px]" style={{ background: GROUP_COLOR[i] }} />
              <span className="truncate text-muted">
                {GROUP_LABEL[g.group]}
                <span className="text-faint"> · {plural(g.files, "file")}</span>
              </span>
              <span className="text-right font-mono text-faint">{bytes(g.download)}</span>
              <span className="text-right font-mono text-faint">
                {share(g.download, report.download)}%
              </span>
            </Fragment>
          ))}
        </div>
      </div>
    </Card>
  );
}

/**
 * The platform's few Options as label · control rows (like Unity's Build Settings). Each change
 * saves the target; unsaved edits in All settings get the same change, so saving those later
 * doesn't undo it. A field the user sets loses its agent mark.
 */
function QuickOptions({ target, info }: { target: Target; info: PlatformInfo | undefined }) {
  const projectId = useProjectId();
  const key = draftKey(projectId, target.id);
  const draft = useBuildPrefs((s) => s.drafts[key]);
  const keep = useBuildPrefs((s) => s.setDraft);
  const [name, version, ...rest] = quickFields(target.platform);
  const stores = info?.stores ?? [];

  // Each save writes the whole target, so two quick changes must build on each other, not on the
  // props (the topic may not have brought the first one back yet).
  const latest = useRef(target);
  useEffect(() => {
    latest.current = target;
  }, [target]);

  const save = async (path: string, value: string | boolean) => {
    if (!projectId) return;
    const mine = (t: Target) => ({
      ...setAt(t, path, value),
      agentFilled: (t.agentFilled ?? []).filter((f) => f !== path),
    });
    const before = latest.current;
    latest.current = mine(before);
    try {
      await rpc("build.target.save", { project: projectId, target: latest.current });
      if (draft) keep(key, mine(draft));
    } catch (e) {
      latest.current = before;
      toast.error((e as Error).message);
    }
  };
  const field = (f: QuickField | undefined) =>
    f ? (
      <QuickRow
        key={f.path}
        field={f}
        value={quickValue(target, f)}
        agent={target.agentFilled?.includes(f.path) ?? false}
        onSave={(v) => void save(f.path, v)}
      />
    ) : null;

  return (
    <div className="grid grid-cols-[minmax(96px,auto)_minmax(0,1fr)] items-center gap-x-4 gap-y-2.5 text-sm">
      {field(name)}
      {field(version)}
      {stores.length > 1 ? (
        <QuickRow
          field={{
            path: "store",
            label: "Ships to",
            kind: "select",
            options: stores.map((s) => ({ value: s.id || NONE, label: s.label })),
          }}
          value={target.store || NONE}
          agent={false}
          onSave={(v) => void save("store", v === NONE ? "" : v)}
        />
      ) : null}
      {rest.map(field)}
    </div>
  );
}

function QuickRow({
  field,
  value,
  agent,
  onSave,
}: {
  field: QuickField;
  value: string | boolean | undefined;
  agent: boolean;
  onSave: (value: string | boolean) => void;
}) {
  const label = (
    <span className="flex min-w-0 items-center gap-1.5 text-muted" title={field.hint}>
      <span className="truncate">{field.label}</span>
      {agent ? (
        <span title="Filled by an agent" className="shrink-0">
          <Sparkles className="size-3.5 text-iris" />
        </span>
      ) : null}
    </span>
  );
  if (field.kind === "switch") {
    return (
      <>
        {label}
        <span className="flex h-7 items-center">
          <Switch checked={value === true} onChange={onSave} label={field.label} />
        </span>
      </>
    );
  }
  if (field.kind === "select") {
    const options = field.options ?? [];
    const chosen = options.find((o) => o.value === value);
    return (
      <>
        {label}
        <span className="flex min-w-0 items-center gap-2">
          <Select
            size="sm"
            label={field.label}
            value={typeof value === "string" ? value : ""}
            onChange={(v) => v !== value && onSave(v)}
            options={options}
            className="min-w-36"
          />
          {chosen?.hint ? <span className="truncate text-xs text-faint">{chosen.hint}</span> : null}
        </span>
      </>
    );
  }
  return (
    <>
      {label}
      <QuickText field={field} value={typeof value === "string" ? value : ""} onSave={onSave} />
    </>
  );
}

/** A text Option: saved on Enter or leaving the field; Escape puts the saved value back. */
function QuickText({
  field,
  value,
  onSave,
}: {
  field: QuickField;
  value: string;
  onSave: (value: string) => void;
}) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const commit = () => {
    const next = text.trim();
    if (next === value) return;
    if (!next && REQUIRED.has(field.path)) {
      setText(value);
      return;
    }
    onSave(next);
  };
  return (
    <Input
      aria-label={field.label}
      value={text}
      mono={field.mono ?? false}
      placeholder={field.placeholder}
      title={field.hint}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          setText(value);
          e.currentTarget.blur();
        }
      }}
      className="h-7 max-w-80"
    />
  );
}

function RecentBuilds({ ts, go }: { ts: TargetState; go: (tab?: Tab, build?: string) => void }) {
  const recent = ts.builds.slice(0, RECENT);
  if (recent.length === 0) return null;
  return (
    <Card className="overflow-hidden">
      <CardHead
        title="Recent builds"
        actions={
          ts.builds.length > RECENT ? (
            <Button size="sm" variant="ghost" onClick={() => go("builds")}>
              All {ts.builds.length}
            </Button>
          ) : undefined
        }
      />
      <Table
        head={[
          { label: "#", width: "56px" },
          "Version",
          "Profile",
          "Result",
          { label: "Size", num: true },
          { label: "Time", num: true },
          "When",
          { label: "", width: "150px" },
        ]}
      >
        {recent.map((b) => (
          <Tr key={b.id} onClick={() => go("builds", b.id)}>
            <Td mono>{b.build}</Td>
            <Td fg>{b.version}</Td>
            <Td className="capitalize">{b.profile}</Td>
            <Td>
              <Badge tone={buildTone(b.status)}>{buildWord(b)}</Badge>
            </Td>
            <Td num mono>
              {b.download !== undefined ? bytes(b.download) : "—"}
            </Td>
            <Td num mono>
              {b.finished !== undefined ? duration(b.finished - b.started) : "—"}
            </Td>
            <Td>{ago(b.started)}</Td>
            <Td className="text-right">
              {b.status === "failed" ? <AskMosimLink label="Fix build" /> : null}
            </Td>
          </Tr>
        ))}
      </Table>
    </Card>
  );
}
