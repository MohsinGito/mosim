import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId, useSession, useTerminals } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { SessionRecord } from "@/generated/SessionRecord";
import type { SessionStartParams } from "@/generated/SessionStartParams";
import { Button, EmptyState, Skeleton } from "@/kit";
import { Play } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { Xterm } from "./Xterm";

/** Starts an agent session (doc 10); shows the failure as a toast and returns null. */
export async function startSession(
  params: Omit<SessionStartParams, "project"> & { project?: string },
): Promise<SessionRecord | null> {
  const project = params.project ?? useApp.getState().projectId;
  if (!project) return null;
  try {
    return await rpc("session.start", { ...params, project });
  } catch (e) {
    toast.error((e as Error).message);
    return null;
  }
}

export function money(n: number | null | undefined): string {
  const v = n ?? 0;
  // A sound effect costs a fraction of a cent: say so rather than "$0.00".
  if (v > 0 && v < 0.005) return "<$0.01";
  return `$${v.toFixed(2)}`;
}

export function duration(record: SessionRecord): string {
  const ms =
    (record.ended ?? (record.status === "running" ? Date.now() : record.updated)) - record.started;
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

/** All a session shows: working now, finished, or untouched for a day. */
export type Activity = "running" | "idle" | "old";

/** The terminal a session's CLI runs in (`s-<id>`). */
export const sessionPty = (id: string) => `s-${id}`;

/**
 * A session's terminal: the agent CLI's own screen, live, to watch and type into. When the CLI
 * has ended its last screen stays, with Resume to open the conversation again; after a restart
 * the saved output shows instead.
 */
export function SessionTerminal({
  record,
  focus,
  autoOpen = false,
  className,
}: {
  record: SessionRecord;
  focus?: boolean;
  /** Open the conversation again by itself when the CLI has ended (no Resume button). */
  autoOpen?: boolean;
  className?: string;
}) {
  const project = useProjectId();
  // Subscribes to the session, so its record and transcript stay live while shown.
  useSession(record.id);
  const terminals = useTerminals();
  const pty = terminals?.find((t) => t.id === sessionPty(record.id));
  const saved = useRpc(
    "session.log",
    project && terminals && !pty ? { project, id: record.id } : null,
  );
  const [busy, setBusy] = useState(false);
  const canResume = Boolean(record.cliSession) && record.status !== "checking";
  const resume = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await rpc("session.terminal", { project, id: record.id });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // A session whose agent has closed (done, idle, or Mosim restarted) opens again by itself,
  // once per session shown: one that closes again by the idle timer while shown isn't opened
  // over and over, and keeps the Resume button. A failed open falls back to it too.
  const [opened, setOpened] = useState<string | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const ended = terminals !== undefined && (!pty || pty.exited);
  const wantsOpen = autoOpen && opened !== record.id;
  useEffect(() => {
    // A removed session closes its terminal on the way out; opening it again would bring it back.
    if (!wantsOpen || !project || !ended || !canResume || record.removed) return;
    setOpened(record.id);
    setOpenFailed(false);
    setBusy(true);
    rpc("session.terminal", { project, id: record.id })
      .catch((e: Error) => {
        toast.error(e.message);
        setOpenFailed(true);
      })
      .finally(() => setBusy(false));
  }, [wantsOpen, project, ended, canResume, record.removed, record.id]);
  const opening = (wantsOpen && canResume && !openFailed) || (autoOpen && busy);

  const resumeButton = canResume ? (
    <Button size="sm" variant="outline" icon={Play} loading={busy} onClick={() => void resume()}>
      Resume
    </Button>
  ) : null;

  if (!terminals) return <Skeleton lines={4} className={className ?? ""} />;
  if (!pty && !saved.data) {
    if (saved.isPending || opening) return <Skeleton lines={4} className={className ?? ""} />;
    return (
      <div className={cn("flex min-h-0 flex-col", className)}>
        <EmptyState art="agents" title="No terminal output kept" compact>
          {canResume
            ? "Resume opens its conversation again in a terminal."
            : "This session can't be resumed; start a new one from the dock."}
        </EmptyState>
        {resumeButton ? <div className="flex justify-center pb-3">{resumeButton}</div> : null}
      </div>
    );
  }
  return (
    <div className={cn("relative flex min-h-0 flex-col", className)}>
      {pty ? (
        <Xterm key={pty.id} pty={pty.id} focus={focus ?? false} className="min-h-0 flex-1" />
      ) : (
        <Xterm key="saved" text={saved.data ?? ""} className="min-h-0 flex-1" />
      )}
      {ended && !opening ? (
        <div className="flex shrink-0 items-center gap-2 border-t border-line bg-surface px-3 py-1.5">
          <span className="text-xs text-faint">
            The agent closed to free memory. Resume to go on.
          </span>
          <span className="ml-auto">{resumeButton}</span>
        </div>
      ) : null}
    </div>
  );
}
