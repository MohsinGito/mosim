import {
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useMemo,
  useRef,
} from "react";
import type { BoardItem } from "@/generated/BoardItem";
import { FloatDivider, IconButton, Select } from "@/kit";
import { Check, Copy, MessageIcon, SquareDashed, Trash2, X } from "@/kit/icons";
import { cn } from "@/lib/utils";
import type { PlacedItem, Point } from "../plan";
import { usePointing } from "../pointing";
import { type BoardContext, useBoard, useView } from "./Canvas";
import {
  type Box,
  boundsOf,
  boxOf,
  fitItem,
  HANDLE_AT,
  HANDLE_CURSOR,
  HANDLES,
  type Handle,
  keepsShape,
  MIN_GROUP,
  MIN_ITEM,
  resizeBox,
  routeArrows,
  scaleBoxes,
  shownBoxes,
} from "./geometry";
import { startGesture } from "./gesture";
import { referPicks } from "./refer";
import { canDuplicate, NOTE_COLORS, NOTE_TONE, useShownBoxes, useUi } from "./state";

const NONE: string[] = [];
/** Room between an item and its selection box, on screen. */
const PAD = 6;
/** A handle's drawn size and the size of the spot that grabs it, on screen. */
const HANDLE = 8;
const GRAB = 16;
/** How far out from the selection box the link dots sit. */

/** The kinds of link an arrow can be (the engine's `ARROW_RELATIONS`); "none" says nothing. */
const RELATIONS = [
  { value: "none", label: "None" },
  { value: "leads to", label: "Leads to" },
  { value: "becomes", label: "Becomes" },
  { value: "part of", label: "Part of" },
  { value: "like this", label: "Like this" },
] as const;
type Relation = (typeof RELATIONS)[number]["value"];

/** The user's verdict on an item (the engine's `mark`); the agent reads it. */
const MARKS = [
  { value: "this", label: "This is it", icon: Check },
  { value: "not", label: "Not like this", icon: X },
] as const;

/**
 * What sits over the board on screen, at the same size at any zoom: the outline of what's under
 * the pointer, the selection box with its eight handles, the dots to pull an arrow from, the bar
 * over what's picked, and the box being dragged out to pick with.
 */
export function Overlay() {
  const board = useBoard();
  const { plan, canvas } = board;
  const view = useView(canvas, (v) => v);
  const boxes = useShownBoxes(plan);
  const picks = usePointing((s) => s.picks[plan.key] ?? NONE);
  const hover = useUi(plan, (s) => s.hover);
  const tool = useUi(plan, (s) => s.tool);
  const gesture = useUi(plan, (s) => s.gesture);
  const lasso = useUi(plan, (s) => s.lasso);
  const editing = useUi(plan, (s) => s.editing);
  const linking = useUi(plan, (s) => !!s.link);

  const toScreen = (b: Box): Box => ({
    x: b.x * view.k + view.x,
    y: b.y * view.k + view.y,
    w: b.w * view.k,
    h: b.h * view.k,
  });
  const byId = useMemo(() => new Map(boxes.map((p) => [p.item.id, p])), [boxes]);
  const picked = picks.map((id) => byId.get(id)).filter((p): p is PlacedItem => !!p);
  const canvasBox = boundsOf(picked);
  const sel = canvasBox ? pad(toScreen(canvasBox)) : null;
  const one = picked.length === 1 ? picked[0] : undefined;
  const pickedArrow =
    picks.length === 1
      ? plan.board.items.find((i) => i.id === picks[0] && i.type === "arrow")
      : undefined;
  const arrowMid = useMemo(() => {
    if (!pickedArrow) return null;
    const r = routeArrows([pickedArrow], (id) => byId.get(id)).get(pickedArrow.id);
    return r ? r.mid : null;
  }, [pickedArrow, byId]);

  const selecting = tool === "select";
  const hovered =
    hover && selecting && !gesture && !lasso && !picks.includes(hover)
      ? byId.get(hover)
      : undefined;
  return (
    <div className="pointer-events-none absolute inset-0 z-[2] overflow-hidden">
      {hovered ? (
        <div
          className="absolute rounded-[var(--radius-small)] border border-accent/60"
          style={boxStyle(pad(toScreen(hovered), 3))}
        />
      ) : null}

      {sel && selecting ? (
        <>
          <div
            className="absolute rounded-[var(--radius-small)] border border-accent"
            style={boxStyle(sel)}
          />
          {(editing &&
            picked.length === 1 &&
            editing === one?.item.id &&
            one.item.type !== "group") ||
          // Storyboards and compares size themselves from what they hold.
          (picked.length === 1 && (one?.item.type === "storyboard" || one?.item.type === "compare"))
            ? null
            : HANDLES.filter((h) => h.length === 2).map((h) => (
                <ResizeHandle key={h} handle={h} sel={sel} board={board} picked={picked} />
              ))}
        </>
      ) : null}

      {selecting && !gesture && !linking && !lasso ? (
        pickedArrow && arrowMid ? (
          <BarAt
            x={arrowMid[0] * view.k + view.x}
            y={arrowMid[1] * view.k + view.y - 14}
            key={pickedArrow.id}
          >
            <ItemBar item={pickedArrow} board={board} />
          </BarAt>
        ) : sel && one ? (
          <BarAt x={sel.x + sel.w / 2} y={sel.y - 10} below={sel.y + sel.h + 10} key={one.item.id}>
            <ItemBar item={one.item} board={board} />
          </BarAt>
        ) : sel && picks.length > 1 ? (
          <BarAt x={sel.x + sel.w / 2} y={sel.y - 10} below={sel.y + sel.h + 10} key="many">
            <ManyBar board={board} count={picks.length} />
          </BarAt>
        ) : null
      ) : null}

      {lasso ? (
        <div
          className="absolute rounded-[var(--radius-small)] border border-accent bg-selected/50"
          style={boxStyle(toScreen(boxOf(lasso.a, lasso.b)))}
        />
      ) : null}
    </div>
  );
}

const pad = (b: Box, by = PAD): Box => ({
  x: b.x - by,
  y: b.y - by,
  w: b.w + by * 2,
  h: b.h + by * 2,
});
const boxStyle = (b: Box) => ({ left: b.x, top: b.y, width: b.w, height: b.h });

/**
 * One of the eight handles. Pulling it resizes what's picked: one item keeps its shape when it's
 * a picture, drawing or screen (Shift keeps any item's shape); several scale together.
 */
function ResizeHandle({
  handle,
  sel,
  board,
  picked,
}: {
  handle: Handle;
  sel: Box;
  board: BoardContext;
  picked: PlacedItem[];
}) {
  const { plan, canvas } = board;
  const [fx, fy] = HANDLE_AT[handle];
  const down = (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const { ui, act } = plan;
    const s = ui.getState();
    // What's resized: the picks (arrows have no box of their own), as shown now.
    const start = shownBoxes(act.layout().items, s.preview, s.measured).filter(
      (p) => picked.some((q) => q.item.id === p.item.id) && p.item.type !== "arrow",
    );
    const all = boundsOf(start);
    if (!all || start.length === 0) return;
    const single = start.length === 1 ? start[0] : undefined;
    startGesture(e, {
      onMove: (m) => {
        const k = canvas.getView().k;
        const d: Point = [m.dx / k, m.dy / k];
        const preview: Record<string, BoardItem> = {};
        if (single) {
          const keep = keepsShape(single.item) || m.e.shiftKey;
          const min = single.item.type === "group" ? MIN_GROUP : MIN_ITEM;
          preview[single.item.id] = fitItem(single.item, resizeBox(single, handle, d, keep, min));
        } else {
          const to = resizeBox(all, handle, d, true, [20, 20]);
          for (const [id, b] of scaleBoxes(start, all, to)) {
            const p = start.find((q) => q.item.id === id);
            if (p) preview[id] = fitItem(p.item, b);
          }
        }
        ui.setState({ preview, gesture: "resize" });
      },
      onEnd: (moved) => {
        if (moved) act.commitPreview();
      },
      onCancel: () => ui.setState({ preview: null, gesture: null }),
    });
  };
  return (
    <button
      type="button"
      data-ui
      aria-label="Resize"
      className="pointer-events-auto absolute grid touch-none place-items-center"
      style={{
        left: sel.x + sel.w * fx - GRAB / 2,
        top: sel.y + sel.h * fy - GRAB / 2,
        width: GRAB,
        height: GRAB,
        cursor: HANDLE_CURSOR[handle],
      }}
      onPointerDown={down}
    >
      <span
        className="block rounded-[2px] border border-accent bg-surface shadow-sm"
        style={{ width: HANDLE, height: HANDLE }}
      />
    </button>
  );
}

/** A bar over what's picked (below it, when there's no room above). Same size at any zoom. */
function BarAt({
  x,
  y,
  below,
  children,
}: {
  x: number;
  y: number;
  below?: number;
  children: ReactNode;
}) {
  const flip = below !== undefined && y < 52;
  return (
    <div
      data-ui
      className={cn(
        "pointer-events-auto absolute flex animate-fade-in items-center gap-0.5 rounded-[var(--radius-card)] border border-line-2 bg-surface p-[3px] shadow-float",
      )}
      style={{
        left: x,
        top: flip ? below : y,
        transform: flip ? "translate(-50%, 0)" : "translate(-50%, -100%)",
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}

/**
 * The small bar over a picked item: its colour, add to chat, copy, delete; on an arrow, the word that says
 * what it means.
 */
function ItemBar({ item, board }: { item: BoardItem; board: BoardContext }) {
  const { act } = board.plan;
  const canCopy = canDuplicate(item);
  return (
    <>
      {item.type === "arrow" ? <ArrowWord item={item} board={board} /> : null}
      {item.type === "note" ? (
        <>
          {NOTE_COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={(item.color ?? "yellow") === c}
              className={cn(
                "mx-0.5 size-4 rounded-full transition-transform duration-[var(--dur-fast)] hover:scale-110",
                (item.color ?? "yellow") === c && "outline-2 outline-offset-2 outline-fg",
              )}
              style={{ background: NOTE_TONE[c] }}
              onClick={() => act.update(item.id, (i) => ({ ...i, color: c }), `color:${item.id}`)}
            />
          ))}
          <FloatDivider />
        </>
      ) : null}
      {item.type !== "arrow" && item.type !== "group" && item.type !== "question" ? (
        <>
          {MARKS.map((m) => (
            <IconButton
              key={m.value}
              icon={m.icon}
              label={m.label}
              size="sm"
              tooltipSide="top"
              active={item.mark === m.value}
              onClick={() =>
                act.update(
                  item.id,
                  ({ mark, ...rest }) => (mark === m.value ? rest : { ...rest, mark: m.value }),
                  `mark:${item.id}`,
                )
              }
            />
          ))}
          <FloatDivider />
        </>
      ) : null}
      <IconButton
        icon={MessageIcon}
        label="Add to chat"
        size="sm"
        tooltipSide="top"
        onClick={() => referPicks(board.plan)}
      />
      {canCopy ? (
        <IconButton
          icon={Copy}
          label="Duplicate"
          size="sm"
          tooltipSide="top"
          onClick={() => void act.duplicate(item)}
        />
      ) : null}
      <IconButton
        icon={Trash2}
        label={item.type === "group" ? "Delete the group (what's in it stays)" : "Delete"}
        shortcut="⌫"
        size="sm"
        tooltipSide="top"
        onClick={() => act.remove([item.id])}
      />
    </>
  );
}

/**
 * What an arrow means: the kind of link (None to start), and the user's own words. Both go to the
 * agent.
 */
function ArrowWord({ item, board }: { item: BoardItem; board: BoardContext }) {
  const { act, ui } = board.plan;
  const ref = useRef<HTMLInputElement>(null);
  const focus = useUi(board.plan, (s) => s.editing === item.id);
  useEffect(() => {
    if (focus) ref.current?.focus();
  }, [focus]);
  const relation = (RELATIONS.find((r) => r.value === item.relation)?.value ?? "none") as Relation;
  const setRelation = (r: Relation) => {
    if (r === relation) return;
    act.update(item.id, (i) => {
      const { relation: _old, ...rest } = i;
      return r === "none" ? rest : { ...rest, relation: r };
    });
  };
  const save = (word: string) => {
    const label = word.trim();
    if (label === (item.label ?? "")) return;
    act.update(item.id, (i) => {
      const { label: _old, ...rest } = i;
      return label ? { ...rest, label } : rest;
    });
  };
  return (
    <>
      <Select
        size="sm"
        label="What kind of link"
        value={relation}
        onChange={setRelation}
        options={RELATIONS}
        className="shadow-none"
      />
      <input
        // A new field when the arrow's words change elsewhere (undo).
        key={item.label ?? ""}
        ref={ref}
        defaultValue={item.label ?? ""}
        aria-label="What the arrow means"
        placeholder="Say what it means…"
        className="h-6 w-44 rounded-[var(--radius-control)] bg-surface-2 px-2 text-xs text-fg outline-none placeholder:text-faint focus:bg-surface-3"
        onBlur={(e) => {
          ui.setState({ editing: null });
          save(e.currentTarget.value);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
        }}
      />
      <FloatDivider />
    </>
  );
}

/** Over several picked items: group them, add them to chat, copy them, or delete them. */
function ManyBar({ board, count }: { board: BoardContext; count: number }) {
  const { act, picks } = board.plan;
  const canGroup = board.plan.board.items.some((i) => picks.includes(i.id) && i.type !== "arrow");
  const canCopy = board.plan.board.items.some((i) => picks.includes(i.id) && canDuplicate(i));
  return (
    <>
      <span className="px-1.5 text-xs text-muted tabular-nums">{count} picked</span>
      {canGroup ? (
        <button
          type="button"
          onClick={act.groupPicks}
          className="flex h-6 items-center gap-1 rounded-[var(--radius-control)] px-2 text-xs text-fg transition-colors duration-[var(--dur-fast)] hover:bg-surface-3"
        >
          <SquareDashed aria-hidden className="size-3.5" />
          Group these
        </button>
      ) : null}
      <IconButton
        icon={MessageIcon}
        label="Add them to chat"
        size="sm"
        tooltipSide="top"
        onClick={() => referPicks(board.plan)}
      />
      {canCopy ? (
        <IconButton
          icon={Copy}
          label="Duplicate them"
          size="sm"
          tooltipSide="top"
          onClick={() => void act.duplicatePicks()}
        />
      ) : null}
      <IconButton
        icon={Trash2}
        label="Delete them"
        shortcut="⌫"
        size="sm"
        tooltipSide="top"
        onClick={act.removePicks}
      />
    </>
  );
}
