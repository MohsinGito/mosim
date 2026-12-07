import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useHandEdits, useProjectId } from "@/data/project";
import type { HandEdit } from "@/generated/HandEdit";
import { Button } from "@/kit";
import { CircleAlert } from "@/kit/icons";
import { cn } from "@/lib/utils";

/** A value as the conflict line shows it: numbers rounded, strings quoted. */
function show(v: unknown): string {
  if (typeof v === "number") return String(Math.round(v * 1000) / 1000);
  if (typeof v === "string") return `"${v}"`;
  return JSON.stringify(v);
}

/** What was set by hand, where: `dino x` / `hero.actor.json /root/transform/pos`. */
export function handWhat(e: HandEdit): string {
  if (e.prop && e.call) {
    const who = e.call.var?.replace(/^this\./, "") ?? e.call.factory;
    return `${who} ${e.prop}`;
  }
  return `${e.file.split("/").pop() ?? e.file} ${e.pointer ?? ""}`;
}

/** Values the user set by hand that an agent changed since (doc 25 Part D), filtered. */
export function useHandConflicts(filter: (e: HandEdit) => boolean): HandEdit[] {
  return (useHandEdits()?.edits ?? []).filter((e) => e.agent && filter(e));
}

/** One conflict: the line, and the user's two choices. Nothing is overwritten until they pick. */
export function HandConflictRow({ entry, dense = false }: { entry: HandEdit; dense?: boolean }) {
  const project = useProjectId();
  const [busy, setBusy] = useState<"mine" | "agent" | null>(null);
  const agent = entry.agent;
  if (!agent || !project) return null;
  const resolve = async (keep: "mine" | "agent") => {
    setBusy(keep);
    try {
      await rpc("hand.resolve", { project, id: entry.id, keep });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  };
  const theirs = agent.value !== undefined ? show(agent.value) : agent.text;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <CircleAlert className="size-3.5 shrink-0 text-warn" aria-hidden />
      <span className={cn("min-w-0 flex-1 break-words text-fg", dense ? "text-xs" : "text-sm")}>
        Agent changed a value you set by hand:{" "}
        <span className="font-mono">
          {handWhat(entry)} {show(entry.value)}→{theirs}
        </span>
      </span>
      <span className="pointer-events-auto flex shrink-0 items-center gap-1">
        <Button
          size="sm"
          variant="primary"
          loading={busy === "mine"}
          disabled={busy !== null}
          onClick={() => void resolve("mine")}
        >
          Keep mine
        </Button>
        <Button
          size="sm"
          variant="ghost"
          loading={busy === "agent"}
          disabled={busy !== null}
          onClick={() => void resolve("agent")}
        >
          Keep agent's
        </Button>
      </span>
    </li>
  );
}

/** A task's conflicts, for its Review card and sheet. Renders nothing when there are none. */
export function TaskHandConflicts({ task, dense = false }: { task: string; dense?: boolean }) {
  const conflicts = useHandConflicts((e) => e.agent?.task === task);
  if (conflicts.length === 0) return null;
  return (
    <ul className="grid min-w-0 gap-1.5">
      {conflicts.map((e) => (
        <HandConflictRow key={e.id} entry={e} dense={dense} />
      ))}
    </ul>
  );
}
