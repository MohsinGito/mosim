import { useState } from "react";
import { useContent, useDirection } from "@/data/project";
import { Dialog, SearchInput } from "@/kit";
import { CARDS } from ".";

/** What each kind of card can show: content kinds by ref prefix, and recipes. */
const SHOWS: Record<string, { kinds: string[]; recipes: boolean }> = {
  show: { kinds: ["moment", "scenario", "ui", "actor", "scene"], recipes: false },
  steps: { kinds: ["moment"], recipes: true },
  made: { kinds: [], recipes: true },
};

/** Most choices listed at once; the search narrows them. */
const MAX = 60;

/** Asks what a new card is about, from the game's moments, screens, scenarios and recipes. */
export function AddCard({
  card,
  onClose,
  onPick,
}: {
  card: string | null;
  onClose: () => void;
  onPick: (card: string, of: string) => void;
}) {
  const content = useContent();
  const direction = useDirection();
  const [query, setQuery] = useState("");
  const shows = card ? SHOWS[card] : undefined;
  const find = query.trim().toLowerCase();
  const choices = [
    ...(shows?.recipes
      ? (direction?.recipes ?? []).map((r) => ({
          ref: `recipe:${r.info.key}`,
          label: r.info.recipe.name,
          kind: "Recipe",
        }))
      : []),
    ...(content ?? [])
      .filter((i) => shows?.kinds.includes(i.kind))
      .map((i) => ({ ref: i.ref, label: i.title ?? i.id, kind: i.kind })),
  ]
    .filter((c) => !find || `${c.label} ${c.ref}`.toLowerCase().includes(find))
    .slice(0, MAX);
  return (
    <Dialog
      open={card !== null}
      onOpenChange={(o) => !o && onClose()}
      title={`${CARDS[card ?? ""]?.label ?? "Card"} of…`}
    >
      <div className="grid gap-2 p-3">
        <SearchInput value={query} onChange={setQuery} placeholder="Find what it shows" />
        {choices.length === 0 ? (
          <p className="px-1 py-2 text-sm text-faint">Nothing it can show yet.</p>
        ) : (
          <div className="grid max-h-[50vh] gap-px overflow-auto">
            {choices.map((c) => (
              <button
                key={c.ref}
                type="button"
                className="flex items-center gap-2 rounded-[var(--radius-control)] px-2 py-1.5 text-left text-sm hover:bg-surface-3"
                onClick={() => {
                  if (card) onPick(card, c.ref);
                  onClose();
                }}
              >
                <span className="min-w-0 flex-1 truncate text-fg">{c.label}</span>
                <span className="shrink-0 text-xs text-faint capitalize">{c.kind}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </Dialog>
  );
}
