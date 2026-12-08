import {
  memo,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { useRpc } from "@/data/queries";
import type { BoardItem } from "@/generated/BoardItem";
import { Sketch, Spinner } from "@/kit";
import { Mic, Play, Sparkles, SquareDashed } from "@/kit/icons";
import { fileUrl, previewUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { itemSize, type PlacedItem, type Point } from "../plan";
import { usePointing } from "../pointing";
import { type BoardContext, useBoard, useView } from "./Canvas";
import { CardBody } from "./cards";
import { itemAt, type Side, shownBoxes, sideMiddles } from "./geometry";
import { startGesture } from "./gesture";
import { Mockup } from "./Mockup";
import { NOTE_TONE, type PlanBoardState, useUi } from "./state";
import { Compare, Storyboard } from "./Views";
import { thumbWidth, useOnScreen, useThumb } from "./visible";

/** The widest a note grows before its words wrap (the width it has while typed in). */
const NOTE_MAX_W = 300;
/** The narrowest a note is, so even a word or two reads as a note. */
const NOTE_MIN_W = 170;
/** The longest side of the core's picture previews, in screen pixels. */
const PREVIEW_PX = 128;
/** The pictures the core makes previews of. */
const PREVIEWED = /\.(png|webp)$/i;

/** The same item, drawn the same: a new layout or pick elsewhere doesn't redraw it. */
const samePlaced = (a: PlacedItem, b: PlacedItem) =>
  a.item === b.item && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
/** The same board (its actions and files): a new render of the host doesn't redraw items. */
const sameBoard = (a: BoardContext, b: BoardContext) =>
  a.canvas === b.canvas &&
  a.plan.key === b.plan.key &&
  a.plan.act === b.plan.act &&
  a.plan.projectId === b.plan.projectId &&
  a.plan.board.dir === b.plan.board.dir;

/**
 * Items' drawn sizes, reported together once a frame (a board opening with many items is one
 * update, not one per item).
 */
const sizeQueue = new Map<PlanBoardState["ui"], Map<string, [number, number] | null>>();
let sizeFrame = 0;
function queueSize(ui: PlanBoardState["ui"], id: string, size: [number, number] | null) {
  let q = sizeQueue.get(ui);
  if (!q) {
    q = new Map();
    sizeQueue.set(ui, q);
  }
  q.set(id, size);
  if (sizeFrame) return;
  sizeFrame = requestAnimationFrame(() => {
    sizeFrame = 0;
    for (const [store, sizes] of sizeQueue) {
      store.setState((s) => {
        let measured = s.measured;
        let changed = false;
        for (const [key, v] of sizes) {
          const was = measured[key];
          if (v === null) {
            if (!was) continue;
            if (!changed) measured = { ...measured };
            delete measured[key];
            changed = true;
          } else if (!was || Math.abs(was[0] - v[0]) >= 0.5 || Math.abs(was[1] - v[1]) >= 0.5) {
            if (!changed) measured = { ...measured };
            measured[key] = v;
            changed = true;
          }
        }
        return changed ? { measured } : s;
      });
    }
    sizeQueue.clear();
  });
}

const NONE: string[] = [];

/** The board's items and groups, inside the canvas (canvas units). */
export function Items() {
  const board = useBoard();
  const { plan } = board;
  const draft = useUi(plan, (s) => s.draft);
  const uploads = useUi(plan, (s) => s.uploads);
  const changed = plan.board.changed;
  const groups = plan.layout.items.filter((p) => p.item.type === "group");
  const things = plan.layout.items.filter((p) => p.item.type !== "group");
  return (
    <>
      {groups.map((p) => (
        <GroupView key={p.item.id} placed={p} board={board} />
      ))}
      {things.map((p) => (
        <ItemView
          key={p.item.id}
          placed={p}
          board={board}
          changed={changed.includes(p.item.id)}
          isDraft={false}
        />
      ))}
      {draft ? (
        <ItemView
          key={draft.id}
          placed={{
            item: draft,
            x: draft.at?.[0] ?? 0,
            y: draft.at?.[1] ?? 0,
            w: itemSize(draft)[0],
            h: itemSize(draft)[1],
          }}
          board={board}
          changed={false}
          isDraft
        />
      ) : null}
      {uploads.map((u) => (
        <UploadView key={u.id} id={u.id} at={u.at} size={u.size} plan={plan} />
      ))}
    </>
  );
}

/** A file on its way: shown from the user's own copy, a little faded, with a spinner. */
function UploadView({
  id,
  at,
  size,
  plan,
}: {
  id: string;
  at: Point;
  size: [number, number];
  plan: PlanBoardState;
}) {
  const local = useUi(plan, (s) => s.local[id]);
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute grid place-items-center opacity-70"
      style={{ left: at[0], top: at[1], width: size[0], height: size[1] }}
    >
      {local?.url ? (
        <img
          src={local.url}
          alt=""
          className="absolute inset-0 size-full rounded-[var(--radius-control)] object-contain"
        />
      ) : local?.svg ? (
        <Sketch svg={local.svg} className="absolute inset-0 size-full" />
      ) : (
        <div className="absolute inset-0 rounded-[var(--radius-control)] border border-line-2 border-dashed bg-surface/60" />
      )}
      <Spinner className="relative" />
    </div>
  );
}

/** Starts moving `id` (and what goes with it) from a press: shown as it goes, one step at the end. */
function startMove(e: ReactPointerEvent<HTMLElement>, { plan, canvas }: BoardContext, id: string) {
  const { act, ui } = plan;
  const ids = act.dragSet(id);
  const start = new Map(
    act
      .layout()
      .items.filter((p) => ids.includes(p.item.id))
      .map((p) => [p.item.id, p]),
  );
  startGesture(e, {
    threshold: 3,
    onMove: (m) => {
      const k = canvas.getView().k;
      const d: Point = [m.dx / k, m.dy / k];
      const preview: Record<string, BoardItem> = {};
      for (const [pid, p] of start)
        preview[pid] = { ...p.item, at: [Math.round(p.x + d[0]), Math.round(p.y + d[1])] };
      ui.setState({ preview, gesture: "move" });
    },
    onEnd: (moved) => {
      if (moved) act.commitPreview();
    },
    onCancel: () => ui.setState({ preview: null, gesture: null }),
  });
}

const ItemView = memo(
  function ItemView({
    placed,
    board,
    isDraft,
    changed,
  }: {
    placed: PlacedItem;
    board: BoardContext;
    isDraft: boolean;
    changed: boolean;
  }) {
    const { plan } = board;
    const { act, ui, key } = plan;
    const id = placed.item.id;
    const moved = useUi(plan, (s) => s.preview?.[id]);
    const editing = useUi(plan, (s) => s.editing === id);
    const erasing = useUi(plan, (s) => s.erasing.includes(id));
    const tool = useUi(plan, (s) => s.tool);
    const inPicks = usePointing((s) => (s.picks[key] ?? NONE).includes(id));
    const manyPicked = usePointing((s) => (s.picks[key] ?? NONE).length > 1);
    const ref = useRef<HTMLDivElement>(null);
    // Far off screen (a screen's width away), its insides aren't drawn; it keeps its size.
    const near = useOnScreen(ref, board.canvas.box);
    const last = useRef<[number, number] | null>(null);
    const item = moved ?? placed.item;
    const [w, h] = moved ? itemSize(moved) : [placed.w, placed.h];
    const x = moved?.at?.[0] ?? placed.x;
    const y = moved?.at?.[1] ?? placed.y;

    // Its drawn size, when its words make it taller than its box (the selection box follows).
    useLayoutEffect(() => {
      const el = ref.current;
      if (!el) return;
      const report = () => {
        last.current = [el.offsetWidth, el.offsetHeight];
        queueSize(ui, id, last.current);
      };
      report();
      const ro = new ResizeObserver(report);
      ro.observe(el);
      return () => {
        ro.disconnect();
        queueSize(ui, id, null);
      };
    }, [id, ui]);

    const down = (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button,textarea,input,audio,[data-ui]")) return;
      e.stopPropagation();
      if (e.shiftKey) {
        act.togglePick(id);
        return;
      }
      if (!inPicks) act.setPicked(id);
      if (editing) return;
      startMove(e, board, id);
    };

    const fixedHeight =
      item.type === "mockup" ||
      item.type === "image" ||
      item.type === "sketch" ||
      item.type === "clip" ||
      item.type === "card" ||
      item.type === "storyboard" ||
      item.type === "compare";
    const hidden = !near && !inPicks && !editing && !isDraft && !moved;
    // A note the user hasn't sized wraps its words: as wide as they need, up to a note's width.
    const hugWidth = item.type === "note" && !item.size;
    const isNote = item.type === "note";
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: a thing on the canvas, dragged with the pointer like the Flow's nodes.
      <div
        ref={ref}
        data-node
        data-item
        role="presentation"
        aria-label={item.title ?? item.text ?? item.type}
        className={cn(
          "group/item absolute transition-opacity duration-[var(--dur-fast)]",
          tool === "select" && !editing && (inPicks ? "cursor-move" : "cursor-default"),
          erasing && "opacity-30",
        )}
        style={{
          left: x,
          top: y,
          width: hugWidth ? (editing || isDraft ? NOTE_MAX_W : "max-content") : w,
          maxWidth: hugWidth ? NOTE_MAX_W : undefined,
          minWidth: isNote ? NOTE_MIN_W : undefined,
          height: fixedHeight ? h : undefined,
          // Words hug what they show (the selection box follows): no empty room under them.
          zIndex: moved ? 5 : undefined,
          ...(hidden && last.current
            ? {
                contentVisibility: "hidden",
                width: last.current[0],
                height: last.current[1],
              }
            : {}),
        }}
        onPointerDown={down}
        onPointerEnter={() => ui.setState({ hover: id })}
        onPointerLeave={() => ui.setState((s) => (s.hover === id ? { hover: null } : s))}
        onDoubleClick={() => {
          // A note's words are typed; a mockup opens to point at its parts and pick its choices.
          if (item.type === "note" || item.type === "text" || item.type === "mockup")
            ui.setState({ editing: id });
        }}
      >
        <ItemBody
          item={item}
          plan={plan}
          editing={editing || isDraft}
          onEdited={(text) => {
            if (isDraft) act.finishDraft(text);
            else {
              ui.setState({ editing: null });
              if (text !== (item.text ?? "")) act.update(id, (i) => ({ ...i, text }));
            }
          }}
        />
        {changed ? (
          <span className="pointer-events-none absolute -top-2 -right-2 rounded-full bg-warn px-1.5 py-px text-2xs font-semibold text-bg">
            new
          </span>
        ) : null}
        {item.mark === "this" || item.mark === "not" ? (
          <span
            className={cn(
              "pointer-events-none absolute -top-2 left-2 rounded-full px-1.5 py-px text-2xs font-semibold",
              item.mark === "this" ? "bg-accent text-accent-fg" : "bg-bad text-bg",
            )}
          >
            {item.mark === "this" ? "This is it" : "Not like this"}
          </span>
        ) : null}
        {tool === "select" && !editing && !isDraft && !moved && !manyPicked ? (
          <LinkDots board={board} id={id} shown={inPicks} />
        ) : null}
      </div>
    );
  },
  (a, b) =>
    a.isDraft === b.isDraft &&
    a.changed === b.changed &&
    samePlaced(a.placed, b.placed) &&
    sameBoard(a.board, b.board),
);

/** Where each link dot sits on its item: the middle of each side. */
const DOT_AT: Record<Side, string> = {
  top: "left-1/2 top-0",
  right: "left-full top-1/2",
  bottom: "left-1/2 top-full",
  left: "left-0 top-1/2",
};

/**
 * The four link dots on an item's sides: drag one onto another item to link them. They're part
 * of the item, so they move with it (keeping their size on screen), and show while the pointer is
 * on it (or it's picked).
 */
function LinkDots({ board, id, shown }: { board: BoardContext; id: string; shown: boolean }) {
  const { plan, canvas } = board;
  const { ui, act } = plan;
  const pull = (e: ReactPointerEvent<HTMLButtonElement>, side: Side) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const boxes = () => {
      const s = ui.getState();
      return shownBoxes(act.layout().items, s.preview, s.measured);
    };
    const box = boxes().find((p) => p.item.id === id);
    const a = box && sideMiddles(box).find((m) => m.side === side)?.at;
    if (!a) return;
    const targetAt = (p: Point) => {
      const hit = itemAt(boxes(), p);
      return hit && hit.item.id !== id ? hit.item.id : null;
    };
    ui.setState({ link: { from: id, side, a, b: a, target: null } });
    startGesture(e, {
      onMove: (m) => {
        const b = canvas.toCanvas(m.e.clientX, m.e.clientY);
        ui.setState({ link: { from: id, side, a, b, target: targetAt(b) } });
      },
      onEnd: (_moved, up) => {
        const to = targetAt(canvas.toCanvas(up.clientX, up.clientY));
        ui.setState({ link: null });
        if (to) act.connect(id, to);
      },
      onCancel: () => ui.setState({ link: null }),
    });
  };
  return (
    <>
      {(Object.keys(DOT_AT) as Side[]).map((side) => (
        <button
          key={side}
          type="button"
          data-ui
          aria-label="Drag to another item to link them"
          title="Drag to another item to link them"
          className={cn(
            "group/dot pointer-events-auto absolute z-[3] grid size-6 cursor-crosshair touch-none place-items-center transition-opacity duration-[var(--dur-fast)]",
            DOT_AT[side],
            shown ? "opacity-100" : "opacity-0 group-hover/item:opacity-100",
          )}
          // Same size on screen at any zoom (the canvas sets `--inv-k`), so they stay easy to
          // grab on big things seen from afar.
          style={{ transform: "translate(-50%, -50%) scale(var(--inv-k, 1))" }}
          onPointerDown={(e) => pull(e, side)}
        >
          <span className="block size-3 rounded-full border-[1.5px] border-accent bg-surface transition-transform duration-[var(--dur-fast)] group-hover/dot:scale-125 group-hover/dot:bg-accent" />
        </button>
      ))}
    </>
  );
}

/**
 * A group: a dashed frame with its name on top. What lies inside belongs to it; drag it by its
 * name to move it with all it holds. Its inside lets clicks through to the canvas and its items.
 */
const GroupView = memo(
  function GroupView({ placed, board }: { placed: PlacedItem; board: BoardContext }) {
    const { plan } = board;
    const { act, ui, key } = plan;
    const id = placed.item.id;
    const moved = useUi(plan, (s) => s.preview?.[id]);
    const editing = useUi(plan, (s) => s.editing === id);
    const erasing = useUi(plan, (s) => s.erasing.includes(id));
    const inPicks = usePointing((s) => (s.picks[key] ?? NONE).includes(id));
    const manyPicked = usePointing((s) => (s.picks[key] ?? NONE).length > 1);
    const hovered = useUi(plan, (s) => s.hover === id);
    const tool = useUi(plan, (s) => s.tool);
    const item = moved ?? placed.item;
    const [w, h] = moved ? itemSize(moved) : [placed.w, placed.h];
    const x = moved?.at?.[0] ?? placed.x;
    const y = moved?.at?.[1] ?? placed.y;

    const down = (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button,input,[data-ui]")) return;
      e.stopPropagation();
      if (e.shiftKey) {
        act.togglePick(id);
        return;
      }
      if (!inPicks) act.setPicked(id);
      if (!editing) startMove(e, board, id);
    };
    const rename = (title: string) => {
      ui.setState({ editing: null });
      if (title.trim() !== (item.title ?? ""))
        act.update(id, (i) => ({ ...i, title: title.trim() }));
    };

    return (
      <div
        className={cn(
          "pointer-events-none absolute rounded-[var(--radius-card)] border border-dashed transition-[border-color,background-color,opacity] duration-[var(--dur-fast)]",
          inPicks ? "border-accent/70 bg-selected/30" : "border-line-2 bg-surface/10",
          erasing && "opacity-30",
        )}
        style={{ left: x, top: y, width: w, height: h, zIndex: moved ? 4 : undefined }}
      >
        {/* biome-ignore lint/a11y/noStaticElementInteractions: the group's name, dragged with the pointer like the board's items. */}
        <div
          data-node
          role="presentation"
          className={cn(
            "pointer-events-auto absolute bottom-full left-0 flex max-w-full origin-bottom-left items-center gap-1.5 pb-1.5 font-semibold tracking-tight whitespace-nowrap",
            inPicks ? "cursor-move text-accent" : "cursor-default text-fg",
          )}
          // A frame's name is its heading: the same size on screen at any zoom, so the board reads
          // by its frames even zoomed far out.
          style={{ transform: "scale(calc(1 / max(var(--k, 1), 0.3)))", fontSize: 18 }}
          onPointerDown={down}
          onPointerEnter={() => ui.setState({ hover: id })}
          onPointerLeave={() => ui.setState((s) => (s.hover === id ? { hover: null } : s))}
          onDoubleClick={() => ui.setState({ editing: id })}
        >
          <SquareDashed aria-hidden className="size-4 shrink-0 text-muted" />
          {editing ? (
            <NameInput initial={item.title ?? ""} onDone={rename} />
          ) : (
            <span className={cn("truncate", !item.title && "font-normal text-faint italic")}>
              {item.title || "Name this group"}
            </span>
          )}
        </div>
        {tool === "select" && !editing && !moved && !manyPicked ? (
          <LinkDots board={board} id={id} shown={inPicks || hovered} />
        ) : null}
      </div>
    );
  },
  (a, b) => samePlaced(a.placed, b.placed) && sameBoard(a.board, b.board),
);

function NameInput({ initial, onDone }: { initial: string; onDone: (text: string) => void }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      defaultValue={initial}
      aria-label="Group name"
      placeholder="Name this group"
      className="w-48 bg-transparent text-fg outline-none placeholder:font-normal placeholder:text-faint"
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === "Escape") e.currentTarget.blur();
      }}
    />
  );
}

function ItemBody({
  item,
  plan,
  editing,
  onEdited,
}: {
  item: BoardItem;
  plan: PlanBoardState;
  editing: boolean;
  onEdited: (text: string) => void;
}) {
  const path = (src: string) => `${plan.board.dir}/${src}`;
  switch (item.type) {
    case "note":
    case "text": {
      if (item.type === "text")
        return (
          <div className="size-full text-lg leading-snug text-fg">
            {item.title ? <div className="mb-1 font-semibold">{item.title}</div> : null}
            {editing ? (
              <EditText initial={item.text ?? ""} onDone={onEdited} />
            ) : (
              <div className="break-words whitespace-pre-wrap">{item.text}</div>
            )}
          </div>
        );
      // A sticky note: a quiet card with its colour as a small mark, like the rest of the board.
      const tone = NOTE_TONE[item.color ?? "yellow"] ?? NOTE_TONE.yellow;
      return (
        <div
          className="relative flex size-full min-h-[72px] flex-col rounded-[var(--radius-card)] border border-line bg-surface px-4 pt-3 pb-3.5 text-fg shadow-raised"
          style={{ fontSize: 16, lineHeight: 1.45 }}
        >
          <span
            aria-hidden
            className="absolute top-3 right-3 size-2.5 rounded-[3px]"
            style={{ background: tone }}
          />
          {item.title ? (
            <div className="mb-1 pr-4 text-[17px] font-semibold">{item.title}</div>
          ) : null}
          {editing ? (
            <EditText initial={item.text ?? ""} onDone={onEdited} />
          ) : (
            <div className="pr-4 break-words whitespace-pre-wrap">{item.text}</div>
          )}
          {item.by === "agent" ? (
            <div className="mt-2 flex items-center gap-1 text-xs font-medium text-iris-2">
              <Sparkles aria-hidden className="size-3.5" />
              Agent
            </div>
          ) : null}
        </div>
      );
    }
    case "mockup":
      return (
        <div className="flex size-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface shadow-raised">
          <div className="min-h-0 flex-1">
            {item.src ? <Mockup item={item} plan={plan} open={editing} /> : null}
          </div>
          <div className="truncate border-t border-line px-2 py-1 text-xs text-muted">
            {editing ? (
              <span className="text-iris">Click a part or highlight words to comment</span>
            ) : (
              <>
                {item.title ?? "Mockup"}
                {item.shows ? <span className="font-mono text-faint"> · {item.shows}</span> : null}
              </>
            )}
          </div>
        </div>
      );
    case "image":
      return <Picture item={item} plan={plan} path={item.src ? path(item.src) : null} />;
    case "sketch":
      return item.src ? <SketchFile id={item.id} plan={plan} path={path(item.src)} /> : null;
    case "voice":
      return <Voice item={item} plan={plan} path={item.src ? path(item.src) : null} />;
    case "clip":
      return <Clip item={item} plan={plan} path={item.src ? path(item.src) : null} />;
    case "card":
      return <CardBody item={item} />;
    case "storyboard":
      return <Storyboard item={item} plan={plan} />;
    case "compare":
      return <Compare item={item} plan={plan} />;
    case "question":
      return <Question item={item} plan={plan} />;
    case "arrow":
    case "group":
      return null;
  }
}

/** Words being typed: the field grows with them. */
function EditText({ initial, onDone }: { initial: string; onDone: (text: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const grow = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, when the field opens
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    grow();
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  return (
    <textarea
      ref={ref}
      defaultValue={initial}
      aria-label="Text"
      rows={1}
      className="block w-full resize-none overflow-hidden bg-transparent text-inherit outline-none placeholder:text-current placeholder:opacity-45"
      placeholder="Write here…"
      onInput={grow}
      onBlur={(e) => onDone(e.currentTarget.value)}
      onKeyDown={(e) => {
        if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey)))
          e.currentTarget.blur();
      }}
    />
  );
}

/**
 * A picture: from the user's own copy while it's new, else from the board's files. Off screen it
 * isn't drawn, and it's drawn from a small copy until the zoom needs every pixel.
 */
function Picture({
  item,
  plan,
  path,
}: {
  item: BoardItem;
  plan: PlanBoardState;
  path: string | null;
}) {
  const { canvas } = useBoard();
  const box = useRef<HTMLDivElement>(null);
  const near = useOnScreen(box, canvas.box);
  const [w, h] = itemSize(item);
  // How big it is on screen: a preview while it's tiny, the picture itself once the zoom needs
  // every pixel, a small copy between.
  const shown = useView(canvas, (v) => {
    const dpr = window.devicePixelRatio || 1;
    if (Math.max(w, h) * v.k * dpr <= PREVIEW_PX) return "tiny";
    return w * v.k * dpr > thumbWidth(w) * 1.1 ? "full" : "small";
  });
  const local = useUi(plan, (s) => s.local[item.id]?.url);
  const original = local ?? (path && plan.projectId ? fileUrl(plan.projectId, path) : null);
  // The core's preview, made once and kept on disk: zoomed out, a crowded board loads a few KB
  // per picture instead of opening each one in full. It also shows while a bigger copy loads.
  const preview =
    near && !local && path && plan.projectId && PREVIEWED.test(path)
      ? previewUrl(plan.projectId, path)
      : null;
  const bigger = useThumb(
    near && !(preview && shown === "tiny") ? original : null,
    w,
    shown === "full",
  );
  const src = bigger ?? preview;
  return (
    <div
      ref={box}
      className="flex size-full flex-col overflow-hidden rounded-[var(--radius-card)] bg-surface shadow-raised ring-1 ring-line"
    >
      {src ? (
        <img
          src={src}
          alt={item.title ?? ""}
          draggable={false}
          decoding="async"
          className="min-h-0 flex-1 object-contain"
        />
      ) : (
        <div className="min-h-0 flex-1 bg-surface-2" />
      )}
      {item.title ? (
        <div className="truncate border-t border-line px-2.5 py-1.5 text-xs text-muted">
          {item.title}
        </div>
      ) : null}
    </div>
  );
}

/** A drawing: the user's own copy while it's new (no flash), else read from the board. */
function SketchFile({ id, plan, path }: { id: string; plan: PlanBoardState; path: string }) {
  const local = useUi(plan, (s) => s.local[id]?.svg);
  const file = useRpc(
    "file.read",
    plan.projectId && !local ? { project: plan.projectId, path } : null,
  );
  return <Sketch svg={local ?? file.data?.text} className="pointer-events-none size-full" />;
}

function Voice({
  item,
  plan,
  path,
}: {
  item: BoardItem;
  plan: PlanBoardState;
  path: string | null;
}) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-line bg-surface px-2.5 py-2 shadow-raised">
      <div className="flex items-center gap-2">
        <Mic aria-hidden className="size-3.5 shrink-0 text-accent" />
        {path && plan.projectId ? (
          // biome-ignore lint/a11y/useMediaCaption: the user's own voice note; its transcript shows below when there is one.
          <audio
            controls
            src={fileUrl(plan.projectId, path)}
            className="h-7 min-w-0 flex-1"
            data-ui
          />
        ) : null}
      </div>
      <div className="text-2xs text-faint">{item.text ? item.text : "Not transcribed"}</div>
    </div>
  );
}

/** A clip: muted, still until its play button is clicked, then looping. */
function Clip({
  item,
  plan,
  path,
}: {
  item: BoardItem;
  plan: PlanBoardState;
  path: string | null;
}) {
  const { canvas } = useBoard();
  const box = useRef<HTMLDivElement>(null);
  // Off screen it has no player: a crowded board doesn't hold a video for every clip on it.
  const near = useOnScreen(box, canvas.box);
  const video = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!near) setPlaying(false);
  }, [near]);
  const local = useUi(plan, (s) => s.local[item.id]?.url);
  const src = near
    ? (local ?? (path && plan.projectId ? fileUrl(plan.projectId, path) : null))
    : null;
  const toggle = () => {
    const v = video.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  };
  return (
    <div
      ref={box}
      className="relative flex size-full flex-col overflow-hidden rounded-[var(--radius-card)] bg-surface shadow-raised ring-1 ring-line"
    >
      {src ? (
        <video
          ref={video}
          src={src}
          muted
          loop
          playsInline
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          className="min-h-0 flex-1 bg-bg-2 object-contain"
        />
      ) : (
        <div className="min-h-0 flex-1 bg-surface-2" />
      )}
      <button
        type="button"
        aria-label={playing ? "Pause the clip" : "Play the clip"}
        onClick={toggle}
        className={cn(
          "absolute top-2 left-2 grid size-8 place-items-center rounded-full bg-bg/80 text-fg transition-opacity duration-[var(--dur-fast)] hover:bg-bg",
          playing && "opacity-0 group-hover/item:opacity-100",
        )}
      >
        <Play aria-hidden className="size-4" />
      </button>
      {item.title ? (
        <div className="truncate border-t border-line px-2.5 py-1.5 text-xs text-muted">
          {item.title}
        </div>
      ) : null}
    </div>
  );
}

function Question({ item, plan }: { item: BoardItem; plan: PlanBoardState }) {
  return (
    <div className="flex flex-col gap-1.5 rounded-[var(--radius-card)] border border-iris/30 bg-[color-mix(in_srgb,var(--iris)_8%,var(--surface))] p-2.5 text-sm shadow-raised">
      <div className="flex items-center gap-1.5 text-2xs font-medium text-iris-2">
        <Sparkles aria-hidden className="size-3" />
        Agent asks
      </div>
      <div className="text-fg">{item.text}</div>
      <div className="flex flex-wrap gap-1" data-ui>
        {(item.answers ?? []).map((a) => (
          <button
            key={a}
            type="button"
            className={cn(
              "h-6 rounded-full border px-2.5 text-xs transition-colors duration-[var(--dur-fast)]",
              item.answer === a
                ? "border-iris bg-iris text-white"
                : "border-line-2 bg-surface-2 text-fg hover:border-iris",
            )}
            onClick={() =>
              plan.act.update(item.id, (i) => {
                const { answer, ...rest } = i;
                return answer === a ? rest : { ...rest, answer: a };
              })
            }
          >
            {a}
          </button>
        ))}
      </div>
    </div>
  );
}
