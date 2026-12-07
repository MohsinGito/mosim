import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useToolchains } from "@/data/project";
import type { Licence } from "@/generated/Licence";
import type { PlatformId } from "@/generated/PlatformId";
import type { ToolJob } from "@/generated/ToolJob";
import type { ToolStatus } from "@/generated/ToolStatus";
import {
  Badge,
  Button,
  Card,
  confirmDelete,
  Dialog,
  Dot,
  Field,
  Input,
  Meter,
  Section,
  Spinner,
} from "@/kit";
import { ArrowDown, ExternalLink, FolderOpen, RefreshCw, ScrollText, Square } from "@/kit/icons";
import { bytes, LOCATABLE, PLATFORM_LABEL, SOURCE_LABEL, toolTone } from "./model";

/** Installs a tool (and what it needs first), or says why it can't. */
export async function installTool(tool: string) {
  try {
    await rpc("toolchain.install", { tool });
  } catch (e) {
    toast.error((e as Error).message);
  }
}

export interface Licences {
  open: boolean;
  shown: Licence[];
  loading: boolean;
  /** Asks the core for the licences waiting (slow: the SDK manager reads them) and opens. */
  ask: () => void;
  close: () => void;
  accept: (ids: string[]) => Promise<void>;
}

/**
 * The licence dialog's state: it opens by itself when an install stops for licences, and from
 * "Licences…". After the last one is accepted, the install that stopped starts again.
 */
export function useLicences(): Licences {
  const tc = useToolchains();
  const [fetched, setFetched] = useState<Licence[] | null>(null);
  const [manual, setManual] = useState(false);
  const [loading, setLoading] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const pending = tc?.licences ?? [];
  const job = tc?.job;
  const autoKey =
    pending.length > 0 || job?.needs_licences
      ? `${job?.tool ?? ""}|${pending.map((l) => l.id).join(",")}`
      : null;
  const shown = fetched ?? pending;
  const open = manual || (autoKey !== null && autoKey !== dismissed && shown.length > 0);

  const ask = () => {
    setManual(true);
    setLoading(true);
    rpc("toolchain.licences", {})
      .then((l) => {
        setFetched(l);
        if (l.length === 0) {
          toast.success("No licences waiting");
          setManual(false);
        }
      })
      .catch((e: Error) => {
        toast.error(e.message);
        setManual(false);
      })
      .finally(() => setLoading(false));
  };
  const close = () => {
    setManual(false);
    setFetched(null);
    setDismissed(autoKey);
  };
  const accept = async (ids: string[]) => {
    try {
      const remaining = await rpc("toolchain.accept", { ids });
      setFetched(remaining);
      if (remaining.length === 0) {
        toast.success("Licences accepted");
        const again = job?.needs_licences ? job.tool : undefined;
        setManual(false);
        setFetched(null);
        setDismissed(autoKey);
        if (again) void installTool(again);
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return { open, shown, loading, ask, close, accept };
}

/** Each licence in full, accepted by a click (never silently). */
export function LicenceDialog({ licences }: { licences: Licences }) {
  const { open, shown, loading } = licences;
  const [busy, setBusy] = useState<string | null>(null);
  const accept = async (ids: string[], key: string) => {
    setBusy(key);
    await licences.accept(ids);
    setBusy(null);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && licences.close()}
      title="Licences to accept"
      description="Mosim installs what these cover only after you accept each one."
      className="w-[min(760px,94vw)]"
      footer={
        <>
          <Button variant="ghost" onClick={licences.close}>
            Not now
          </Button>
          <Button
            variant="primary"
            disabled={shown.length === 0 || busy !== null}
            loading={busy === "all"}
            onClick={() =>
              void accept(
                shown.map((l) => l.id),
                "all",
              )
            }
          >
            Accept all shown
          </Button>
        </>
      }
    >
      <div className="grid gap-3 p-4">
        {loading && shown.length === 0 ? (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Reading the licences…
          </div>
        ) : null}
        {shown.map((l) => (
          <Card key={l.id} className="grid gap-2 p-3">
            <div className="flex items-center gap-2">
              <span className="font-mono text-sm">{l.id}</span>
              <Badge>{PLATFORM_LABEL[l.platform]}</Badge>
              <Button
                size="sm"
                className="ml-auto"
                loading={busy === l.id}
                disabled={busy !== null}
                onClick={() => void accept([l.id], l.id)}
              >
                Accept
              </Button>
            </div>
            <pre className="scroll-thin max-h-56 overflow-auto rounded-[var(--radius-small)] bg-surface-2 p-2 font-mono text-2xs whitespace-pre-wrap text-muted">
              {l.text}
            </pre>
          </Card>
        ))}
      </div>
    </Dialog>
  );
}

/** Setup › Toolchains: what the platform needs on this machine, where each tool is, and fixes. */
export function Toolchains({
  platform,
  project,
  target,
  licences,
}: {
  platform: PlatformId;
  project: string | null;
  target: string;
  licences: Licences;
}) {
  const tc = useToolchains();
  const [repairing, setRepairing] = useState(false);
  const [locating, setLocating] = useState<ToolStatus | null>(null);
  const tools = (tc?.tools ?? []).filter((t) => t.platform === platform);
  const job = tc?.job;
  const running = job?.running ?? false;

  const repair = async () => {
    setRepairing(true);
    try {
      const r = await rpc("toolchain.repair", project ? { project, target } : {});
      toast.success(r.done.length ? r.done.join(" · ") : "Nothing to repair");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setRepairing(false);
    }
  };
  const locate = async (t: ToolStatus) => {
    if (window.mosim) {
      const path = await window.mosim.pickFolder();
      if (path) await locateAt(t.id, path);
    } else setLocating(t);
  };

  return (
    <Section
      title="Toolchains"
      description="Found on this machine or installed by Mosim into ~/.mosim/toolchains. The path is always shown."
      className="max-w-[860px]"
      actions={
        <span className="flex gap-1.5">
          <Button size="sm" icon={ScrollText} loading={licences.loading} onClick={licences.ask}>
            Licences…
          </Button>
          <Button
            size="sm"
            icon={RefreshCw}
            loading={repairing}
            disabled={running}
            onClick={() => void repair()}
            title="Check every tool again and clear this target's build caches"
          >
            Repair
          </Button>
        </span>
      }
    >
      {job && (job.running || job.error || job.needs_licences) ? (
        <JobCard job={job} onLicences={licences.ask} />
      ) : null}
      {!tc ? (
        <Card className="flex items-center gap-2 px-3 py-2 text-sm text-muted">
          <Spinner /> Looking for tools…
        </Card>
      ) : tools.length === 0 ? (
        <Card className="px-3 py-2 text-sm text-muted">
          {PLATFORM_LABEL[platform]} builds need no extra tools: the game's own build command does
          the work.
        </Card>
      ) : (
        <Card className="grid gap-0.5 px-3 py-2">
          {tools.map((t) => (
            <ToolRow
              key={t.id}
              tool={t}
              busy={running}
              onInstall={() => (t.state === "licence" ? licences.ask() : void installTool(t.id))}
              onLocate={() => void locate(t)}
            />
          ))}
        </Card>
      )}
      <LocateDialog tool={locating} onClose={() => setLocating(null)} />
    </Section>
  );
}

async function locateAt(tool: string, path: string) {
  try {
    await rpc("toolchain.locate", { tool, path });
    toast.success(`Using ${path}`);
  } catch (e) {
    toast.error((e as Error).message);
  }
}

function ToolRow({
  tool: t,
  busy,
  onInstall,
  onLocate,
}: {
  tool: ToolStatus;
  busy: boolean;
  onInstall: () => void;
  onLocate: () => void;
}) {
  const forget = async () => {
    const yes = await confirmDelete({
      title: `Forget the folder for ${t.label}?`,
      description: "Mosim stops using it. The folder stays on your computer.",
      action: "Forget",
    });
    if (!yes) return;
    try {
      await rpc("toolchain.forget", { tool: t.id });
      toast.success(`Forgot the folder for ${t.label}`);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <div className="grid grid-cols-[auto_150px_1fr_auto] items-center gap-x-3 gap-y-0.5 py-1.5 text-sm">
      <Dot tone={toolTone(t)} />
      <span className="truncate">
        {t.label}
        {t.optional ? <span className="text-faint"> · optional</span> : null}
      </span>
      <span className="grid min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          {t.version ? <span className="font-mono text-xs">{t.version}</span> : null}
          {t.path ? (
            <span className="min-w-0 truncate font-mono text-xs text-muted" title={t.path}>
              {t.path}
            </span>
          ) : null}
          {t.source ? (
            <Badge tone={t.source === "managed" ? "accent" : "neutral"}>
              {SOURCE_LABEL[t.source]}
            </Badge>
          ) : null}
        </span>
        <span className="truncate text-xs text-faint" title={`${t.detail} (needs ${t.needs})`}>
          {t.detail}
        </span>
      </span>
      <span className="flex gap-1">
        {t.state === "licence" ? (
          <Button size="sm" variant="primary" onClick={onInstall}>
            Accept licences
          </Button>
        ) : t.state !== "ok" && t.install === "managed" ? (
          <Button
            size="sm"
            variant={t.optional ? "default" : "primary"}
            icon={ArrowDown}
            disabled={busy}
            title={t.after?.length ? `Installs ${t.after.join(", ")} first if missing` : undefined}
            onClick={onInstall}
          >
            Install{t.size ? ` (${t.size})` : ""}
          </Button>
        ) : t.state !== "ok" && t.url ? (
          <Button
            size="sm"
            icon={ExternalLink}
            onClick={() => window.open(t.url, "_blank", "noopener")}
          >
            Get
          </Button>
        ) : null}
        {LOCATABLE.has(t.id) ? (
          <Button size="sm" variant="ghost" icon={FolderOpen} disabled={busy} onClick={onLocate}>
            Locate…
          </Button>
        ) : null}
        {t.source === "user" ? (
          <Button size="sm" variant="ghost" onClick={() => void forget()}>
            Forget
          </Button>
        ) : null}
      </span>
    </div>
  );
}

/** The install running (or the last one that stopped): progress, the last lines, Cancel. */
function JobCard({ job, onLicences }: { job: ToolJob; onLicences: () => void }) {
  const tail = job.lines.slice(-4);
  return (
    <Card className="mb-3 grid gap-2 p-3">
      <div className="flex items-center gap-2 text-sm">
        {job.running ? <Spinner /> : <Dot tone={job.error ? "bad" : "warn"} />}
        <span className="font-medium">{job.label}</span>
        <span className="text-muted">
          {job.total
            ? `${bytes(job.done)} of ${bytes(job.total)}`
            : job.done
              ? bytes(job.done)
              : ""}
        </span>
        {job.running ? (
          <Button
            size="sm"
            variant="ghost"
            icon={Square}
            className="ml-auto"
            onClick={() =>
              void rpc("toolchain.cancel", {}).catch((e: Error) => toast.error(e.message))
            }
          >
            Cancel
          </Button>
        ) : job.needs_licences ? (
          <Button size="sm" variant="primary" className="ml-auto" onClick={onLicences}>
            Accept licences to go on
          </Button>
        ) : (
          <Button
            size="sm"
            className="ml-auto"
            icon={RefreshCw}
            onClick={() => void installTool(job.tool)}
          >
            Try again
          </Button>
        )}
      </div>
      {job.total ? <Meter value={job.done} max={job.total} /> : null}
      {tail.length > 0 ? (
        <pre className="font-mono text-2xs whitespace-pre-wrap text-faint">{tail.join("\n")}</pre>
      ) : null}
      {job.error ? <p className="text-xs text-bad">{job.error}</p> : null}
    </Card>
  );
}

/** Locate… in the browser (no folder picker): type the folder. */
function LocateDialog({ tool, onClose }: { tool: ToolStatus | null; onClose: () => void }) {
  const [path, setPath] = useState("");
  return (
    <Dialog
      open={tool !== null}
      onOpenChange={(o) => !o && onClose()}
      title={`Use another ${tool?.label ?? "tool"}`}
      description="The folder Mosim should use instead of the one it found."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={!path.trim()}
            onClick={() => {
              if (tool) void locateAt(tool.id, path.trim()).then(onClose);
            }}
          >
            Use this folder
          </Button>
        </>
      }
    >
      <div className="p-4">
        <Field
          label="Folder"
          hint={tool?.id === "jdk" ? "The JDK home (it has bin/java)." : undefined}
        >
          <Input
            mono
            value={path}
            onChange={(e) => setPath(e.target.value)}
            placeholder="/Library/Java/JavaVirtualMachines/jdk-21.jdk/Contents/Home"
          />
        </Field>
      </div>
    </Dialog>
  );
}
