import type { ComponentType } from "react";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { BoardItem } from "@/generated/BoardItem";
import type { CardView } from "@/generated/CardView";
import { Skeleton } from "@/kit";
import { Made } from "./Made";
import { Show } from "./Show";
import { Steps } from "./Steps";

/**
 * Card kinds (plan `board-cards.md`): one entry each, the same list as the engine's
 * `board::cards::all` (sizes in `CARD_SIZE`). A card draws what `board.card` read from its `of`
 * just now, so it always shows the file as it is.
 */
export const CARDS: Record<string, { label: string; Draw: ComponentType<{ view: CardView }> }> = {
  show: { label: "Show", Draw: Show },
  steps: { label: "Steps", Draw: Steps },
  made: { label: "How it's made", Draw: Made },
};

/** A card on the board: its kind's drawing of what it shows. */
export function CardBody({ item }: { item: BoardItem }) {
  const project = useProjectId();
  const kind = CARDS[item.card ?? ""];
  const view = useRpc(
    "board.card",
    project && item.card && item.of
      ? { project, card: item.card, of: item.of, ...(item.beside ? { beside: item.beside } : {}) }
      : null,
  );
  return (
    <div className="flex size-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-raised">
      <div className="flex h-8 shrink-0 items-center gap-2 border-b border-line px-3 text-xs">
        <span className="font-semibold text-fg">{kind?.label ?? "Card"}</span>
        <span className="min-w-0 truncate text-faint">{view.data?.title ?? item.of}</span>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {!kind ? (
          <Problem text={`There's no "${item.card ?? ""}" card.`} />
        ) : view.data?.problem ? (
          <Problem text={view.data.problem} />
        ) : view.error ? (
          <Problem text={view.error.message} />
        ) : view.data ? (
          <kind.Draw view={view.data} />
        ) : (
          <Skeleton lines={3} className="p-3" />
        )}
      </div>
    </div>
  );
}

function Problem({ text }: { text: string }) {
  return <p className="p-3 text-sm text-faint">{text}</p>;
}
