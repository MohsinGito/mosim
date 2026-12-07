import { useState } from "react";
import { toast } from "sonner";
import { Board as BoardView, sendToBoard } from "@/areas/releases/board";
import { useBoardOf } from "@/data/project";
import type { Board } from "@/generated/Board";
import { Button, Skeleton } from "@/kit";
import { Sparkles } from "@/kit/icons";

/** Where the board's items start out, in canvas units (it grows with what's put on it). */
const BOARD_W = 960;

/**
 * One design part's pictures (`design:<doc>`, `.mosim/design/parts/<doc>/`): the same free
 * board as every other, shared with the design agent. Its doc is the truth; what the user
 * decides here the agent writes into it.
 */
export function PartBoard({ project, doc }: { project: string; doc: string }) {
  const key = `design:${doc}`;
  const board = useBoardOf(key);
  if (!board) return <Skeleton lines={6} className="p-8" />;
  return <Shown project={project} boardKey={key} board={board} />;
}

function Shown({ project, boardKey, board }: { project: string; boardKey: string; board: Board }) {
  const [busy, setBusy] = useState(false);
  const draw = () => {
    setBusy(true);
    sendToBoard(project, boardKey, "Draw this part from its doc, so I can see it.", [])
      .catch((e: Error) => toast.error(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
      <BoardView
        boardKey={boardKey}
        board={board}
        width={BOARD_W}
        label="Part board"
        liveOwner="part-board"
      />
      {board.items.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <div className="pointer-events-auto grid max-w-[40ch] justify-items-center gap-3 text-center">
            <p className="text-sm text-muted">
              Drop pictures, clips or sounds here, or let the agent draw this part from its doc.
            </p>
            <Button variant="iris" icon={Sparkles} loading={busy} onClick={draw}>
              Draw this part
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
