import { useState } from "react";
import { toast } from "sonner";
import { Board } from "@/areas/releases/board";
import { rpc } from "@/data/core";
import { useDesign, useProjectId } from "@/data/project";
import type { DesignState } from "@/generated/DesignState";
import { Button, Skeleton } from "@/kit";
import { Check, FileText, Sparkles } from "@/kit/icons";
import { plural } from "@/lib/utils";
import { openInDock } from "../game/start/dock";
import { boardDrawing } from "../game/start/model";
import { DesignTop } from "./DesignArea";

/** Where the board's items start out, in canvas units (it grows with what's put on it). */
const BOARD_W = 960;

/** The design board's key (`board::DESIGN`). */
const KEY = "design";

/**
 * The game board (`#/design/board`): the game drawn on the same free board as a release's plan
 * board and a session's board. One button in the header follows where it stands: Draw my game,
 * This is my game (the docs and Directions are written from it), or Update the docs after changes.
 */
export function DesignBoardView() {
  const design = useDesign();
  return (
    <>
      <DesignTop actions={design ? <DesignButton design={design} /> : null} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {design ? <DesignBoard design={design} /> : <Skeleton lines={6} className="p-8" />}
      </div>
    </>
  );
}

const running = (s?: string) => s === "running" || s === "checking";

/** The header's one button, as the board stands. */
function DesignButton({ design }: { design: DesignState }) {
  const project = useProjectId();
  const [busy, setBusy] = useState(false);
  const start = async (job: "board" | "docs") => {
    if (!project) return;
    setBusy(true);
    try {
      const state = await rpc("design.start", { project, job });
      const session = (job === "board" ? state.boardJob : state.docsJob)?.session;
      if (session) openInDock(project, session);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  if (boardDrawing(design) || running(design.docsJob?.status)) return null;
  if (design.board.items.length === 0)
    return (
      <Button
        size="sm"
        variant="iris"
        icon={Sparkles}
        loading={busy}
        onClick={() => void start("board")}
      >
        Draw my game
      </Button>
    );
  if (!design.approved)
    return (
      <Button
        size="sm"
        variant="primary"
        icon={Check}
        loading={busy}
        onClick={() => void start("docs")}
      >
        This is my game
      </Button>
    );
  if (design.changes > 0)
    return (
      <Button size="sm" icon={FileText} loading={busy} onClick={() => void start("docs")}>
        Update the docs · {plural(design.changes, "change")}
      </Button>
    );
  return null;
}

/** The board itself, shared with the board session's agent. */
function DesignBoard({ design }: { design: DesignState }) {
  return (
    <Board
      boardKey={KEY}
      board={design.board}
      width={BOARD_W}
      label="Design board"
      liveOwner="design-board"
    />
  );
}
