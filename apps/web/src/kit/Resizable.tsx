import {
  type CSSProperties,
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useState,
} from "react";
import { clamp, cn } from "@/lib/utils";

const KEY = "mosim.panelSizes";

function loadSizes(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, number>;
  } catch {
    return {};
  }
}

function saveSize(id: string, size: number) {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...loadSizes(), [id]: size }));
  } catch {
    // Storage is full or blocked: the size just doesn't stick.
  }
}

/**
 * A panel with a fixed size the user can drag from one edge: side bars, docks, bottom panels.
 * `edge` is the side the handle sits on (`left` for a right-hand panel, `top` for a bottom panel).
 * The size is kept per machine under `id`; double-click the handle to reset it.
 */
export function Resizable({
  id,
  edge,
  size,
  min,
  max,
  as: Comp = "div",
  className,
  outerClassName,
  fill = false,
  children,
  ...rest
}: {
  id: string;
  edge: "left" | "right" | "top" | "bottom";
  size: number;
  min: number;
  max: number;
  as?: ElementType;
  className?: string;
  /** Classes on the wrapper that carries the size (for example `hidden xl:flex`). */
  outerClassName?: string;
  /** Takes all the room there is, its size kept for later, and can't be dragged meanwhile. */
  fill?: boolean;
  children: ReactNode;
} & Omit<HTMLAttributes<HTMLElement>, "className" | "children">) {
  const [current, setCurrent] = useState(() => clamp(loadSizes()[id] ?? size, min, max));
  const [dragging, setDragging] = useState(false);
  const horizontal = edge === "left" || edge === "right";

  const onPointerDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      const handle = e.currentTarget;
      handle.setPointerCapture(e.pointerId);
      const start = horizontal ? e.clientX : e.clientY;
      // Dragging toward the panel's inside shrinks it.
      const sign = edge === "left" || edge === "top" ? -1 : 1;
      const from = clamp(current, min, max);
      let last = from;
      setDragging(true);
      const prevCursor = document.body.style.cursor;
      document.body.style.cursor = horizontal ? "col-resize" : "row-resize";
      const move = (ev: PointerEvent) => {
        const pos = horizontal ? ev.clientX : ev.clientY;
        last = clamp(from + sign * (pos - start), min, max);
        setCurrent(last);
      };
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        handle.removeEventListener("pointercancel", up);
        document.body.style.cursor = prevCursor;
        setDragging(false);
        saveSize(id, last);
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
      handle.addEventListener("pointercancel", up);
    },
    [current, edge, horizontal, id, max, min],
  );

  const reset = () => {
    const next = clamp(size, min, max);
    setCurrent(next);
    saveSize(id, next);
  };

  // A smaller `max` since (a narrower window) wins over the size kept.
  const shown = clamp(current, min, max);
  const style: CSSProperties = horizontal ? { width: shown } : { height: shown };
  return (
    <div
      className={cn("relative flex min-h-0 min-w-0 shrink-0", fill && "flex-1", outerClassName)}
      style={fill ? undefined : style}
    >
      <Comp className={cn("min-h-0 min-w-0 flex-1", className)} {...rest}>
        {children}
      </Comp>
      {fill ? null : (
        // biome-ignore lint/a11y/useSemanticElements: a draggable splitter, not a static <hr>.
        <div
          role="separator"
          aria-orientation={horizontal ? "vertical" : "horizontal"}
          aria-valuenow={shown}
          aria-valuemin={min}
          aria-valuemax={max}
          tabIndex={-1}
          title="Drag to resize · double-click to reset"
          onPointerDown={onPointerDown}
          onDoubleClick={reset}
          className={cn(
            "absolute z-10 touch-none select-none after:absolute after:bg-accent after:opacity-0 after:transition-opacity after:duration-[var(--dur-fast)] hover:after:opacity-100",
            dragging && "after:opacity-100",
            horizontal
              ? "inset-y-0 w-2 cursor-col-resize after:inset-y-0 after:left-[3px] after:w-0.5"
              : "inset-x-0 h-2 cursor-row-resize after:inset-x-0 after:top-[3px] after:h-0.5",
            edge === "left" && "-left-1",
            edge === "right" && "-right-1",
            edge === "top" && "-top-1",
            edge === "bottom" && "-bottom-1",
          )}
        />
      )}
    </div>
  );
}
