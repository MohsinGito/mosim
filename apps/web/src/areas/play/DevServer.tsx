import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProcs, useProjectId } from "@/data/project";
import type { ProcInfo } from "@/generated/ProcInfo";
import { Button, Dialog, IconButton, Status, VirtualList } from "@/kit";
import { Play, RotateCw, ScrollText, Square } from "@/kit/icons";
import { useStartServer } from "./RunState";

/** The game's dev server (`run.client`, else the first run command). */
export function useDevProc(): ProcInfo | undefined {
  const procs = useProcs();
  return procs?.find((p) => p.name === "client") ?? procs?.[0];
}

/**
 * Start / restart / stop the game's run commands from Mosim (doc 11 processes): the dev server
 * and any backend together, with the dev server's last log lines. A copy started outside Mosim
 * shows as such; Start runs Mosim's own beside it on a free port.
 */
export function DevServer({ compact }: { compact?: boolean }) {
  const project = useProjectId();
  const procs = useProcs();
  const proc = useDevProc();
  const { start, busy: starting } = useStartServer();
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState(false);
  if (!project || !proc) return null;
  const mine = proc.status === "running";
  const up = mine || proc.portOpen;
  const word = mine
    ? proc.portOpen
      ? "running"
      : "connecting"
    : up
      ? "ok"
      : proc.status === "failed"
        ? "failed"
        : "stopped";
  const label = mine
    ? proc.portOpen
      ? `dev server :${proc.port ?? ""}`
      : "dev server starting…"
    : up
      ? `dev server :${proc.port ?? ""} (outside Mosim)`
      : proc.status === "failed"
        ? `dev server exited ${proc.exitCode ?? ""}`
        : "dev server off";
  const act = async (method: "proc.restart" | "proc.stop") => {
    setBusy(true);
    try {
      // Restart brings back every command; Stop stops the ones Mosim runs.
      const names = (procs ?? [proc])
        .filter((p) => method === "proc.restart" || p.status === "running")
        .map((p) => p.name);
      await Promise.all(names.map((name) => rpc(method, { project, name })));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex items-center gap-1">
      <Status word={word} label={compact ? "" : label} />
      {mine ? (
        <>
          <IconButton
            icon={RotateCw}
            size="sm"
            label="Restart the dev server"
            disabled={busy}
            onClick={() => void act("proc.restart")}
          />
          <IconButton
            icon={Square}
            size="sm"
            label="Stop the dev server"
            disabled={busy}
            onClick={() => void act("proc.stop")}
          />
        </>
      ) : (
        <Button size="sm" variant="primary" icon={Play} loading={starting} onClick={start}>
          Start
        </Button>
      )}
      {proc.lines.length > 0 ? (
        <IconButton
          icon={ScrollText}
          size="sm"
          label="Dev server log"
          onClick={() => setLogs(true)}
        />
      ) : null}
      <ServerLog open={logs} onOpenChange={setLogs} />
    </div>
  );
}

/** The dev server's output, following the end. */
export function ServerLog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const proc = useDevProc();
  if (!proc) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Dev server log"
      description={<span className="font-mono">{proc.cmd}</span>}
      className="w-[min(760px,92vw)]"
    >
      <div className="flex h-[420px] flex-col p-2">
        <VirtualList
          items={proc.lines}
          rowHeight={18}
          followEnd
          getKey={(_, i) => String(i)}
          render={(l) => (
            <pre className="selectable px-2 font-mono text-2xs leading-[18px] whitespace-pre-wrap text-muted">
              {l}
            </pre>
          )}
        />
      </div>
    </Dialog>
  );
}
