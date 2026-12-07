import { AskBox } from "@/areas/shared/AskBox";
import { useBoard } from "./Canvas";
import { sendToBoard } from "./send";

/**
 * The board's ask, at the bottom: Mosim's one box, sending to the agent that belongs to the board
 * with what the user picked. Sending with no words asks it to look at the board.
 */
export function Say() {
  const { projectId, key, picks } = useBoard().plan;
  return (
    <AskBox
      className="max-w-[640px]"
      placeholder={picks.length > 0 ? "Tell the agent about what you picked" : "Tell anything"}
      onSend={(sent) => (projectId ? sendToBoard(projectId, key, sent.message, picks) : undefined)}
    />
  );
}
