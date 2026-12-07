import { Board } from "@/areas/releases/board";
import { useSessionBoard } from "@/data/project";
import { Skeleton } from "@/kit";
import { useDock } from "./store";

/** Where the board's items start out, in canvas units (it grows with what's put on it). */
const BOARD_W = 640;

/**
 * A session's board (`.mosim/boards/<id>/`), shown in the dock in place of its terminal: the same
 * board as every other, shared with this session's agent (what's typed on it is a reply in the
 * session). In and out of full screen, what's on it comes back into view.
 */
export function SessionBoard({ session }: { session: string }) {
  const board = useSessionBoard(session);
  const full = useDock((s) => s.full);
  if (!board) return <Skeleton lines={4} className="m-3" />;
  return (
    <Board
      boardKey={session}
      board={board}
      width={BOARD_W}
      label="Session board"
      liveOwner="session-board"
      refitOn={full}
    />
  );
}
