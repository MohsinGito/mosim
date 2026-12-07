import { openInDock } from "@/areas/game/start/dock";
import { rpc } from "@/data/core";

/**
 * Sends what the user says on board `key` (with what they point at) to the agent that belongs
 * to it: the design session, the release's board session (one starts when none is open) or the
 * session the board is part of. Another session's talk opens in the dock; a session's own board
 * already has its talk beside it.
 */
export async function sendToBoard(
  project: string,
  key: string,
  words: string,
  pointed: string[],
): Promise<void> {
  const { session } = await rpc("board.send", {
    project,
    board: key,
    pointed,
    ...(words.trim() ? { words: words.trim() } : {}),
  });
  if (session !== key) openInDock(project, session);
}
