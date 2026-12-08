import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";
import { toast } from "sonner";
import { useStore } from "zustand";
import { createStore, type StoreApi } from "zustand/vanilla";
import { useProjectId } from "@/data/project";
import { FloatBar, FloatDivider, Tooltip } from "@/kit";
import { ArrowLeft, ArrowRight, CrosshairIcon, Play, Redo2, Undo2, X } from "@/kit/icons";
import { useUndoKeys } from "@/lib/history";
import { clamp, cn } from "@/lib/utils";
import { LiveGame } from "../LiveGame";
import type { Point } from "../plan";
import { Arrows, Marks } from "./Arrows";
import { Capture } from "./Capture";
import {
  type Box,
  boxOf,
  contains,
  overlaps,
  shownBoxes,
  wheelPixels,
  wheelZoom,
} from "./geometry";
import { startGesture } from "./gesture";
import { Items } from "./Items";
import { claimBoard, hasKeys, releaseBoard, typing } from "./keys";
import { Overlay } from "./Overlay";
import { boardRef, COPIED, type Copied, readCopied } from "./refer";
import { Say } from "./Say";
import { fileItem, type PlanBoardState, pictureFiles, useUi } from "./state";
import { Tools } from "./Tools";
import { Player } from "./Views";

export const MIN_K = 0.1;
export const MAX_K = 4;
const PAD = 72;
/** How long the view glides to a new zoom or fit. */
const GLIDE_MS = 180;

export interface View {
  x: number;
  y: number;
  k: number;
}
export type Rect = Box;

const ease = (t: number) => 1 - (1 - t) ** 3;

/**
 * A board canvas's view: where it's panned and how far it's zoomed, kept out of React's render
 * (a small store), so panning and zooming never re-render the board or what hosts it. `touched`
 * is set once the user pans or zooms (the canvas stops fitting itself). With `remember`, the
 * view the user left it at is kept (per game) and the board opens there next time.
 */
export function useCanvasView(remember?: string) {
  const box = useRef<HTMLDivElement>(null);
  const store = useMemo(
    () => createStore<{ view: View }>(() => ({ view: { x: PAD, y: PAD, k: 1 } })),
    [],
  );
  const touched = useRef(false);
  const glide = useRef(0);
  const project = useProjectId();
  const saveKey = useRef<string | null>(null);

  // Opens where the user left it; panned or zoomed views are kept, fitting forgets them.
  useLayoutEffect(() => {
    const key = project && remember ? `mosim.boardView:${project}:${remember}` : null;
    saveKey.current = key;
    if (!key) return;
    const saved = readView(key);
    touched.current = !!saved;
    if (saved) store.setState({ view: saved });
  }, [project, remember, store]);
  useEffect(
    () =>
      store.subscribe(({ view }) => {
        const key = saveKey.current;
        if (!key) return;
        if (touched.current) localStorage.setItem(key, JSON.stringify(view));
        else localStorage.removeItem(key);
      }),
    [store],
  );

  const getView = useCallback(() => store.getState().view, [store]);
  /** Sets the view at once (stops a glide). */
  const setView = useCallback(
    (next: View | ((v: View) => View)) => {
      cancelAnimationFrame(glide.current);
      glide.current = 0;
      const v = typeof next === "function" ? next(store.getState().view) : next;
      store.setState({ view: v });
    },
    [store],
  );
  /** Glides the view to `to`. */
  const glideTo = useCallback(
    (to: View) => {
      cancelAnimationFrame(glide.current);
      const from = store.getState().view;
      const t0 = performance.now();
      const tick = (now: number) => {
        const t = Math.min(1, (now - t0) / GLIDE_MS);
        const e = ease(t);
        store.setState({
          view: {
            x: from.x + (to.x - from.x) * e,
            y: from.y + (to.y - from.y) * e,
            k: from.k + (to.k - from.k) * e,
          },
        });
        glide.current = t < 1 ? requestAnimationFrame(tick) : 0;
      };
      glide.current = requestAnimationFrame(tick);
    },
    [store],
  );
  const toCanvas = useCallback(
    (cx: number, cy: number): Point => {
      const r = box.current?.getBoundingClientRect();
      const v = store.getState().view;
      return [(cx - (r?.left ?? 0) - v.x) / v.k, (cy - (r?.top ?? 0) - v.y) / v.k];
    },
    [store],
  );
  const viewCenter = useCallback((): Point => {
    const r = box.current?.getBoundingClientRect();
    return toCanvas((r?.left ?? 0) + (r?.width ?? 0) / 2, (r?.top ?? 0) + (r?.height ?? 0) / 2);
  }, [toCanvas]);
  const pan = useCallback(
    (dx: number, dy: number) => {
      touched.current = true;
      setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
    },
    [setView],
  );
  /** Zooms by `factor` around a screen point in the canvas (its middle unless given). */
  const zoomAround = useCallback((v: View, factor: number, px: number, py: number): View => {
    const k = clamp(v.k * factor, MIN_K, MAX_K);
    return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
  }, []);
  const zoom = useCallback(
    (factor: number) => {
      const el = box.current;
      if (!el) return;
      touched.current = true;
      const { width, height } = el.getBoundingClientRect();
      glideTo(zoomAround(store.getState().view, factor, width / 2, height / 2));
    },
    [glideTo, zoomAround, store],
  );
  /** Zooms to exactly `k`, around the middle. */
  const zoomTo = useCallback((k: number) => zoom(k / store.getState().view.k), [zoom, store]);
  return {
    box,
    store,
    getView,
    setView,
    glideTo,
    toCanvas,
    viewCenter,
    pan,
    zoom,
    zoomTo,
    zoomAround,
    touched,
  };
}

export type CanvasView = ReturnType<typeof useCanvasView>;

function readView(key: string): View | null {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as View | null;
    return v && Number.isFinite(v.x) && Number.isFinite(v.y) && v.k > 0 ? v : null;
  } catch {
    return null;
  }
}

/** Reads a piece of the view, re-rendering only when it changes. */
export const useView = <T,>(canvas: CanvasView, pick: (v: View) => T): T =>
  useStore(canvas.store as StoreApi<{ view: View }>, (s) => pick(s.view));

/**
 * Keeps `bounds` in view until the user pans or zooms; with `wantFocus`, opens zoomed in on
 * `focus` instead. Scrolling pans, pinch or ⌘-scroll zooms around the pointer. Returns "fit
 * again", which glides there.
 */
export function useCanvasFit(
  canvas: CanvasView,
  bounds: Rect,
  focus?: Rect,
  wantFocus = false,
): () => void {
  const { box, setView, glideTo, zoomAround, touched } = canvas;
  const focusing = useRef(wantFocus);

  const fitted = useCallback((): View | null => {
    const el = box.current;
    if (!el) return null;
    const { width, height } = el.getBoundingClientRect();
    if (width === 0 || height === 0) return null;
    if (focusing.current && focus)
      return {
        k: 1,
        x: width / 2 - (focus.x + focus.w / 2),
        y: height / 2 - (focus.y + focus.h / 2),
      };
    const k = Math.min(
      1,
      Math.max(MIN_K, Math.min((width - PAD * 2) / bounds.w, (height - PAD * 2) / bounds.h)),
    );
    return {
      k,
      x: (width - bounds.w * k) / 2 - bounds.x * k,
      y: (height - bounds.h * k) / 2 - bounds.y * k,
    };
  }, [box, bounds, focus]);

  useLayoutEffect(() => {
    if (touched.current) return;
    const v = fitted();
    if (v) setView(v);
  }, [fitted, setView, touched]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (touched.current) return;
      const v = fitted();
      if (v) setView(v);
    });
    ro.observe(el);
    // Non-passive, so the page never scrolls or zooms under the canvas.
    const wheel = (e: WheelEvent) => {
      // The live game's list scrolls on its own.
      if ((e.target as HTMLElement | null)?.closest?.("[data-live]")) return;
      e.preventDefault();
      touched.current = true;
      const r = el.getBoundingClientRect();
      const [dx, dy] = wheelPixels(e, r.height);
      setView((v) =>
        e.ctrlKey || e.metaKey
          ? zoomAround(v, wheelZoom(dy), e.clientX - r.left, e.clientY - r.top)
          : { ...v, x: v.x - (e.shiftKey && dx === 0 ? dy : dx), y: v.y - (e.shiftKey ? 0 : dy) },
      );
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener("wheel", wheel);
    };
  }, [box, setView, zoomAround, touched, fitted]);

  return useCallback(() => {
    touched.current = false;
    focusing.current = false;
    const v = fitted();
    if (v) glideTo(v);
  }, [touched, fitted, glideTo]);
}

/** What the board's layers share: its actions and state, and its canvas. */
export interface BoardContext {
  plan: PlanBoardState;
  canvas: CanvasView;
}
const Ctx = createContext<BoardContext | null>(null);
export function useBoard(): BoardContext {
  const c = useContext(Ctx);
  if (!c) throw new Error("useBoard outside a board canvas");
  return c;
}

/** The dot grid's step on screen: every 20 units, or every 100 / 500 when that's too dense. */
function gridStep(k: number): number {
  let step = 20;
  while (step * k < 10) step *= 5;
  return step * k;
}

/**
 * A board on its canvas, the same wherever it shows (a release's plan board above its flow, a
 * session's board in the dock): the dot grid, the board's items, the tools, undo and zoom, and
 * the live game in the corner. `frame` off drops the board's dashed frame (a session's board is
 * the whole canvas). Drag the empty canvas to pick with a box (middle-drag, space or the hand pans), double-click it
 * to fit; pictures dropped or pasted go on the board. `children` draw on the canvas under the
 * board's items (the release's flow). `board` off shows only `children`: no items, tools or
 * picking; dragging the empty canvas pans. `tools` off hides the tool bar and the field (a task's
 * small board). Items copied on any board (⌘C) paste onto any other (⌘V).
 */
export function BoardCanvas({
  canvas,
  refit,
  plan,
  label,
  onBackground,
  frame = true,
  board = true,
  tools = true,
  liveOwner,
  className,
  children,
}: {
  canvas: CanvasView;
  refit: () => void;
  plan: PlanBoardState;
  label: string;
  /** A click on the empty canvas (not a drag). */
  onBackground?: () => void;
  frame?: boolean;
  /** The board's items and tools show (off: only `children`, like a release's tasks). */
  board?: boolean;
  /** The tool bar shows (off: a small view of the board, worked on with the pointer only). */
  tools?: boolean;
  /** The shared game's slot name for this board's live game. */
  liveOwner?: string;
  className?: string;
  children?: ReactNode;
}) {
  const { box, store, toCanvas, pan, touched } = canvas;
  const { key, act, ui } = plan;
  const world = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);
  const live = useUi(plan, (s) => s.live);
  const presenting = useUi(plan, (s) => s.present !== null);
  const ctx = useMemo(() => ({ plan, canvas }), [plan, canvas]);

  // The view goes straight to the page, once a frame: no React render while panning or zooming.
  // The zoom also goes to CSS (`--k`, `--inv-k`), so what keeps its size on screen (link dots,
  // group names, arrows' grab lines) follows it without React.
  useLayoutEffect(() => {
    let frame = 0;
    let settle = 0;
    let paintedK = Number.NaN;
    const paint = () => {
      frame = 0;
      const v = store.getState().view;
      const el = world.current;
      if (el) {
        el.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.k})`;
        if (v.k !== paintedK) {
          el.style.setProperty("--k", String(v.k));
          el.style.setProperty("--inv-k", String(1 / v.k));
          // Once the zoom rests, the board is drawn again at its new size: sharp words and
          // pictures instead of a stretched copy of the old one.
          if (!Number.isNaN(paintedK)) {
            window.clearTimeout(settle);
            settle = window.setTimeout(() => {
              el.style.willChange = "auto";
              requestAnimationFrame(() => {
                el.style.willChange = "transform";
              });
            }, 160);
          }
          paintedK = v.k;
        }
      }
      if (grid.current) {
        const s = gridStep(v.k);
        grid.current.style.backgroundSize = `${s}px ${s}px`;
        grid.current.style.backgroundPosition = `${v.x}px ${v.y}px`;
      }
    };
    paint();
    const off = store.subscribe(() => {
      if (!frame) frame = requestAnimationFrame(paint);
    });
    return () => {
      off();
      cancelAnimationFrame(frame);
      window.clearTimeout(settle);
    };
  }, [store]);

  // On screen, it takes the keys; the board used last keeps them.
  useEffect(() => {
    if (!board) return;
    claimBoard(key);
    return () => releaseBoard(key);
  }, [key, board]);

  // Keys that change the board (undo, a tool's letter, Delete) keep the view still too.
  useEffect(() => {
    const down = () => {
      if (hasKeys(key)) touched.current = true;
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [key, touched]);

  // Shift+1 shows everything, Shift+2 zooms to what's picked; + and − zoom.
  useEffect(() => {
    if (!board) return;
    const down = (e: KeyboardEvent) => {
      if (!hasKeys(key) || typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.shiftKey && e.code === "Digit1") {
        e.preventDefault();
        refit();
      } else if (e.shiftKey && e.code === "Digit2") {
        e.preventDefault();
        zoomToPicks(canvas, plan);
      } else if (e.key === "+" || e.key === "=") {
        e.preventDefault();
        canvas.zoom(1.25);
      } else if (e.key === "-" || e.key === "_") {
        e.preventDefault();
        canvas.zoom(1 / 1.25);
      }
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, [board, key, refit, canvas, plan]);

  useUndoKeys(
    {
      undo: act.undo,
      redo: act.redo,
      canUndo: plan.canUndo,
      canRedo: plan.canRedo,
    },
    board,
  );

  // A pasted picture goes on the board, where the user is looking.
  useEffect(() => {
    if (!board) return;
    const paste = (e: ClipboardEvent) => {
      if (!hasKeys(key)) return;
      if (
        (e.target as HTMLElement | null)?.closest?.(
          "input,textarea,[contenteditable='true'],.xterm",
        )
      )
        return;
      const files = pictureFiles(e.clipboardData?.files);
      if (files.length > 0) {
        touched.current = true;
        for (const f of files) void act.addFile(fileItem(f));
        return;
      }
      const text = e.clipboardData?.getData("text/plain") ?? "";
      // Items copied on a board (this one or another) come back as copies; other words become a note.
      const copied = readCopied(text);
      if (copied) {
        e.preventDefault();
        touched.current = true;
        if (copied.project !== plan.projectId) toast("Those were copied in another game");
        else void act.paste(copied.board, copied.ids);
      } else if (!text.startsWith(COPIED) && text.trim()) {
        e.preventDefault();
        act.addNote(text.trim());
      }
    };
    // ⌘C on picked items: they can be pasted on this board or any other.
    const copy = (e: ClipboardEvent) => {
      if (!hasKeys(key) || typing(e.target)) return;
      if (window.getSelection()?.toString()) return;
      const ids = act.copyIds();
      if (ids.length === 0) return;
      e.preventDefault();
      // The picks also go as a reference, for when they're pasted in an agent's terminal.
      const ref = boardRef(plan.board, key, act.pickedNow());
      const copied: Copied = {
        project: plan.projectId ?? "",
        board: key,
        ids,
        ...(ref ? { ref } : {}),
      };
      e.clipboardData?.setData("text/plain", `${COPIED}${JSON.stringify(copied)}`);
    };
    window.addEventListener("paste", paste);
    window.addEventListener("copy", copy);
    return () => {
      window.removeEventListener("paste", paste);
      window.removeEventListener("copy", copy);
    };
  }, [act, key, touched, board, plan.projectId, plan.board]);

  /**
   * Drag on the empty canvas: a box that picks what it touches (Shift adds to the picks). A click
   * with no drag clears the picks.
   */
  const lasso = (e: React.PointerEvent<HTMLDivElement>) => {
    const a = toCanvas(e.clientX, e.clientY);
    const before = e.shiftKey ? plan.picks : [];
    let last = before;
    // What the box touches picks as it goes, so the picks follow the pointer.
    const pickIn = (b: Point) => {
      const r = boxOf(a, b);
      const s = ui.getState();
      const hit = shownBoxes(plan.layout.items, s.preview, s.measured)
        .filter((p) => overlaps(r, p))
        // A group is picked only when the box takes in all of it.
        .filter((p) => p.item.type !== "group" || contains(r, p))
        .map((p) => p.item.id);
      const next = [...new Set([...before, ...hit])];
      if (next.length === last.length && next.every((id, i) => id === last[i])) return;
      last = next;
      act.setPicks(next);
    };
    startGesture(e, {
      threshold: 3,
      onMove: (m) => {
        const b = toCanvas(m.e.clientX, m.e.clientY);
        ui.setState({ lasso: { a, b } });
        pickIn(b);
      },
      onEnd: (moved, up) => {
        ui.setState({ lasso: null });
        if (!moved) {
          if (e.shiftKey) return;
          onBackground?.();
          act.setPicked(null);
          return;
        }
        pickIn(toCanvas(up.clientX, up.clientY));
      },
      onCancel: () => {
        ui.setState({ lasso: null });
        act.setPicks(before);
      },
    });
  };

  return (
    <Ctx.Provider value={ctx}>
      <div
        ref={box}
        role="application"
        aria-label={label}
        className={cn(
          "relative min-h-0 flex-1 cursor-default touch-none overflow-hidden bg-bg-2 select-none",
          className,
          presenting && "fixed inset-0 z-40",
        )}
        onPointerDownCapture={() => {
          if (board) claimBoard(key);
          // Once the user works on the board, the view stays where they put it: it never
          // re-fits under them when something is added, moved or resized.
          touched.current = true;
        }}
        onPointerDown={(e) => {
          // Menus that pop out of the board (a portal) still bubble here: they're not the canvas.
          if (!e.currentTarget.contains(e.target as Node)) return;
          if ((e.target as HTMLElement).closest("[data-node],[data-ui]")) return;
          if (e.button === 1 || (!board && e.button === 0)) {
            // Middle-drag pans (as do the hand, space and the wheel).
            let last: Point = [0, 0];
            startGesture(e, {
              threshold: 3,
              onMove: (m) => {
                touched.current = true;
                pan(m.dx - last[0], m.dy - last[1]);
                last = [m.dx, m.dy];
              },
              onEnd: (moved) => {
                if (!moved && e.button === 0) onBackground?.();
              },
            });
            return;
          }
          if (e.button === 0) lasso(e);
        }}
        onDoubleClick={(e) => {
          if (!e.currentTarget.contains(e.target as Node)) return;
          if ((e.target as HTMLElement).closest("[data-node],[data-ui]")) return;
          // On a board, a double-click on the empty canvas writes a note there.
          if (board) act.startDraft("note", toCanvas(e.clientX, e.clientY));
          else refit();
        }}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          touched.current = true;
          const files = pictureFiles(e.dataTransfer.files);
          if (files.length === 0) return;
          e.preventDefault();
          const at = toCanvas(e.clientX, e.clientY);
          for (const f of files) void act.addFile({ ...fileItem(f), at });
        }}
      >
        {/* The dot grid moves and scales with the canvas (a board only; a release's tasks sit on plain). */}
        {board ? (
          <div ref={grid} aria-hidden className="dot-grid pointer-events-none absolute inset-0" />
        ) : null}
        <div ref={world} className="absolute top-0 left-0 origin-top-left will-change-transform">
          {frame && board ? <BoardFrame plan={plan} /> : null}
          {children}
          {board ? (
            <>
              <Arrows />
              <Items />
              <Marks />
            </>
          ) : null}
        </div>

        {board && presenting ? <Present plan={plan} canvas={canvas} /> : null}
        {board && !presenting ? (
          <>
            <Overlay />
            <Capture />
            {tools ? <Tools /> : null}
          </>
        ) : null}
        {presenting ? null : (
          <div className="pointer-events-none absolute inset-x-3 bottom-3 z-10 flex items-end gap-3">
            <ZoomBar plan={plan} canvas={canvas} refit={refit} undo={board} />
            {tools ? (
              <div className="flex min-w-0 flex-1 justify-center">
                <Say />
              </div>
            ) : null}
          </div>
        )}
        {board ? <Player plan={plan} /> : null}
        {live && board ? (
          <LiveGame plan={plan} {...(liveOwner ? { owner: liveOwner } : {})} />
        ) : null}
      </div>
    </Ctx.Provider>
  );
}

/** Glides the view onto what's picked (everything when nothing is), at 100% at most. */
function zoomToPicks(canvas: CanvasView, plan: PlanBoardState) {
  const el = canvas.box.current;
  if (!el) return;
  const s = plan.ui.getState();
  const boxes = shownBoxes(plan.act.layout().items, s.preview, s.measured);
  const picks = plan.act.pickedNow();
  const some = picks.length > 0 ? boxes.filter((p) => picks.includes(p.item.id)) : boxes;
  if (some.length === 0) return;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of some) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + p.w);
    y1 = Math.max(y1, p.y + p.h);
  }
  zoomToBox(canvas, { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }, 1);
}

/** Glides the view onto a box on the board, as big as fits, `maxK` at most. */
function zoomToBox(canvas: CanvasView, b: Box, maxK: number, pad = PAD) {
  const el = canvas.box.current;
  if (!el) return;
  const { width, height } = el.getBoundingClientRect();
  const k = clamp(
    Math.min((width - pad * 2) / Math.max(1, b.w), (height - pad * 2) / Math.max(1, b.h)),
    MIN_K,
    maxK,
  );
  canvas.touched.current = true;
  canvas.glideTo({ k, x: width / 2 - (b.x + b.w / 2) * k, y: height / 2 - (b.y + b.h / 2) * k });
}

/** What Present walks through: each frame in reading order, else the whole board. */
function presentSteps(plan: PlanBoardState): { title: string; box: Box }[] {
  const s = plan.ui.getState();
  const boxes = shownBoxes(plan.act.layout().items, s.preview, s.measured);
  const frames = boxes
    .filter((p) => p.item.type === "group")
    .sort((a, b) => (Math.abs(a.y - b.y) > 80 ? a.y - b.y : a.x - b.x));
  if (frames.length > 0) return frames.map((f) => ({ title: f.item.title || "Frame", box: f }));
  if (boxes.length === 0) return [];
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of boxes) {
    x0 = Math.min(x0, p.x);
    y0 = Math.min(y0, p.y);
    x1 = Math.max(x1, p.x + p.w);
    y1 = Math.max(y1, p.y + p.h);
  }
  return [{ title: "The board", box: { x: x0, y: y0, w: x1 - x0, h: y1 - y0 } }];
}

/**
 * Presenting: the board full screen, one frame at a time, in reading order. The arrow keys or
 * space step, Esc ends.
 */
function Present({ plan, canvas }: { plan: PlanBoardState; canvas: CanvasView }) {
  const at = useUi(plan, (s) => s.present ?? 0);
  const steps = useMemo(() => presentSteps(plan), [plan]);
  const step = steps[Math.min(at, steps.length - 1)];
  const go = (i: number) =>
    plan.ui.setState({ present: Math.max(0, Math.min(steps.length - 1, i)) });
  const end = () => plan.ui.setState({ present: null });

  // Once the board fills the screen, the view glides to the frame.
  useLayoutEffect(() => {
    if (!step) return;
    const frame = requestAnimationFrame(() => zoomToBox(canvas, step.box, 2, 56));
    return () => cancelAnimationFrame(frame);
  }, [step, canvas]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (e.key === "Escape") end();
      else if (e.key === "ArrowRight" || e.key === " " || e.key === "PageDown") go(at + 1);
      else if (e.key === "ArrowLeft" || e.key === "PageUp") go(at - 1);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });

  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center">
      <div data-ui className="pointer-events-auto">
        <FloatBar className="static bg-surface backdrop-blur-none">
          <ZoomButton label="Back" shortcut="←" disabled={at === 0} onClick={() => go(at - 1)}>
            <ArrowLeft className="size-3.5" />
          </ZoomButton>
          <span className="max-w-72 truncate px-2 text-xs text-fg">
            <span className="text-faint tabular-nums">
              {Math.min(at, steps.length - 1) + 1} / {steps.length}
            </span>{" "}
            · {step?.title}
          </span>
          <ZoomButton
            label="Next"
            shortcut="→"
            disabled={at >= steps.length - 1}
            onClick={() => go(at + 1)}
          >
            <ArrowRight className="size-3.5" />
          </ZoomButton>
          <FloatDivider />
          <ZoomButton label="End" shortcut="Esc" onClick={end}>
            <X className="size-3.5" />
          </ZoomButton>
        </FloatBar>
      </div>
    </div>
  );
}

/** The release plan board's dashed frame. */
function BoardFrame({ plan }: { plan: PlanBoardState }) {
  const { x, y, w, h } = plan.layout;
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute rounded-[var(--radius-sheet)] border border-line-2 border-dashed bg-surface/30"
      style={{ left: x, top: y, width: w, height: h }}
    />
  );
}

/** Fit, undo/redo and zoom, at the bottom left. */
function ZoomBar({
  plan,
  canvas,
  refit,
  undo,
}: {
  plan: PlanBoardState;
  canvas: CanvasView;
  refit: () => void;
  /** Undo and redo show (a board's edits). */
  undo: boolean;
}) {
  const pct = useView(canvas, (v) => Math.round(v.k * 100));
  return (
    <div data-ui className="pointer-events-auto shrink-0">
      <FloatBar className="static bg-surface backdrop-blur-none">
        <ZoomButton label="Show everything on the board" shortcut="⇧1" onClick={refit}>
          <CrosshairIcon className="size-3.5" />
        </ZoomButton>
        {undo ? (
          <ZoomButton
            label="Present: frame by frame, full screen"
            onClick={() => plan.ui.setState({ present: 0, editing: null })}
          >
            <Play className="size-3.5" />
          </ZoomButton>
        ) : null}
        {undo ? (
          <>
            <FloatDivider />
            <ZoomButton label="Undo" shortcut="⌘Z" disabled={!plan.canUndo} onClick={plan.act.undo}>
              <Undo2 className="size-3.5" />
            </ZoomButton>
            <ZoomButton
              label="Redo"
              shortcut="⇧⌘Z"
              disabled={!plan.canRedo}
              onClick={plan.act.redo}
            >
              <Redo2 className="size-3.5" />
            </ZoomButton>
          </>
        ) : null}
        <FloatDivider />
        <ZoomButton label="Zoom out" shortcut="−" onClick={() => canvas.zoom(1 / 1.25)}>
          −
        </ZoomButton>
        <Tooltip content="Click: 100% · Shift+1 shows everything" side="top">
          <button
            type="button"
            onClick={() => canvas.zoomTo(1)}
            className="h-6 w-11 rounded-[calc(var(--radius-control)-3px)] text-center font-mono text-2xs text-muted tabular-nums transition-colors duration-[var(--dur-fast)] hover:bg-surface-3 hover:text-fg"
          >
            {pct}%
          </button>
        </Tooltip>
        <ZoomButton label="Zoom in" shortcut="+" onClick={() => canvas.zoom(1.25)}>
          +
        </ZoomButton>
      </FloatBar>
    </div>
  );
}

function ZoomButton({
  label,
  shortcut,
  onClick,
  disabled,
  children,
}: {
  label: string;
  shortcut?: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Tooltip content={label} {...(shortcut ? { shortcut } : {})} side="top">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        disabled={disabled}
        className="grid size-6 place-items-center rounded-[calc(var(--radius-control)-3px)] text-md text-muted transition-colors duration-[var(--dur-fast)] hover:bg-surface-3 hover:text-fg disabled:opacity-40"
      >
        {children}
      </button>
    </Tooltip>
  );
}
