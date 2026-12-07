import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Board } from "@/generated/Board";
import type { BoardItem } from "@/generated/BoardItem";
import type { Task } from "@/generated/Task";
import { Button, IconButton } from "@/kit";
import { MaximizeIcon, X } from "@/kit/icons";
import { BoardCanvas, contentBounds, useCanvasFit, useCanvasView, usePlanBoard } from "./board";

/**
 * The task's sub-plan: its corner of the release's plan board, worked on the same as the main
 * board (changes save there). Notes on it are how the user comments on the task: its agent reads
 * them. Expand shows it over the whole releases area, with the tool bar.
 */
export function PlanCanvas({
  task,
  board,
  items,
}: {
  task: Task;
  board: Board;
  /** The sub-plan's items (`subPlan`). */
  items: BoardItem[];
}) {
  const canvas = useCanvasView(`task:${task.id}`);
  const sub = useMemo(() => ({ ...board, items, changed: [], removed: [] }), [board, items]);
  const plan = usePlanBoard(
    // The release's own board key, so what's changed here is saved to the plan board.
    { key: task.release, board: sub },
    0,
    canvas.viewCenter,
  );
  const { x, y, w, h } = contentBounds(plan.layout);
  const bounds = useMemo(() => ({ x, y, w, h }), [x, y, w, h]);
  const refit = useCanvasFit(canvas, bounds);
  /** Shown over the whole releases area instead of inside the task sheet. */
  const [full, setFull] = useState(false);
  // The board moves (not re-made) between here and the releases area, so its view and
  // listeners stay with it.
  const [host] = useState(() => document.createElement("div"));
  const slot = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const area = full ? document.getElementById("releases-body") : slot.current;
    host.className = full ? "absolute inset-0 z-30 flex" : "flex min-h-0 flex-1";
    area?.appendChild(host);
  }, [full, host]);
  useEffect(() => () => host.remove(), [host]);
  // Center the board each time it grows or shrinks.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when expanded or closed.
  useEffect(() => {
    requestAnimationFrame(refit);
  }, [full]);

  useEffect(() => {
    if (!full) return;
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setFull(false);
    };
    window.addEventListener("keydown", esc, true);
    return () => window.removeEventListener("keydown", esc, true);
  }, [full]);

  const groups = items.filter((i) => i.type === "group" && task.from.includes(i.id));
  const label = groups.length === 1 ? (groups[0]?.title ?? "") : "";

  const view = (
    <div
      className={
        full
          ? "relative flex min-h-0 flex-1 overflow-hidden bg-bg"
          : "relative flex min-h-0 flex-1 overflow-hidden rounded-[var(--radius-card)] border border-line"
      }
    >
      <BoardCanvas
        canvas={canvas}
        refit={refit}
        plan={plan}
        label={`${task.title} plan`}
        frame={false}
        tools={full}
      />

      <span className="pointer-events-none absolute top-2 left-2 z-10 max-w-[60%] truncate rounded-full bg-surface/90 px-2 py-0.5 text-2xs text-muted shadow-raised">
        Plan board{label ? ` · ${label}` : ""}
      </span>

      <div
        data-ui
        className="absolute top-2 right-2 z-10 rounded-[var(--radius-control)] border border-line bg-surface/90 p-0.5 shadow-raised"
      >
        {full ? (
          <IconButton icon={X} label="Close full screen" size="sm" onClick={() => setFull(false)} />
        ) : (
          <Button size="sm" variant="ghost" icon={MaximizeIcon} onClick={() => setFull(true)}>
            Expand
          </Button>
        )}
      </div>
    </div>
  );

  return (
    <div ref={slot} className="flex min-h-0 flex-1 flex-col">
      {createPortal(view, host)}
    </div>
  );
}
