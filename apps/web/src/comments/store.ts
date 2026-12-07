import { create } from "zustand";
import { useApp } from "@/stores/app";
import type { Comment } from "./model";

/** A comment typed at a session's prompt, until that message goes or its tag is deleted. */
export interface Open extends Comment {
  project: string;
  session: string;
  /** Its number in the session: `[Comment n]`. */
  n: number;
  /** The session's prompt count when it was typed: one more and it went with that message. */
  prompts: number;
  /** Its turn count then: a CLI with no prompt hook only counts turns. */
  turns: number;
  /** The CLI has no prompt hook: its words were typed with the tag. */
  typed: boolean;
  /** Its tag has shown on the terminal's screen. */
  seen: boolean;
  /** Looks in a row that didn't find its tag (two and it was deleted there). */
  missing: number;
}

interface CommentsState {
  /** Comment mode: a box drawn on a view that takes comments leaves one. */
  on: boolean;
  setOn: (on: boolean) => void;
  /** Comments written, waiting for the dock to hand them to its agent. */
  queue: Comment[];
  /** Adds a comment and opens the dock, which sends it to its agent. */
  add: (comment: Omit<Comment, "id">) => string;
  /** Takes the waiting comments (the dock, as it sends them). */
  take: () => Comment[];
  /** Comments at a prompt now, by id. */
  open: Record<string, Open>;
  /** The last comment number per session. */
  counts: Record<string, number>;
  /** The next number in a session. */
  next: (session: string) => number;
  put: (c: Open) => void;
  patch: (id: string, change: Partial<Open>) => void;
  drop: (id: string) => void;
}

let seq = 0;

export const useComments = create<CommentsState>()((set, get) => ({
  on: false,
  setOn: (on) => set({ on }),
  queue: [],
  add: (comment) => {
    const id = `c${++seq}`;
    set((s) => ({ queue: [...s.queue, { ...comment, id }] }));
    useApp.getState().toggleDock(true);
    return id;
  },
  take: () => {
    const taken = get().queue;
    if (taken.length) set({ queue: [] });
    return taken;
  },
  open: {},
  counts: {},
  next: (session) => {
    const n = (get().counts[session] ?? 0) + 1;
    set((s) => ({ counts: { ...s.counts, [session]: n } }));
    return n;
  },
  put: (c) => set((s) => ({ open: { ...s.open, [c.id]: c } })),
  patch: (id, change) =>
    set((s) => {
      const c = s.open[id];
      return c ? { open: { ...s.open, [id]: { ...c, ...change } } } : s;
    }),
  drop: (id) =>
    set((s) => {
      const { [id]: _gone, ...rest } = s.open;
      return { open: rest };
    }),
}));
