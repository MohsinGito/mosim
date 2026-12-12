import { useCallback, useEffect, useMemo, useReducer, useRef } from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { Board } from "@/generated/Board";
import type { BoardItem } from "@/generated/BoardItem";
import * as H from "@/lib/history";
import {
  type BoardLayout,
  boardLayout,
  dropAt,
  groupAround,
  type Ink,
  itemSize,
  type Mark,
  marksSvg,
  membersOf,
  newItemId,
  type PlacedItem,
  type Point,
} from "../plan";
import { usePointing } from "../pointing";
import { type Side, shownBoxes } from "./geometry";
import { applyPatch, diffItems, type Op, outsideChanges, pinLoose, withPinned } from "./sync";

export type PlanTool =
  | "select"
  | "hand"
  | "note"
  | "text"
  | "draw"
  | "box"
  | "arrow"
  | "group"
  | "eraser";

/** Note colours as tokens (`color` in the item file). */
export const NOTE_TONE: Record<string, string> = {
  yellow: "var(--note-yellow)",
  pink: "var(--note-pink)",
  blue: "var(--note-blue)",
  green: "var(--note-green)",
};
export const NOTE_COLORS = Object.keys(NOTE_TONE);

/** Line widths for drawing, boxes and arrows. */
export const WIDTHS = [2, 3.5, 6] as const;

/** A drawing joins the board once the pen has rested this long. */
const PEN_REST_MS = 1200;
/** After the files take a change, how long the user's version still wins over what's read back. */
const SETTLE_MS = 1000;
/** The longest side a picture gets on the board, in canvas units. */
const PICTURE_MAX = 480;

/** No picks (one array, so the store's empty value never changes). */
const NONE: string[] = [];

/** A file on its way to the board: shown at once from the user's own copy. */
export interface Upload {
  id: string;
  type: "image" | "clip" | "voice" | "sketch";
  at: Point;
  size: [number, number];
}

/** What's going on on the board right now, apart from its items (which are the undo history). */
export interface BoardUi {
  tool: PlanTool;
  /** The tool stays on after it's used (otherwise Note, Text, Arrow and Group go back to Select). */
  locked: boolean;
  ink: Ink;
  width: number;
  noteColor: string;
  editing: string | null;
  draft: BoardItem | null;
  marks: Mark[];
  live: boolean;
  space: boolean;
  /** Items shown where a gesture has them (moved, resized), until it ends. */
  preview: Record<string, BoardItem> | null;
  /** Which gesture runs, so bars and handles step aside. */
  gesture: "move" | "resize" | null;
  /** An arrow being pulled out of an item's side. */
  link: { from: string; side: Side; a: Point; b: Point; target: string | null } | null;
  hover: string | null;
  /** Items the eraser has touched this stroke (taken off when it lifts). */
  erasing: string[];
  /** The box being dragged out on the empty canvas to pick with, in canvas units. */
  lasso: { a: Point; b: Point } | null;
  /** Each item's drawn size, when its words make it bigger than its box. */
  measured: Record<string, [number, number]>;
  /** The user's own copies of files just put on the board: blob URLs, and drawings' SVG. */
  local: Record<string, { url?: string; svg?: string }>;
  uploads: Upload[];
  /** One panel or option the user is talking about (`n` from 1): their words go to the agent about it. */
  part: { id: string; n: number } | null;
  /** The storyboard playing, full size. */
  playing: string | null;
  /** Presenting: which frame shows, full screen. */
  present: number | null;
}

function newUi(): StoreApi<BoardUi> {
  return createStore<BoardUi>(() => ({
    tool: "select",
    locked: false,
    ink: "fg",
    width: WIDTHS[1],
    noteColor: "yellow",
    editing: null,
    draft: null,
    marks: [],
    live: false,
    space: false,
    preview: null,
    gesture: null,
    link: null,
    hover: null,
    erasing: [],
    lasso: null,
    measured: {},
    local: {},
    uploads: [],
    part: null,
    playing: null,
    present: null,
  }));
}

/** Reads a piece of a board's UI state, re-rendering only when it changes. */
export function useUi<T>(plan: PlanBoardState, pick: (s: BoardUi) => T): T {
  return useStore(plan.ui, pick);
}

/**
 * A board: its items as the present of the central undo history (`lib/history`), what's picked,
 * and the actions the canvas, its layers and the tools use. Every change is one undo step, and
 * the files follow the present in order, so nothing snaps back while a write is on its way. What
 * an agent changes on the files goes into every undo state, so undo only takes back the user's
 * own steps.
 *
 * `target` is the board: its key (a release id for its plan board, a session id for that
 * session's board) and what its files hold now. `viewCenter` is the canvas point in the middle of
 * what the user sees.
 */
export function usePlanBoard(
  target: { key: string; board: Board },
  flowWidth: number,
  viewCenter: () => Point,
) {
  const projectId = useProjectId();
  const { key, board } = target;
  const [, bump] = useReducer((n: number) => n + 1, 0);

  // One UI store and one history per board.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new store for each board
  const ui = useMemo(() => newUi(), [key]);
  const hist = useRef<{ key: string; h: H.History<BoardItem[]> }>({
    key,
    h: H.initial(board.items),
  });
  if (hist.current.key !== key) hist.current = { key, h: H.initial(board.items) };
  const files = useRef(new Map(board.items.map((i) => [i.id, i])));
  const fileBoard = useRef(board);
  fileBoard.current = board;
  const pending = useRef(new Map<string, number>());
  const settled = useRef(new Map<string, number>());
  /** Items whose last change didn't reach the files: there, the files win. */
  const failed = useRef(new Set<string>());
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const projectRef = useRef(projectId);
  projectRef.current = projectId;
  const viewCenterRef = useRef(viewCenter);
  viewCenterRef.current = viewCenter;
  const flowWidthRef = useRef(flowWidth);
  flowWidthRef.current = flowWidth;
  const penRest = useRef<number | undefined>(undefined);

  const present = hist.current.h.present;
  const shown: Board = useMemo(() => ({ ...board, items: present }), [board, present]);
  const layout = useMemo(() => boardLayout(shown, flowWidth), [shown, flowWidth]);
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  // ── the files follow the present ──

  const busy = useCallback((id: string) => {
    if ((pending.current.get(id) ?? 0) > 0) return true;
    return Date.now() - (settled.current.get(id) ?? 0) < SETTLE_MS;
  }, []);

  /** Takes what changed on the files from someone else into every undo state. */
  const reconcile = useCallback(() => {
    const now = fileBoard.current.items;
    const patch = outsideChanges(now, hist.current.h.present, files.current, busy, (id) =>
      failed.current.has(id),
    );
    // What the files say now is the base for the next read (items still on their way wait).
    const ids = new Set(now.map((i) => i.id));
    for (const item of now) if (!busy(item.id)) files.current.set(item.id, item);
    for (const id of [...files.current.keys()])
      if (!ids.has(id) && !busy(id)) files.current.delete(id);
    if (patch.size === 0) return;
    hist.current.h = H.rebase(hist.current.h, (s) => applyPatch(s, patch));
    bump();
  }, [busy]);

  // A new read of the files.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs for each new read of the files
  useEffect(() => reconcile(), [board, reconcile]);

  const send = useCallback(
    (ops: Op[]) => {
      const project = projectRef.current;
      if (!project || ops.length === 0) return;
      const ids = { project, board: key };
      for (const op of ops) {
        const id = op.kind === "write" ? op.item.id : op.id;
        pending.current.set(id, (pending.current.get(id) ?? 0) + 1);
        queue.current = queue.current
          .then((): Promise<unknown> => {
            if (op.kind === "write") return rpc("board.write", { ...ids, item: op.item });
            if (op.kind === "delete") return rpc("board.delete", { ...ids, id: op.id });
            return rpc("board.move", { ...ids, id: op.id, ...(op.at ? { at: op.at } : {}) });
          })
          .then(() => failed.current.delete(id))
          .catch((e: Error) => {
            failed.current.add(id);
            toast.error(e.message);
          })
          .finally(() => {
            pending.current.set(id, (pending.current.get(id) ?? 1) - 1);
            settled.current.set(id, Date.now());
            // Once it's settled, what the files say about it counts again.
            window.setTimeout(reconcile, SETTLE_MS + 20);
          });
      }
    },
    [key, reconcile],
  );

  /** Makes `next` the present: one undo step (or joined to the last with the same `merge`). */
  const commit = useCallback(
    (next: BoardItem[] | ((items: BoardItem[]) => BoardItem[]), merge?: string) => {
      const before = hist.current.h.present;
      const changed = typeof next === "function" ? next(before) : next;
      if (changed === before) return;
      const shownAt = new Map(
        layoutRef.current.items.map((p): [string, [number, number]] => [
          p.item.id,
          [Math.round(p.x), Math.round(p.y)],
        ]),
      );
      const after = pinLoose(before, changed, shownAt);
      hist.current.h = H.record(hist.current.h, after, merge ? { merge } : {});
      send(diffItems(before, after));
      bump();
    },
    [send],
  );

  const step = useCallback(
    (how: typeof H.undo) => {
      const before = hist.current.h.present;
      hist.current.h = how(hist.current.h);
      const after = hist.current.h.present;
      if (after === before) return;
      send(diffItems(before, after));
      // Picks and edits of items that went away go with them.
      const ids = new Set(after.map((i) => i.id));
      const s = ui.getState();
      if (s.editing && !ids.has(s.editing)) ui.setState({ editing: null });
      bump();
    },
    [send, ui],
  );

  // ── picks ──

  // What's picked lives in the pointing store: it's what the user points at as they talk.
  const picks = usePointing((s) => s.picks[key]) ?? NONE;
  const setPicks = useCallback(
    (ids: string[]) =>
      usePointing.getState().set(key, fileBoard.current.dir, ids, hist.current.h.present),
    [key],
  );

  // Picks follow the board: gone items drop out, and renamed ones are said with their new words.
  useEffect(() => {
    const st = usePointing.getState();
    const now = st.picks[key] ?? [];
    if (now.length === 0) return;
    const kept = now.filter((id) => present.some((i) => i.id === id));
    if (kept.length !== now.length || st.pointing?.key === key) setPicks(kept);
  }, [present, key, setPicks]);
  // A board forgets them when it leaves the screen; only a session's (its key is the session's
  // id, `s…`) keeps them while the dock shows its terminal.
  useEffect(
    () => () => {
      if (!key.startsWith("s")) usePointing.getState().drop(key);
    },
    [key],
  );
  // The user's own copies of files go when the board does.
  useEffect(
    () => () => {
      for (const l of Object.values(ui.getState().local)) if (l.url) URL.revokeObjectURL(l.url);
      window.clearTimeout(penRest.current);
    },
    [ui],
  );

  // ── actions (stable: they read the latest state from refs) ──

  const act = useMemo(() => {
    const items = () => hist.current.h.present;
    const find = (id: string) => items().find((i) => i.id === id);
    const pickNow = () => usePointing.getState().picks[key] ?? NONE;
    const setPicked = (id: string | null) => setPicks(id ? [id] : []);

    /** Adds an item, or puts a changed one in its place. */
    const write = (item: BoardItem, merge?: string) =>
      commit((list) => {
        const i = list.findIndex((x) => x.id === item.id);
        if (i < 0) return [...list, item];
        const out = list.slice();
        out[i] = item;
        return out;
      }, merge);

    /** Takes items off, with the arrows and questions pinned to them: one step. */
    const remove = (ids: readonly string[]) => {
      if (ids.length === 0) return;
      const gone = withPinned(items(), ids);
      setPicks(pickNow().filter((id) => !gone.has(id)));
      commit((list) => list.filter((i) => !gone.has(i.id)));
    };

    /** Saves a file and puts it on the board as a new item; it shows at once, from its own copy. */
    const addFile = async (opts: {
      type: "image" | "clip" | "voice" | "sketch";
      blob: Blob;
      ext: string;
      at?: Point;
      size?: [number, number];
      title?: string;
      svg?: string;
    }): Promise<string | null> => {
      const project = projectRef.current;
      if (!project) return null;
      const id = newItemId(opts.type === "image" && opts.title ? "grab" : opts.type);
      // A picture keeps its own shape: its size, scaled down to fit the board.
      const size = opts.size ?? (opts.type === "image" ? await pictureSize(opts.blob) : undefined);
      const draftItem: BoardItem = {
        id,
        type: opts.type,
        by: "user",
        ...(size ? { size } : {}),
        ...(opts.title ? { title: opts.title } : {}),
      };
      const at = dropAt(opts.at ?? viewCenterRef.current(), itemSize(draftItem));
      const url =
        opts.type === "image" || opts.type === "clip" ? URL.createObjectURL(opts.blob) : undefined;
      ui.setState((s) => ({
        local: {
          ...s.local,
          [id]: { ...(url ? { url } : {}), ...(opts.svg ? { svg: opts.svg } : {}) },
        },
        uploads: [...s.uploads, { id, type: opts.type, at, size: itemSize(draftItem) }],
      }));
      const dropUpload = () =>
        ui.setState((s) => ({ uploads: s.uploads.filter((u) => u.id !== id) }));
      try {
        const data = await toBase64(opts.blob);
        const media = await rpc("board.media", { project, board: key, id, ext: opts.ext, data });
        write({ ...draftItem, src: media.src, at });
        dropUpload();
        setPicked(id);
        return id;
      } catch (e) {
        dropUpload();
        toast.error((e as Error).message);
        return null;
      }
    };

    /**
     * What copying `ids` takes along: what each group holds, and the arrows between them (an
     * arrow alone stays: it needs its ends).
     */
    const withMembers = (ids: readonly string[]): string[] => {
      const out = new Set(ids);
      const placed = layoutRef.current.items;
      for (const g of placed)
        if (g.item.type === "group" && out.has(g.item.id))
          for (const m of membersOf(placed, g)) out.add(m.item.id);
      for (const i of items())
        if (i.type === "arrow" && i.from && i.to && out.has(i.from) && out.has(i.to)) out.add(i.id);
      return [...out];
    };

    /**
     * Copies of items `ids` of board `from` (this one, or another one they were copied on), with
     * their own files: laid out as they were, a little down and right of them on this board, or
     * in the middle of the view from another board. One step, picked once made.
     */
    const paste = async (from: string, ids: readonly string[]) => {
      const project = projectRef.current;
      if (!project || ids.length === 0) return;
      const copied = await rpc("board.copy", { project, board: key, from, ids: [...ids] });
      if (copied.length === 0) return;
      const theirs = boardLayout(
        { ...fileBoard.current, items: copied, changed: [], removed: [] },
        flowWidthRef.current,
      );
      const box = boundsOf(theirs.items) ?? { x: 0, y: 0, w: 1, h: 1 };
      const source =
        from === key
          ? boundsOf(layoutRef.current.items.filter((p) => ids.includes(p.item.id)))
          : null;
      const [x, y] = source
        ? [source.x + PASTE_STEP, source.y + PASTE_STEP]
        : dropAt(viewCenterRef.current(), [box.w, box.h]);
      const shownAt = new Map(theirs.items.map((p) => [p.item.id, [p.x, p.y] as const]));
      const placed = copied.map((item): BoardItem => {
        const at = shownAt.get(item.id);
        const moved: BoardItem = { ...item, by: "user" };
        if (at && item.type !== "arrow")
          moved.at = [Math.round(at[0] - box.x + x), Math.round(at[1] - box.y + y)];
        return moved;
      });
      commit((list) => [...list, ...placed]);
      setPicks(placed.map((i) => i.id));
    };

    /** What's been drawn and not saved yet becomes one drawing, where it was drawn. */
    const saveMarks = async () => {
      window.clearTimeout(penRest.current);
      const saving = ui.getState().marks;
      if (saving.length === 0) return;
      const { svg, box } = marksSvg(saving);
      // The marks give way to the drawing in the same frame: nothing flashes.
      ui.setState((s) => ({ marks: s.marks.slice(saving.length) }));
      await addFile({
        type: "sketch",
        blob: new Blob([svg], { type: "image/svg+xml" }),
        ext: "svg",
        at: [box[0] + box[2] / 2, box[1] + box[3] / 2],
        size: [box[2], box[3]],
        svg,
      });
    };

    /** What dragging `id` takes along: the picks it's one of, and what each group holds. */
    const dragSet = (id: string): string[] => {
      const now = pickNow();
      const ids = now.includes(id) ? now : [id];
      const out = new Set(ids);
      const placed = layoutRef.current.items;
      for (const g of placed)
        if (g.item.type === "group" && ids.includes(g.item.id))
          for (const m of membersOf(placed, g)) out.add(m.item.id);
      // Arrows have no place of their own: they follow their ends.
      return [...out].filter((x) => find(x)?.type !== "arrow");
    };

    const setTool = (t: PlanTool) => {
      const s = ui.getState();
      if (s.tool === "draw" && t !== "draw") void saveMarks();
      if (t !== "select") setPicks([]);
      ui.setState({ tool: t });
    };

    return {
      write,
      remove,
      addFile,
      saveMarks,
      setTool,
      setPicked,
      setPicks,
      commit,
      undo: () => step(H.undo),
      redo: () => step(H.redo),
      find,
      items,
      layout: () => layoutRef.current,
      /** Shift-click: adds an item to the picks, or takes it out. */
      togglePick: (id: string) => {
        const now = pickNow();
        setPicks(now.includes(id) ? now.filter((x) => x !== id) : [...now, id]);
      },
      /** Picks everything on the board. */
      selectAll: () => {
        if (ui.getState().tool !== "select") setTool("select");
        setPicks(items().map((i) => i.id));
      },
      removePicks: () => remove(pickNow()),
      /** Changes an item (undoable); `merge` joins quick repeats into one step. */
      update: (id: string, change: (item: BoardItem) => BoardItem, merge?: string) => {
        const item = find(id);
        if (item) write(change(item), merge);
      },
      /** Where the items a gesture moved or resized are shown now, as one step. */
      commitPreview: () => {
        const p = ui.getState().preview;
        ui.setState({ preview: null, gesture: null });
        if (!p || Object.keys(p).length === 0) return;
        commit((list) => list.map((i) => p[i.id] ?? i));
      },
      dragSet,
      /** What's picked now (read at once, not from a render). */
      pickedNow: pickNow,
      /** Moves what's picked by `d` (the arrow keys): quick repeats are one undo step. */
      nudge: (dx: number, dy: number) => {
        const now = pickNow();
        if (now.length === 0) return;
        const ids = new Set(now.flatMap((id) => dragSet(id)));
        const placed = new Map(layoutRef.current.items.map((p) => [p.item.id, p]));
        commit(
          (list) =>
            list.map((i) => {
              const p = placed.get(i.id);
              return ids.has(i.id) && p
                ? { ...i, at: [Math.round(p.x + dx), Math.round(p.y + dy)] as [number, number] }
                : i;
            }),
          "nudge",
        );
      },
      /** A note with `text` in the middle of the view (text pasted onto the board). */
      addNote: (text: string) => {
        const s = ui.getState();
        const item: BoardItem = {
          id: newItemId("note"),
          type: "note",
          text,
          by: "user",
          color: s.noteColor,
        };
        item.at = dropAt(viewCenterRef.current(), itemSize(item));
        write(item);
        setPicked(item.id);
      },
      /** A card (`card` kind, showing `of`) in the middle of the view, picked. */
      addCard: (card: string, of: string) => {
        const item: BoardItem = { id: newItemId("card"), type: "card", card, of, by: "user" };
        item.at = dropAt(viewCenterRef.current(), itemSize(item));
        write(item);
        setPicked(item.id);
      },
      /** A new storyboard or compare in the middle of the view, with a few empty panels or options to fill. */
      addView: (type: "storyboard" | "compare") => {
        const item: BoardItem =
          type === "storyboard"
            ? {
                id: newItemId("story"),
                type,
                title: "",
                by: "user",
                panels: [1, 2, 3].map((n) => ({ title: `Moment ${n}` })),
              }
            : {
                id: newItemId("compare"),
                type,
                title: "",
                by: "user",
                options: [{ title: "Option A" }, { title: "Option B" }],
              };
        item.at = dropAt(viewCenterRef.current(), itemSize(item));
        write(item);
        setPicked(item.id);
      },
      /** A group around what's picked; its name is typed next. */
      groupPicks: () => {
        const now = pickNow();
        const inside = layoutRef.current.items.filter((p) => now.includes(p.item.id));
        if (inside.length === 0) return;
        const { at, size } = groupAround(inside);
        const id = newItemId("group");
        write({ id, type: "group", title: "", by: "user", at, size });
        setPicked(id);
        ui.setState({ editing: id });
      },
      /** An arrow from one item to another, picked so its word can be typed next. */
      connect: (from: string, to: string) => {
        if (from === to) return;
        const id = newItemId("arrow");
        write({ id, type: "arrow", from, to, by: "user" });
        setPicked(id);
        ui.setState({ editing: id });
      },
      /** A group drawn with the Group tool: its name is typed next. */
      addGroup: (at: Point, size: [number, number]) => {
        const id = newItemId("group");
        write({ id, type: "group", title: "", by: "user", at, size });
        setPicked(id);
        ui.setState({ editing: id });
      },
      /** A note or text where the user clicked: shown at once, saved once it has words. */
      startDraft: (type: "note" | "text", at: Point) => {
        const s = ui.getState();
        const item: BoardItem = {
          id: newItemId(type),
          type,
          text: "",
          by: "user",
          ...(type === "note" ? { color: s.noteColor } : {}),
        };
        // Text starts where the user clicked; a note sits centred on it.
        item.at =
          type === "text"
            ? [Math.round(at[0]), Math.round(at[1] - 12)]
            : dropAt(at, itemSize(item));
        setPicks([]);
        ui.setState({ draft: item, editing: item.id });
      },
      finishDraft: (text: string) => {
        const d = ui.getState().draft;
        ui.setState({ draft: null, editing: null });
        if (d && text.trim()) {
          write({ ...d, text });
          setPicked(d.id);
        }
      },
      /** What copying the picks takes along (their ids, with what groups hold and the arrows between). */
      copyIds: () => withMembers(pickNow()),
      /** Copies of items copied on board `from` (this one or another), picked once made. */
      paste: (from: string, ids: readonly string[]) =>
        paste(from, ids).catch((e: Error) => toast.error(e.message)),
      /** A copy of an item a little down and right of it. */
      duplicate: (item: BoardItem) =>
        paste(key, withMembers([item.id])).catch((e: Error) => toast.error(e.message)),
      /** Copies of everything picked, a little down and right; the copies end up picked. */
      duplicatePicks: () =>
        paste(key, withMembers(pickNow())).catch((e: Error) => toast.error(e.message)),
      /** The pen is down again: the drawing isn't finished yet. */
      holdPen: () => window.clearTimeout(penRest.current),
      restPen: () => {
        window.clearTimeout(penRest.current);
        penRest.current = window.setTimeout(() => void saveMarks(), PEN_REST_MS);
      },
      setLive: (live: boolean) => ui.setState({ live }),
      viewCenter: () => viewCenterRef.current(),
    };
  }, [commit, step, setPicks, ui, key]);

  const h = hist.current.h;
  const picked = picks.length === 1 ? (picks[0] ?? null) : null;
  return {
    projectId,
    key,
    board: shown,
    layout,
    ui,
    act,
    picks,
    picked,
    canUndo: H.canUndo(h),
    canRedo: H.canRedo(h),
    // Kept for the live game and hosts.
    addFile: act.addFile,
    setLive: act.setLive,
  };
}

export type PlanBoardState = ReturnType<typeof usePlanBoard>;

/** Whether an item can be copied on its own (an arrow needs its ends). */
export const canDuplicate = (item: BoardItem) => item.type !== "arrow";

/** How far a copy pasted on its own board sits down and right of what it copies. */
const PASTE_STEP = 24;

/** The box around placed items (with their own `x, y, w, h`); null when there are none. */
function boundsOf(items: readonly { x: number; y: number; w: number; h: number }[]) {
  if (items.length === 0) return null;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of items) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + p.w);
    y1 = Math.max(y1, p.y + p.h);
  }
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

export type { BoardLayout, PlacedItem };

/** A picture's size on the board: its own, scaled down to fit; undefined if it can't be read. */
async function pictureSize(blob: Blob): Promise<[number, number] | undefined> {
  try {
    const bmp = await createImageBitmap(blob);
    const { width, height } = bmp;
    bmp.close();
    if (!width || !height) return undefined;
    const k = Math.min(1, PICTURE_MAX / Math.max(width, height));
    return [Math.round(width * k), Math.round(height * k)];
  } catch {
    return undefined;
  }
}

/** A blob as base64 (no `data:` prefix). */
export function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("couldn't read the file"));
    reader.readAsDataURL(blob);
  });
}

/** Pictures and clips dropped or pasted onto the canvas go on the board. */
export function pictureFiles(list: FileList | File[] | null | undefined): File[] {
  return [...(list ?? [])].filter((f) => /^(image\/(png|jpeg|webp|gif)|video\/mp4)$/.test(f.type));
}

/** What a dropped picture or clip becomes on the board. */
export function fileItem(f: File): { type: "image" | "clip"; blob: File; ext: string } {
  if (f.type === "video/mp4") return { type: "clip", blob: f, ext: "mp4" };
  return { type: "image", blob: f, ext: f.type.split("/")[1] ?? f.name.split(".").pop() ?? "png" };
}

/**
 * Every item's box as shown now: where a gesture has it, and as big as its words make it.
 * Arrows, the selection box and hit tests all use these.
 */
export function useShownBoxes(plan: PlanBoardState): PlacedItem[] {
  const preview = useUi(plan, (s) => s.preview);
  const measured = useUi(plan, (s) => s.measured);
  return useMemo(
    () => shownBoxes(plan.layout.items, preview, measured),
    [plan.layout.items, preview, measured],
  );
}
