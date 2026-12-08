import { useEffect, useRef } from "react";
import { AskBox, type AskBoxHandle } from "@/areas/shared/AskBox";
import { useBoard } from "./Canvas";
import { sendToBoard } from "./send";
import { useUi } from "./state";

/**
 * The board's ask, at the bottom: Mosim's one box, sending to the agent that belongs to the board
 * with what the user picked. Sending with no words asks it to look at the board. When they
 * picked one panel of a storyboard (or one option of a compare) to talk about, the words are
 * about that panel.
 */
export function Say() {
  const { plan } = useBoard();
  const { projectId, key, picks } = plan;
  const part = useUi(plan, (s) => s.part);
  const box = useRef<AskBoxHandle>(null);
  const about = part && picks.includes(part.id) ? part : null;
  const kind = about
    ? plan.board.items.find((i) => i.id === about.id)?.type === "compare"
      ? "option"
      : "panel"
    : "";

  // Picking a panel to talk about puts the words there.
  useEffect(() => {
    if (part) box.current?.focus();
  }, [part]);
  // Picking something else ends talking about the panel.
  useEffect(() => {
    if (part && !picks.includes(part.id)) plan.ui.setState({ part: null });
  }, [part, picks, plan.ui]);

  return (
    <AskBox
      ref={box}
      className="max-w-[640px]"
      chip={about ? `${kind} ${about.n}` : undefined}
      placeholder={
        about
          ? `What should change in ${kind} ${about.n}?`
          : picks.length > 0
            ? "Tell the agent about what you picked"
            : "Tell anything"
      }
      onSend={(sent) => {
        if (!projectId) return undefined;
        const pointed = picks.map((id) => (about && id === about.id ? `${id}#${about.n}` : id));
        plan.ui.setState({ part: null });
        return sendToBoard(projectId, key, sent.message, pointed);
      }}
    />
  );
}
