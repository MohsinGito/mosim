import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { IntakeState } from "@/generated/IntakeState";
import { Button, EmptyState } from "@/kit";
import { ArrowRight, Copy, MessageSquare } from "@/kit/icons";
import { openInDock } from "./dock";
import { References } from "./Study";

/**
 * The copy path's step: one agent copies the game the user brought in as ours (its code, and what
 * Mosim knew about it) and sets Mosim up for it, so Scene, Play, the docs and Design show it.
 * It stands in for the study and Design. The user answers and steers it in Ask Mosim.
 */
export function CopyStep({ intake, onProceed }: { intake: IntakeState; onProceed: () => void }) {
  const project = useProjectId();
  const copy = intake.copy;
  const [busy, setBusy] = useState(false);
  const complete = copy?.status === "done";
  // Moves on to Design when the copy finishes while it is open here, not on every visit after.
  const was = useRef(complete);
  useEffect(() => {
    if (complete && !was.current) onProceed();
    was.current = complete;
  }, [complete, onProceed]);
  const start = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await rpc("intake.copy", { project });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid h-full min-h-0 grid-cols-[320px_minmax(0,1fr)]">
      <aside className="flex min-h-0 flex-col gap-4 overflow-auto border-r border-line p-3">
        <References intake={intake} />
        {complete ? (
          <Button variant="primary" icon={ArrowRight} onClick={onProceed}>
            Go to Design
          </Button>
        ) : null}
      </aside>
      <div className="flex min-h-0 flex-col">
        {copy ? (
          <EmptyState
            art="compass"
            title={complete ? "Your game is set up" : "Making it yours"}
            action={
              <Button
                variant="iris"
                icon={MessageSquare}
                onClick={() => openInDock(project, copy.session)}
              >
                Open in Ask Agent
              </Button>
            }
          >
            {complete
              ? "The game is copied in under your name and Mosim is set up for it: it opens in Scene and Play, and its docs, plan and content are in Mosim."
              : "It copies the game in under your name and sets Mosim up for it, so it opens in Scene and Play and its docs, plan and content show here. Answer it in Ask Agent; its terminal is in Agents."}
          </EmptyState>
        ) : (
          <EmptyState
            art="compass"
            title="Make it ours"
            action={
              <Button variant="iris" icon={Copy} loading={busy} onClick={start}>
                Start copying
              </Button>
            }
          >
            One agent copies the game you brought in as yours: its code, numbers and content, and
            its docs and plan when Mosim knew it. Then you change or reskin it.
          </EmptyState>
        )}
      </div>
    </div>
  );
}
