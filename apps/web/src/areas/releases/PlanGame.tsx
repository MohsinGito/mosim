import { useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId, useSessions } from "@/data/project";
import { showInDock } from "@/dock/ask";
import type { ReleasesState } from "@/generated/ReleasesState";
import type { SessionRecord } from "@/generated/SessionRecord";
import { Button, Dot } from "@/kit";
import { Check, MessageCircleQuestion, MessageSquare, RefreshCw, Sparkles } from "@/kit/icons";
import { useApp } from "@/stores/app";

/**
 * Where the game's plan stands, in the Releases header: Plan the game, waiting on you, Accept, or
 * Update the plan (nothing while it's being written).
 */
export function PlanActions({ state }: { state: ReleasesState }) {
  const session = planSession(useSessions() ?? []);
  const projectId = useProjectId();
  const { busy, plan } = usePlanGame();
  const [accepting, setAccepting] = useState(false);
  const { roadmap, releases } = state;
  const kind = planRow(state, session);
  const openDock = () => {
    if (!projectId) return;
    if (session) showPlan(projectId, session);
    else useApp.getState().toggleDock(true);
  };
  const accept = async () => {
    if (!projectId) return;
    setAccepting(true);
    try {
      await rpc("roadmap.accept", { project: projectId });
      toast.success("The plan is yours", { description: "Start the first release from Releases." });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setAccepting(false);
    }
  };
  return (
    <>
      {kind === "working" ? null : kind === "asking" ? (
        <Button size="sm" variant="iris" icon={MessageCircleQuestion} onClick={openDock}>
          The planner is waiting for you
        </Button>
      ) : kind === "ready" ? (
        <>
          <Button size="sm" variant="ghost" icon={MessageSquare} onClick={openDock}>
            Ask for changes
          </Button>
          <Button
            size="sm"
            variant="primary"
            icon={Check}
            loading={accepting}
            onClick={() => void accept()}
          >
            Accept the plan
          </Button>
        </>
      ) : releases.length === 0 ? (
        <Button
          size="sm"
          variant="iris"
          icon={Sparkles}
          loading={busy}
          onClick={() => void plan(false)}
        >
          Plan the game
        </Button>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          icon={RefreshCw}
          loading={busy}
          onClick={() => void plan(Boolean(roadmap.accepted))}
        >
          {roadmap.accepted ? "Update the plan" : "Plan again"}
          {state.docsChanged ? <Dot tone="warn" /> : null}
        </Button>
      )}
    </>
  );
}

/** The open Plan the game session, started here or from Ask Mosim: working, or done and waiting. */
function planSession(sessions: readonly SessionRecord[]): SessionRecord | undefined {
  return sessions
    .filter(
      (s) =>
        s.section === "game" &&
        s.job === "roadmap" &&
        (s.status === "running" || s.status === "checking" || s.status === "waiting"),
    )
    .sort((a, b) => b.started - a.started)[0];
}

/** Shows a plan session in the Roadmap chat of Ask Mosim. */
function showPlan(project: string, record: SessionRecord) {
  showInDock(project, "area:game.roadmap", record);
}

/** Starts Plan the game (or Update the plan, given what changed) in Ask Mosim. */
function usePlanGame() {
  const projectId = useProjectId();
  const [busy, setBusy] = useState(false);
  const plan = async (update: boolean) => {
    if (!projectId) return;
    setBusy(true);
    try {
      showPlan(projectId, await rpc("roadmap.plan", { project: projectId, update }));
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, plan };
}

type PlanState = "working" | "asking" | "ready";

/**
 * Where the plan stands: being written (it fills in live below), waiting with nothing written,
 * or written and not accepted yet.
 */
function planRow(state: ReleasesState, session: SessionRecord | undefined): PlanState | null {
  if (session?.status === "running" || session?.status === "checking") return "working";
  if (state.releases.length === 0) return session ? "asking" : null;
  return session || !state.roadmap.accepted ? "ready" : null;
}
