import { create } from "zustand";
import type { Zoom } from "@/areas/play/GameFrame";

/**
 * Where the shared running games show (doc 05). A tab's Game view renders a slot; each game iframe
 * (`SharedGame`, one per link session) sits over whichever of its slots is active, so moving
 * between tabs never reloads it: same instance, same state. Play's Game view runs session `game`,
 * from its start or from a Scenario.
 */
export type GameSession = "game";

export interface GameSlot {
  el: HTMLElement;
  /** Which shared game shows here. */
  session: GameSession;
  /** The slot is on screen (its tab is open and showing the game). */
  active: boolean;
  zoom: Zoom;
  /** A node to outline (Play's selection). */
  selected: string | null;
  /** Fps / ms overlay. */
  stats: boolean;
  /** Load the game only while Play is on (Play's Game view); other slots load it at once. */
  waitForPlay?: boolean;
  /** A small slot (the plan board's live game): no zoom buttons, no dot grid. */
  bare?: boolean;
  /** When it last came on screen (set by the store): the newest active slot gets the game. */
  shownAt?: number | undefined;
}

interface GameState {
  slots: Record<string, GameSlot>;
  /** Bumped to reload a game. */
  nonce: Record<GameSession, number>;
  /**
   * The Scenario each game loads on (in its page's address), if any (none: its own start), and
   * what it starts with. A reload of any kind comes back on it.
   */
  on: Record<GameSession, string | null>;
  inputs: Record<GameSession, Record<string, unknown> | undefined>;
  setSlot: (owner: string, slot: GameSlot | null) => void;
  /** Loads the game fresh: on Scenario `on` (`null`: its start; left out: where it was). */
  reload: (session?: GameSession, on?: string | null, inputs?: Record<string, unknown>) => void;
}

export const useGame = create<GameState>()((set) => ({
  slots: {},
  nonce: { game: 0 },
  on: { game: null },
  inputs: { game: undefined },
  setSlot: (owner, slot) =>
    set((s) => {
      const slots = { ...s.slots };
      const was = s.slots[owner];
      if (slot)
        slots[owner] = {
          ...slot,
          shownAt: slot.active ? (was?.active ? was.shownAt : Date.now()) : undefined,
        };
      else delete slots[owner];
      return { slots };
    }),
  reload: (session = "game", on, inputs) =>
    set((s) => ({
      nonce: { ...s.nonce, [session]: s.nonce[session] + 1 },
      ...(on === undefined
        ? {}
        : { on: { ...s.on, [session]: on }, inputs: { ...s.inputs, [session]: inputs } }),
    })),
}));

/**
 * The slot a game shows in now, if any: the one that came on screen last (Play's Game view
 * kept open behind a board's live game doesn't take it back).
 */
export function activeSlot(
  slots: Record<string, GameSlot>,
  session: GameSession,
): GameSlot | undefined {
  let best: GameSlot | undefined;
  for (const s of Object.values(slots))
    if (s.session === session && s.active && (!best || (s.shownAt ?? 0) >= (best.shownAt ?? 0)))
      best = s;
  return best;
}
