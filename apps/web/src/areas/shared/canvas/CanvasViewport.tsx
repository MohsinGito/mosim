import {
  type ReactNode,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Button, IconButton } from "@/kit";
import { Plus, ScalingIcon } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { fitBox, isMouseWheel, looksLikeTrackpad, type View, zoomAt } from "./view";

export type Backdrop = "panel" | "dark" | "light";

export const BACKDROPS: { value: Backdrop; label: string; className: string }[] = [
  { value: "panel", label: "Panel", className: "bg-surface-2" },
  { value: "dark", label: "Dark", className: "bg-black" },
  { value: "light", label: "Light", className: "bg-white" },
];

/** Whether a key event belongs to a text field or a dialog. */
export function typing(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return Boolean(el?.closest?.("input, textarea, select, [contenteditable=true], [role=dialog]"));
}

export interface CanvasHandle {
  /** Content point (world units) under a screen point. */
  toWorld: (clientX: number, clientY: number) => [number, number];
  fit: (animate: boolean) => void;
}

/**
 * The pan-and-zoom surface the Art editor and the character Scene share: content on a dot grid,
 * trackpad two fingers pan and pinch zooms, a mouse wheel zooms, space or the middle button drags
 * to pan, F fits, 1 shows actual size, +/- zoom. Content that handles its own drags stops the
 * pointer event; anything else that reaches the surface pans it. Floating panels go in
 * `palette` (top left), `info` (bottom right) and `bar` (bottom centre); the zoom sits bottom left.
 * The wheel over an element marked `data-scroll` scrolls it instead.
 */
export function CanvasViewport({
  label,
  fitKey,
  ready = true,
  unit = 1,
  cursor,
  palette,
  info,
  bar,
  overlay,
  onBackground,
  handle,
  children,
}: {
  label: string;
  /** Fits once per key, when `ready`. */
  fitKey: string;
  ready?: boolean;
  /** Screen pixels per content unit at zoom 1 (for the % read-out and actual size). */
  unit?: number;
  /** Cursor class when not panning. */
  cursor?: string | undefined;
  palette?: ReactNode;
  info?: ReactNode;
  bar?: ReactNode;
  /** More floating things, in viewport space. */
  overlay?: ReactNode;
  /** A pointer down on empty canvas (before it pans): deselect. */
  onBackground?: () => void;
  handle?: React.Ref<CanvasHandle>;
  children: (view: View) => ReactNode;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>({ x: 0, y: 0, z: 1 });
  const [glide, setGlide] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const lastTrackpad = useRef(0);
  const fittedFor = useRef("");
  // Whether the user moved the view since the last fit; until then a resize (the dock opening)
  // fits again, so the content stays centred.
  const touched = useRef(false);
  const viewRef = useRef(view);
  viewRef.current = view;
  const pixels = view.z * unit;

  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitView = useCallback(
    (animate: boolean) => {
      const el = layer.current;
      if (size.w === 0 || !el) return;
      setGlide(animate);
      touched.current = false;
      // Room below for the bar.
      const box = { x: 0, y: 0, w: el.offsetWidth, h: el.offsetHeight };
      const v = fitBox(box, size.w, size.h - 72, 56, 1.5);
      setView({ ...v, y: v.y + 8 });
    },
    [size.w, size.h],
  );
  useLayoutEffect(() => {
    if (!ready || size.w === 0 || fittedFor.current === fitKey) return;
    fittedFor.current = fitKey;
    fitView(false);
  }, [ready, size.w, fitKey, fitView]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit on a resize only
  useLayoutEffect(() => {
    if (ready && fittedFor.current === fitKey && !touched.current) fitView(false);
  }, [size.w, size.h]);

  useImperativeHandle(
    handle,
    () => ({
      toWorld: (cx, cy) => {
        const r = viewport.current?.getBoundingClientRect();
        const v = viewRef.current;
        return [(cx - (r?.left ?? 0) - v.x) / v.z, (cy - (r?.top ?? 0) - v.y) / v.z];
      },
      fit: fitView,
    }),
    [fitView],
  );

  const zoomBy = (factor: number) => {
    touched.current = true;
    setGlide(true);
    setView((v) => zoomAt(v, factor, size.w / 2, size.h / 2));
  };
  const actual = () => {
    touched.current = true;
    setGlide(true);
    setView((v) => zoomAt(v, 1 / unit / v.z, size.w / 2, size.h / 2));
  };

  useEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      // A floating strip that scrolls itself (`data-scroll`) keeps its wheel.
      if (e.target instanceof Element && e.target.closest("[data-scroll]")) return;
      const now = performance.now();
      if (looksLikeTrackpad(e)) lastTrackpad.current = now;
      const mouse = isMouseWheel(e, now - lastTrackpad.current);
      e.preventDefault();
      touched.current = true;
      setGlide(false);
      const rect = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey || (mouse && !e.shiftKey)) {
        const step = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY;
        const factor = Math.exp(-step * (e.ctrlKey && !mouse ? 0.01 : 0.0015));
        setView((v) => zoomAt(v, factor, e.clientX - rect.left, e.clientY - rect.top));
      } else if (mouse) {
        setView((v) => ({ ...v, x: v.x - (e.deltaX || e.deltaY) }));
      } else {
        setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, []);

  // F fits, 1 actual size, +/- zoom, space-drag pans.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (typing(e.target) || e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === " ") setSpaceHeld(true);
      else if (k === "f") fitView(true);
      else if (k === "1") actual();
      else if (k === "=" || k === "+") zoomBy(1.25);
      else if (k === "-") zoomBy(0.8);
      else return;
      e.preventDefault();
    };
    const up = (e: KeyboardEvent) => e.key === " " && setSpaceHeld(false);
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  });

  const pan = (e: React.PointerEvent) => {
    e.preventDefault();
    setGlide(false);
    const from = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    const drag = (ev: PointerEvent) => {
      touched.current = true;
      setView((v) => ({
        ...v,
        x: from.vx + ev.clientX - from.x,
        y: from.vy + ev.clientY - from.y,
      }));
    };
    const up = () => {
      window.removeEventListener("pointermove", drag);
      window.removeEventListener("pointerup", up);
    };
    window.addEventListener("pointermove", drag);
    window.addEventListener("pointerup", up);
  };

  const floating = (t: EventTarget) =>
    Boolean((t as HTMLElement).closest("button, input, textarea, [data-float]"));
  const dot = 24 * view.z;

  return (
    <div
      ref={viewport}
      role="application"
      aria-label={label}
      className={cn(
        "relative min-h-0 min-w-0 flex-1 touch-none overflow-hidden bg-bg-2 select-none",
        spaceHeld ? "cursor-grab active:cursor-grabbing" : (cursor ?? "cursor-grab"),
      )}
      style={{
        backgroundImage:
          "radial-gradient(color-mix(in srgb, var(--line) 60%, transparent) 1px, transparent 1px)",
        backgroundSize: `${dot}px ${dot}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      // Space or the middle button pans over anything.
      onPointerDownCapture={(e) => {
        if (floating(e.target)) return;
        if (e.button === 1 || (e.button === 0 && spaceHeld)) {
          e.stopPropagation();
          pan(e);
        }
      }}
      onPointerDown={(e) => {
        if (floating(e.target) || e.button !== 0) return;
        onBackground?.();
        pan(e);
      }}
    >
      <div
        ref={layer}
        className={cn(
          "absolute top-0 left-0 w-max origin-top-left",
          glide && "transition-transform duration-300 ease-out",
          !ready && "invisible",
        )}
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.z})` }}
        onTransitionEnd={() => setGlide(false)}
      >
        {children(view)}
      </div>

      {palette ? (
        <div
          data-float
          className="absolute top-3 left-3 z-20 flex cursor-default flex-col items-center gap-0.5 rounded-[var(--radius-card)] border border-line-2 bg-surface p-1 shadow-float"
        >
          {palette}
        </div>
      ) : null}

      {bar ? (
        <div
          data-float
          className="pointer-events-none absolute right-[17.5rem] bottom-4 left-48 z-20 flex cursor-default justify-center *:pointer-events-auto"
        >
          {bar}
        </div>
      ) : null}

      {overlay}

      {info ? (
        <div
          data-float
          className="absolute right-4 bottom-4 z-20 flex cursor-default flex-col items-end gap-2"
        >
          {info}
        </div>
      ) : null}

      <div data-float className="absolute bottom-4 left-4 z-20 cursor-default">
        <div className="flex items-center gap-0.5 rounded-[var(--radius-card)] border border-line-2 bg-surface p-1 shadow-float">
          <Button variant="ghost" aria-label="Zoom out" onClick={() => zoomBy(0.8)}>
            −
          </Button>
          <button
            type="button"
            title="Actual size (1)"
            onClick={actual}
            className="w-12 rounded-[var(--radius-control)] py-1 text-center text-sm text-muted tabular-nums hover:bg-surface-3 hover:text-fg"
          >
            {Math.round(pixels * 100)}%
          </button>
          <IconButton tooltipSide="top" icon={Plus} label="Zoom in" onClick={() => zoomBy(1.25)} />
          <IconButton
            tooltipSide="top"
            icon={ScalingIcon}
            label="Fit"
            shortcut="F"
            onClick={() => fitView(true)}
          />
        </div>
      </div>
    </div>
  );
}
