import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/kit";
import { cn } from "@/lib/utils";
import { useBox } from "./GameFrame";

const MIN = 0.1;

/** Where the view is: zoom relative to fit, and the pan offset in CSS px. */
export interface PanZoomView {
  zoom: number;
  x: number;
  y: number;
}

/**
 * A canvas the game sits in that pans and zooms (Configs, doc 18): drag the empty space or
 * scroll to pan, pinch or Ctrl/⌘-scroll to zoom at the pointer, `Fit` to start over. The game
 * keeps its own pointer and wheel: only the space around it moves the view. `children` gets the
 * scale to draw at, so the frame stays sharp instead of being scaled as an image.
 */
export function PanZoom({
  width,
  height,
  fixed,
  inset = 0,
  max: MAX = 4,
  fitMax = 2,
  initial,
  onView,
  controls = true,
  locked = false,
  pad = 32,
  children,
  className,
}: {
  /** The content's size at scale 1 (CSS px, bezel included). */
  width: number;
  height: number;
  /** A set scale with no panning (Play's Fit/50%/100%): the space scrolls when it overflows. */
  fixed?: number | undefined;
  /** Space kept clear at the top (a panel floating there): the fit sits below it. */
  inset?: number;
  /** The largest scale zoom reaches. */
  max?: number;
  /** The largest scale `Fit` picks (small content stays small instead of filling the canvas). */
  fitMax?: number;
  /** The view to start from (one remembered from before), instead of fit. */
  initial?: PanZoomView | undefined;
  /** Hears every change of the view, to remember it. */
  onView?: ((view: PanZoomView) => void) | undefined;
  /** The zoom buttons in the corner (off where the space is small). */
  controls?: boolean;
  /** Always fit and centred: no pan or zoom (a small slot that shows the whole game). */
  locked?: boolean;
  /** The space kept around the content when it fits. */
  pad?: number;
  children: (scale: number) => ReactNode;
  className?: string;
}) {
  const [ref, box] = useBox<HTMLDivElement>();
  const [view, setView] = useState<PanZoomView>(initial ?? { zoom: 1, x: 0, y: 0 });
  const report = useRef(onView);
  report.current = onView;
  useEffect(() => {
    report.current?.(view);
  }, [view]);
  const drag = useRef<{ x: number; y: number; vx: number; vy: number } | null>(null);
  const inner = useRef<HTMLDivElement>(null);
  const fit = Math.max(
    MIN,
    Math.min((box.w - pad) / width, (box.h - pad - inset) / height, fitMax),
  );
  const at = locked ? { zoom: 1, x: 0, y: 0 } : view;
  const scale = fixed ?? Math.min(MAX, Math.max(MIN, fit * at.zoom));
  const left = fixed
    ? Math.max(16, (box.w - width * scale) / 2)
    : (box.w - width * scale) / 2 + at.x;
  const top = fixed
    ? Math.max(16, (box.h - height * scale) / 2)
    : inset + (box.h - inset - height * scale) / 2 + at.y;

  /** Zooms by `factor` keeping the point (`px`, `py`, relative to the canvas) where it is. */
  const zoomAt = (factor: number, px = box.w / 2, py = box.h / 2) =>
    setView((v) => {
      const from = Math.min(MAX, Math.max(MIN, fit * v.zoom));
      const to = Math.min(MAX, Math.max(MIN, from * factor));
      const k = to / from;
      // The offset from the centre scales around the point.
      const cx = px - box.w / 2;
      const cy = py - (box.h + inset) / 2;
      return { zoom: to / fit, x: cx - (cx - v.x) * k, y: cy - (cy - v.y) * k };
    });

  return (
    <div
      ref={ref}
      className={cn(
        "dot-grid relative min-h-0 min-w-0 flex-1 bg-bg",
        fixed ? "overflow-auto" : "touch-none overflow-hidden",
        !fixed && !locked && (drag.current ? "cursor-grabbing" : "cursor-grab"),
        className,
      )}
      onWheel={(e) => {
        if (fixed || locked) return;
        const r = e.currentTarget.getBoundingClientRect();
        if (e.ctrlKey || e.metaKey)
          zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
        else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }}
      onPointerDown={(e) => {
        // The empty canvas or the space between several frames (not the frames) starts a drag.
        const empty = e.target === e.currentTarget || e.target === inner.current;
        if (fixed || locked || !empty || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (d) setView((v) => ({ ...v, x: d.vx + e.clientX - d.x, y: d.vy + e.clientY - d.y }));
      }}
      onPointerUp={() => {
        drag.current = null;
      }}
    >
      <div
        ref={inner}
        className="absolute"
        style={{ left, top, ...(fixed ? { paddingBottom: 16, paddingRight: 16 } : {}) }}
      >
        {children(scale)}
      </div>
      <div
        hidden={!!fixed || locked || !controls}
        className="absolute right-2 bottom-2 flex items-center gap-0.5 rounded-[var(--radius-control)] border border-line bg-surface/90 p-0.5 shadow-raised"
      >
        <Button size="sm" variant="ghost" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.25)}>
          −
        </Button>
        <Button
          size="sm"
          variant="ghost"
          title="Fit"
          className="w-14 font-mono text-2xs"
          onClick={() => setView({ zoom: 1, x: 0, y: 0 })}
        >
          {Math.round(scale * 100)}%
        </Button>
        <Button size="sm" variant="ghost" aria-label="Zoom in" onClick={() => zoomAt(1.25)}>
          +
        </Button>
      </div>
    </div>
  );
}
