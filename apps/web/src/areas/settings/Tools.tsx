import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Xterm } from "@/areas/shared/Xterm";
import { rpc } from "@/data/core";
import { useTerminals } from "@/data/project";
import { useRpc, useToolUpdates } from "@/data/queries";
import type { ToolUpdate } from "@/generated/ToolUpdate";
import { Badge, Button, Card, IconButton, Skeleton, Spinner } from "@/kit";
import { ArrowUp, Check, Copy, RefreshCw, X } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { Group } from "./common";
import { FetchWays } from "./FetchWays";

/**
 * Tools (doc 10): detected tools with versions, how to install the missing ones, and newer
 * versions of the agent CLIs to update to.
 */
export function Tools() {
  const info = useRpc("app.info", {});
  const tools = useRpc("tools.detect", {});
  const updates = useToolUpdates();
  const newer = new Map((updates.data ?? []).map((u) => [u.name, u]));
  return (
    <>
      <Updates list={updates.data ?? []} />
      <Group
        title="Tools"
        description={
          info.data
            ? `Mosim core ${info.data.version} · ${info.data.platform} · data in ${info.data.dataDir}`
            : undefined
        }
      >
        <div className="flex justify-end">
          <Button
            size="sm"
            icon={RefreshCw}
            loading={tools.isFetching || updates.isFetching}
            onClick={() => {
              void tools.refetch();
              void updates.refetch();
            }}
          >
            Re-detect
          </Button>
        </div>
        {tools.data ? (
          <Card className="overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-bg-2 text-left text-xs text-faint">
                <tr>
                  <th className="px-3 py-2 font-medium">Tool</th>
                  <th className="px-3 py-2 font-medium">For</th>
                  <th className="px-3 py-2 font-medium">Version / install</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {tools.data.map((t) => (
                  <tr key={t.name}>
                    <td className="px-3 py-2 align-top">
                      <span className="flex items-center gap-2 text-fg">
                        {t.found ? (
                          <Check className="size-3.5 text-ok" />
                        ) : (
                          <X className="size-3.5 text-faint" />
                        )}
                        {t.label}
                      </span>
                      {t.path ? (
                        <span className="block truncate font-mono text-2xs text-faint">
                          {t.path}
                        </span>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 align-top text-muted">{t.purpose}</td>
                    <td className="px-3 py-2 align-top">
                      {t.found ? (
                        <span className="flex items-center gap-2">
                          <span className="font-mono text-xs text-muted">
                            {t.version ?? "found"}
                          </span>
                          {newer.has(t.name) ? (
                            <Badge tone="warn">{newer.get(t.name)?.latest} out</Badge>
                          ) : null}
                        </span>
                      ) : (
                        <span className="flex items-center gap-1">
                          <Badge tone="warn">missing</Badge>
                          <code className="truncate font-mono text-2xs text-muted">
                            {t.install}
                          </code>
                          <IconButton
                            icon={Copy}
                            size="sm"
                            label="Copy install hint"
                            onClick={async () => {
                              await navigator.clipboard?.writeText(t.install);
                              toast.success("Copied");
                            }}
                          />
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <Skeleton lines={5} />
        )}
      </Group>
      <FetchWays />
    </>
  );
}

/** Agent CLIs with a newer version out, each with Update. */
function Updates({ list }: { list: ToolUpdate[] }) {
  if (list.length === 0) return null;
  return (
    <Group
      title="Updates"
      description="Newer versions of the agent CLIs. Sessions already running keep the old one."
    >
      <Card className="divide-y divide-line overflow-hidden">
        {list.map((u) => (
          <UpdateRow key={u.name} update={u} />
        ))}
      </Card>
    </Group>
  );
}

/** The terminal an update runs in (`tools.update`); the Agents tab leaves these out. */
const updatePty = (tool: string) => `update-${tool}`;

/**
 * One update: Update runs the command in a terminal shown under the row. When it ends well
 * the versions are checked again and the row goes; if the version didn't move, or it failed,
 * the output stays to read.
 */
function UpdateRow({ update: u }: { update: ToolUpdate }) {
  const client = useQueryClient();
  const updates = useToolUpdates();
  const pty = useTerminals()?.find((t) => t.id === updatePty(u.name));
  const [starting, setStarting] = useState(false);
  const [outcome, setOutcome] = useState<"failed" | "unchanged" | null>(null);
  const handled = useRef<number | null>(null);
  const running = starting || (pty !== undefined && !pty.exited);

  useEffect(() => {
    if (!pty?.exited || handled.current === pty.started) return;
    handled.current = pty.started;
    if (pty.exitCode !== 0) {
      setOutcome("failed");
      return;
    }
    void (async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: ["tools.detect"] }),
        client.invalidateQueries({ queryKey: ["harness.list"] }),
      ]);
      const next = await updates.refetch();
      const still = next.data?.find((x) => x.name === u.name);
      if (still && still.current === u.current) {
        setOutcome("unchanged");
        return;
      }
      toast.success(`${u.label} updated to ${still?.current ?? u.latest}`);
      await rpc("pty.close", { id: pty.id }).catch(() => {});
    })();
  }, [pty, client, updates, u]);

  const start = async () => {
    setOutcome(null);
    setStarting(true);
    try {
      await rpc("tools.update", { tool: u.name });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setStarting(false);
    }
  };
  const close = () => {
    setOutcome(null);
    if (pty) void rpc("pty.close", { id: pty.id }).catch(() => {});
  };

  return (
    <div>
      <div className="flex items-center gap-4 px-4 py-3">
        <span className={cn("size-2 shrink-0 rounded-full bg-warn", running && "animate-pulse")} />
        <div className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-base text-fg">
            {u.label}{" "}
            <span className="font-mono text-sm text-muted">
              {u.current} → {u.latest}
            </span>
          </span>
          <code className="truncate font-mono text-2xs text-faint">{u.command}</code>
        </div>
        {running ? (
          <span className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Updating…
          </span>
        ) : (
          <Button size="sm" variant="primary" icon={ArrowUp} onClick={() => void start()}>
            {outcome ? "Try again" : "Update"}
          </Button>
        )}
      </div>
      {pty ? (
        <div className="border-t border-line bg-bg">
          <Xterm key={`${pty.id}:${pty.started}`} pty={pty.id} className="h-40" />
          {outcome ? (
            <div className="flex items-center gap-2 border-t border-line px-4 py-2 text-sm">
              <span className={outcome === "failed" ? "text-bad" : "text-warn"}>
                {outcome === "failed"
                  ? `It failed (exit ${pty.exitCode ?? "?"}). The output is above.`
                  : `It finished, but ${u.label} is still ${u.current}.`}
              </span>
              <IconButton
                icon={X}
                label="Close the output"
                size="sm"
                className="ml-auto"
                onClick={close}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
