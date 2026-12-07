import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { Job } from "@/areas/shared/JobDialog";
import type { SessionRecord } from "@/generated/SessionRecord";

/**
 * What the dock remembers about one message it sent into a session: what was typed (the agent
 * got more), the turn it started (Undo puts back that turn's changes and later), and the Tune
 * card's knobs. Everything else (what the agent did, the replies) is the session's own record.
 */
export interface Ask {
  session: string;
  turn: number;
  /** When it was sent: it matches the session's message for it. */
  at: number;
  /** What was typed, as shown (dropped files as `@name`). */
  text: string;
  /** What the agent got, when it differs (for Try again). */
  sent?: string;
  chips: string[];
  /** Items `@`-mentioned in the text (`task:shop`): the agent is told what each is. */
  mentions?: string[];
  section: string;
  job: string;
  /** Configs (doc 18): every knob's value when the ask started, for the Tune card. */
  configBefore?: Record<string, unknown>;
  kept?: boolean;
  undone?: boolean;
}

/** A picked job and the area it was picked in (it only applies there). */
export type Preset = Job & { area: string };

/** A Studio work handed to an agent: shown under its terminal. */
export interface Attached {
  name: string;
  kind: "picture" | "edit" | "playable" | "sound";
  /** What opens it in Studio (a picture's image, an edit's or playable's id); none for sound. */
  path?: string;
  /** Its folder, project-relative, ending in `/`. */
  folder?: string;
}

/**
 * A Make card clicked in Studio: the dock puts an agent on it (the new one shown, if it hasn't
 * been talked to yet), types `prompt` at its prompt for the user to finish, and shows `work`.
 */
export interface StudioAsk {
  title: string;
  prompt: string;
  work: Attached;
}

interface DockState {
  draft: string;
  setDraft: (draft: string) => void;
  /**
   * A job a button picked (Balance this, Interview me): the next ask runs it, with the job's task
   * before what the user typed. Not kept across reloads.
   */
  preset: Preset | null;
  setPreset: (preset: Preset | null) => void;
  /**
   * Words a button puts at the shown agent's prompt for the user to finish (`@scenario:boss `):
   * typed, never sent. Not kept across reloads.
   */
  typeAt: string | null;
  setTypeAt: (text: string | null) => void;
  /** A Make card's work waiting for an agent. Not kept across reloads. */
  studioAsk: StudioAsk | null;
  setStudioAsk: (ask: StudioAsk | null) => void;
  /** The Studio work each session was given, by session id. */
  attached: Record<string, Attached>;
  attach: (session: string, work: Attached) => void;
  /**
   * The chat shown over the place's own (the chat the dock was on before the place changed, a
   * session a button started, one picked from the list). `seen` is the place it was shown over.
   * Not kept across reloads.
   */
  pinned: string | null;
  seen: string | null;
  pin: (pinned: string | null, seen: string) => void;
  /** Shows a chat over the place's own (Ask Mosim opens on it). */
  show: (chat: string) => void;
  /** Sessions the dock put in a chat; the records' `item` and `task` find the rest. */
  links: Record<string, { session: string; at: number }>;
  link: (chat: string, session: string) => void;
  /** A chat's New chat: its sessions from before then aren't its own any more. */
  fresh: Record<string, number>;
  newChat: (chat: string) => void;
  asks: Ask[];
  addAsk: (ask: Ask) => void;
  updateAsk: (session: string, turn: number, patch: Partial<Ask>) => void;
  /** When a message last went into each session: the list puts it on top. */
  opened: Record<string, number>;
  open: (session: string) => void;
  /** Drops what the dock kept about a removed session. */
  forget: (session: string) => void;
  /** The dock shows the agent's board (full screen, its terminal on the right), whichever
   * session is picked. Not kept across reloads. */
  board: boolean;
  showBoard: (on: boolean) => void;
  /** The dock fills the window, over the area. Not kept across reloads. */
  full: boolean;
  setFull: (full: boolean) => void;
  /** Sections of a chat opened by hand (`session:agents`), so they stay open. Not kept across reloads. */
  unfolded: Record<string, boolean>;
  setUnfolded: (key: string, open: boolean) => void;
}

const MAX_ASKS = 200;
/** A session just started may not be in the list yet. */
export const FRESH_MS = 60_000;

/** The chat key for an item: the ref without its state (`ui:shop@long` → `ui:shop`). */
export function chatKey(project: string | null, ref: string | undefined, area: string): string {
  return `${project ?? "-"}|${ref ? ref.split("@")[0] : `area:${area}`}`;
}

/** The ref in a chat key (`proj|task:t1` → `task:t1`). */
const refOf = (chat: string) => chat.slice(chat.indexOf("|") + 1);

/** Whether a record belongs to a chat (by its task, its item, or the plan it runs). */
function inChat(chat: string, ref: string, r: SessionRecord): boolean {
  if (r.item === chat) return true;
  const [kind, id] = [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)];
  if (kind === "task") return r.task === id;
  if (kind === "release") return r.section === "release" && r.job === "plan" && r.item === id;
  if (ref === "area:game.roadmap") return r.section === "game" && r.job === "roadmap";
  return false;
}

/**
 * The session a chat shows: the newest one in it since its New chat. `record` is missing for a
 * session started a moment ago that isn't in the list yet.
 */
export function chatSession(
  chat: string,
  sessions: readonly SessionRecord[] | undefined,
  links: DockState["links"],
  fresh: DockState["fresh"],
  now = Date.now(),
): { id: string; record: SessionRecord | undefined } | undefined {
  const all = sessions ?? [];
  const byId = (id: string) => all.find((r) => r.id === id && !r.removed);
  const follow = (r: SessionRecord) => ({ id: r.id, record: r });
  const ref = refOf(chat);
  if (ref.startsWith("session:")) {
    const id = ref.slice(8);
    const r = byId(id);
    // Not in the list yet: just started. In it but removed: gone.
    return r ? follow(r) : all.some((x) => x.id === id) ? undefined : { id, record: undefined };
  }
  const since = fresh[chat] ?? 0;
  const link = links[chat];
  const newest = all
    .filter(
      (r) => !r.removed && r.started >= since && (inChat(chat, ref, r) || r.id === link?.session),
    )
    .sort((a, b) => b.started - a.started)[0];
  if (newest) return follow(newest);
  // Started from the dock a moment ago; the list catches up.
  if (
    link &&
    link.at >= since &&
    now - link.at < FRESH_MS &&
    !all.some((r) => r.id === link.session)
  )
    return { id: link.session, record: undefined };
  return undefined;
}

export const useDock = create<DockState>()(
  persist(
    (set) => ({
      draft: "",
      setDraft: (draft) => set({ draft }),
      preset: null,
      setPreset: (preset) => set({ preset }),
      studioAsk: null,
      setStudioAsk: (studioAsk) => set({ studioAsk }),
      typeAt: null,
      setTypeAt: (typeAt) => set({ typeAt }),
      attached: {},
      attach: (session, work) => set((s) => ({ attached: { ...s.attached, [session]: work } })),
      pinned: null,
      seen: null,
      pin: (pinned, seen) => set({ pinned, seen }),
      show: (chat) => set((s) => (chat === s.seen ? { pinned: null } : { pinned: chat })),
      links: {},
      link: (chat, session) =>
        set((s) => ({ links: { ...s.links, [chat]: { session, at: Date.now() } } })),
      fresh: {},
      newChat: (chat) =>
        set((s) => {
          const links = { ...s.links };
          delete links[chat];
          return { fresh: { ...s.fresh, [chat]: Date.now() }, links };
        }),
      asks: [],
      addAsk: (ask) => set((s) => ({ asks: [...s.asks, ask].slice(-MAX_ASKS) })),
      updateAsk: (session, turn, patch) =>
        set((s) => ({
          asks: s.asks.map((a) =>
            a.session === session && a.turn === turn ? { ...a, ...patch } : a,
          ),
        })),
      opened: {},
      open: (session) => set((s) => ({ opened: { ...s.opened, [session]: Date.now() } })),
      board: false,
      showBoard: (board) => set({ board }),
      full: false,
      setFull: (full) => set({ full }),
      unfolded: {},
      setUnfolded: (key, open) => set((s) => ({ unfolded: { ...s.unfolded, [key]: open } })),
      forget: (session) =>
        set((s) => ({
          asks: s.asks.filter((a) => a.session !== session),
          attached: Object.fromEntries(Object.entries(s.attached).filter(([id]) => id !== session)),
          opened: Object.fromEntries(Object.entries(s.opened).filter(([id]) => id !== session)),
          links: Object.fromEntries(
            Object.entries(s.links).filter(([, l]) => l.session !== session),
          ),
        })),
    }),
    {
      name: "mosim.dock",
      // 2: chats are sessions (the dock no longer keeps its own copy of the conversation).
      version: 2,
      migrate: () => ({ links: {}, fresh: {}, asks: [], opened: {}, attached: {} }),
      partialize: (s) => ({
        links: s.links,
        fresh: s.fresh,
        asks: s.asks,
        opened: s.opened,
        attached: s.attached,
      }),
    },
  ),
);
