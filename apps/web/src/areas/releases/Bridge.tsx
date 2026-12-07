import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { Board } from "@/generated/Board";
import type { Release } from "@/generated/Release";
import type { SessionRecord } from "@/generated/SessionRecord";
import { Button } from "@/kit";
import { LayoutTemplate, RefreshCw, Sparkles } from "@/kit/icons";
import { nextStep, openSession } from "./model";
import { showPlanner } from "./Panels";
import { BRIDGE, bridgeState } from "./plan";

/**
 * The bar over the tasks: what the release board needs next. Make tasks (and, on an
 * empty board of a written release, Lay out what's planned); after the board changes, Update
 * tasks.
 */
export function Bridge({
  release,
  board,
  sessions,
  width,
}: {
  release: Release;
  board: Board;
  sessions: SessionRecord[];
  /** The flow's width: the bar centres over the release. */
  width: number;
}) {
  const project = useProjectId() ?? null;
  const [busy, setBusy] = useState<string | null>(null);
  if (release.status === "shipped" || release.status === "shipping") return null;
  const agent =
    openSession(sessions, "release", "plan", release.id) ??
    openSession(sessions, "release", "board", release.id);
  const state = bridgeState({
    board,
    hasTasks: release.tasks.length > 0,
    canPlan: nextStep(release) === "plan",
    agentOpen: Boolean(agent),
  });
  if (state.kind === "quiet") return null;

  const start = (what: string, p: string, f: () => Promise<SessionRecord>) => async () => {
    setBusy(what);
    try {
      showPlanner(p, release.id, await f());
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(null);
    }
  };
  const ids = (p: string) => ({ project: p, id: release.id });

  return (
    <div
      className="pointer-events-none absolute flex items-center justify-center"
      style={{ left: 0, top: -BRIDGE, width, height: BRIDGE }}
    >
      <div
        data-ui
        className="pointer-events-auto flex items-center gap-2 rounded-[var(--radius-card)] border border-line-2 bg-surface/90 px-3 py-1.5 text-sm text-muted shadow-float backdrop-blur-md"
      >
        {state.kind === "make" ? (
          <>
            <span>Turn the board into tasks</span>
            {board.items.length === 0 && (release.goal || release.features.length > 0) ? (
              <BridgeAction
                label="Lay out what's planned"
                icon={LayoutTemplate}
                variant="ghost"
                busy={busy === "layout"}
                project={project}
                run={(p) => start("layout", p, () => rpc("release.board.layout", ids(p)))}
              />
            ) : null}
            <BridgeAction
              label="Make tasks"
              icon={Sparkles}
              variant="iris"
              busy={busy === "make"}
              project={project}
              run={(p) => start("make", p, () => rpc("release.plan", ids(p)))}
            />
          </>
        ) : null}
        {state.kind === "stale" ? (
          <>
            <span>
              Plan changed · {state.count} new {state.count === 1 ? "thing" : "things"}
            </span>
            <BridgeAction
              label="Update tasks"
              icon={RefreshCw}
              variant="iris"
              busy={busy === "update"}
              project={project}
              run={(p) => start("update", p, () => rpc("release.board.update", ids(p)))}
            />
          </>
        ) : null}
        {state.kind === "agent" && agent ? (
          <>
            <Sparkles className="size-3.5 text-iris" />
            <span>The agent is working on the plan</span>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => project && showPlanner(project, release.id, agent)}
            >
              Open
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

function BridgeAction({
  label,
  icon,
  variant,
  busy,
  project,
  run,
}: {
  label: string;
  icon: typeof Sparkles;
  variant: "iris" | "ghost";
  busy: boolean;
  project: string | null;
  run: (project: string) => () => Promise<void>;
}) {
  return (
    <Button
      size="sm"
      variant={variant}
      icon={icon}
      loading={busy}
      disabled={!project}
      onClick={() => project && void run(project)()}
    >
      {label}
    </Button>
  );
}
