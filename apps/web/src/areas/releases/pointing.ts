import { create } from "zustand";
import type { BoardItem } from "@/generated/BoardItem";
import type { Pointing } from "@/generated/Pointing";

/**
 * What the user has picked on each board, kept outside the board so it lasts while the board is
 * off screen (a session's board flips back to its terminal so they can type). The board picked on
 * last is what the user points at as they talk: Mosim adds it to the "where you are" line the
 * agent gets with their next message (a session's board: that session's agent only).
 */
interface PointingState {
  /** Board key → picked item ids. */
  picks: Record<string, string[]>;
  /** What the user points at now: the board picked on last, while it has picks. */
  pointing: Pointing | null;
  set: (key: string, dir: string, ids: string[], items: BoardItem[]) => void;
  /** Forgets a board's picks (its board went away). */
  drop: (key: string) => void;
}

/** Most characters an item's name keeps in the line. */
const NAME_MAX = 40;

/** A few words that name an item for the agent: its title, else the start of its words. */
export function itemName(item: BoardItem | undefined): string {
  const words = (item?.title?.trim() || item?.text || "").replace(/\s+/g, " ").trim();
  if (words.length <= NAME_MAX) return words;
  return `${words.slice(0, NAME_MAX).trimEnd()}…`;
}

export const usePointing = create<PointingState>((set) => ({
  picks: {},
  pointing: null,
  set: (key, dir, ids, items) =>
    set((s) => {
      const picks = { ...s.picks, [key]: ids };
      if (ids.length === 0) return { picks, pointing: s.pointing?.key === key ? null : s.pointing };
      const byId = new Map(items.map((i) => [i.id, i]));
      return {
        picks,
        pointing: {
          key,
          dir,
          items: ids.map((id) => ({ id, label: itemName(byId.get(id)) })),
        },
      };
    }),
  drop: (key) =>
    set((s) => {
      const { [key]: _gone, ...picks } = s.picks;
      return { picks, pointing: s.pointing?.key === key ? null : s.pointing };
    }),
}));
