import { create } from "zustand";
import type { GameSession } from "./game";

/**
 * Clips being recorded from a shared game for Studio (doc 08), one per game at most. A clip
 * belongs to the tab it started in: it pauses while another tab (or no tab) shows the game and
 * picks up when its tab is back.
 */
export interface Recording {
  /** The file name it saves as (without extension). */
  name: string;
  /** The Play tab it was started in. */
  tab: string;
  /** Paused because its tab isn't showing. */
  away: boolean;
  /** Recorded time before the current stretch (ms). */
  done: number;
  /** When the current stretch started (unset while away). */
  since?: number;
}

interface CaptureState {
  rec: Partial<Record<GameSession, Recording>>;
  start: (session: GameSession, name: string, tab: string) => void;
  setAway: (session: GameSession, away: boolean) => void;
  end: (session: GameSession) => void;
}

export const useCapture = create<CaptureState>()((set) => ({
  rec: {},
  start: (session, name, tab) =>
    set((s) => ({
      rec: { ...s.rec, [session]: { name, tab, away: false, done: 0, since: Date.now() } },
    })),
  setAway: (session, away) =>
    set((s) => {
      const r = s.rec[session];
      if (!r || r.away === away) return s;
      const next: Recording = away
        ? { name: r.name, tab: r.tab, away, done: r.done + (r.since ? Date.now() - r.since : 0) }
        : { ...r, away, since: Date.now() };
      return { rec: { ...s.rec, [session]: next } };
    }),
  end: (session) =>
    set((s) => {
      const rec = { ...s.rec };
      delete rec[session];
      return { rec };
    }),
}));

/** How long a clip has recorded (ms). */
export function recorded(r: Recording, now = Date.now()): number {
  return r.done + (r.since ? now - r.since : 0);
}

/** `game-2026-11-24-19-55-06`: a capture's name from where it was taken and when. */
export function captureName(where: string, at = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${where}-${at.getFullYear()}-${p(at.getMonth() + 1)}-${p(at.getDate())}-${p(at.getHours())}-${p(at.getMinutes())}-${p(at.getSeconds())}`;
}
