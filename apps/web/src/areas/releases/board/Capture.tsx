import type { PointerEvent as ReactPointerEvent } from "react";
import { cn } from "@/lib/utils";
import type { Mark, Point } from "../plan";
import { useBoard } from "./Canvas";
import { distanceToLine, itemAt, routeArrows, shownBoxes } from "./geometry";
import { startGesture } from "./gesture";
import { useUi } from "./state";

/** The eraser's cursor: a small ring. */
const ERASER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><circle cx="8" cy="8" r="6" fill="white" fill-opacity="0.6" stroke="black" stroke-width="1.25"/></svg>',
)}") 8 8, cell`;

/**
 * Catches the pointer over the whole canvas while a tool other than Select is on: the hand pans,
 * Note and Text place one, Draw, Box and Arrow draw, Group frames, the eraser fades what it touches
 * and takes it all off as one step when it lifts. Escape cancels any of them.
 */
export function Capture() {
  const { plan, canvas } = useBoard();
  const { act, ui } = plan;
  const space = useUi(plan, (s) => s.space);
  const chosen = useUi(plan, (s) => s.tool);
  const tool = space ? "hand" : chosen;
  if (tool === "select") return null;

  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && !(tool === "hand" && e.button === 1)) return;
    e.stopPropagation();
    const { toCanvas } = canvas;
    const from = toCanvas(e.clientX, e.clientY);
    const s0 = ui.getState();

    if (tool === "hand") {
      let last: Point = [0, 0];
      startGesture(e, {
        onMove: (m) => {
          canvas.pan(m.dx - last[0], m.dy - last[1]);
          last = [m.dx, m.dy];
        },
      });
      return;
    }

    if (tool === "note" || tool === "text") {
      // On release, not press: the press would take the focus straight back off the new box.
      startGesture(e, {
        onEnd: () => {
          act.startDraft(tool, from);
          if (!ui.getState().locked) act.setTool("select");
        },
      });
      return;
    }

    if (tool === "eraser") {
      // What it touches fades; it all goes when the eraser lifts, as one undo step.
      const boxes = shownBoxes(act.layout().items, s0.preview, s0.measured);
      const byId = new Map(boxes.map((p) => [p.item.id, p]));
      const routes = routeArrows(
        act.items().filter((i) => i.type === "arrow"),
        (id) => byId.get(id),
      );
      const hit = new Set<string>();
      const rub = (p: Point) => {
        const k = canvas.getView().k;
        // A group goes only by its own Delete: rubbing out inside it takes what's there.
        let id = itemAt(boxes, p, false)?.item.id;
        if (!id)
          for (const [aid, r] of routes)
            if (distanceToLine(r.samples, p) <= 8 / k) {
              id = aid;
              break;
            }
        if (id && !hit.has(id)) {
          hit.add(id);
          ui.setState({ erasing: [...hit] });
        }
      };
      rub(from);
      startGesture(e, {
        onMove: (m) => {
          for (const pe of m.points) rub(toCanvas(pe.clientX, pe.clientY));
        },
        onEnd: () => {
          ui.setState({ erasing: [] });
          act.remove([...hit]);
        },
        onCancel: () => ui.setState({ erasing: [] }),
      });
      return;
    }

    // Draw, Box, Arrow, Group: a mark that follows the pointer.
    const mark: Mark =
      tool === "draw"
        ? { kind: "stroke", points: [from], ink: s0.ink, width: s0.width }
        : {
            kind: tool === "group" ? "box" : tool,
            from,
            to: from,
            ink: tool === "group" ? "fg" : s0.ink,
            width: tool === "group" ? 2 : s0.width,
          };
    if (tool === "draw") act.holdPen();
    ui.setState((s) => ({ marks: [...s.marks, mark] }));
    const dropMark = () => ui.setState((s) => ({ marks: s.marks.filter((m) => m !== current) }));
    let current = mark;
    const replace = (next: Mark) => {
      ui.setState((s) => ({ marks: s.marks.map((m) => (m === current ? next : m)) }));
      current = next;
    };

    startGesture(e, {
      onMove: (m) => {
        if (current.kind === "stroke") {
          const k = canvas.getView().k;
          const pts = current.points.slice();
          for (const pe of m.points) {
            const p = toCanvas(pe.clientX, pe.clientY);
            const prev = pts[pts.length - 1];
            // Points closer than a screen pixel add nothing but weight.
            if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) * k < 1.5) continue;
            pts.push(p);
          }
          replace({ ...current, points: pts });
        } else {
          replace({ ...current, to: toCanvas(m.e.clientX, m.e.clientY) });
        }
      },
      onEnd: (_moved, up) => {
        if (tool === "draw") {
          act.restPen();
          return;
        }
        const to = toCanvas(up.clientX, up.clientY);
        const tiny = Math.hypot(to[0] - from[0], to[1] - from[1]) * canvas.getView().k < 6;
        const s = ui.getState();
        const boxes = shownBoxes(act.layout().items, s.preview, s.measured);
        const a = itemAt(boxes, from)?.item.id;
        const b = itemAt(boxes, to)?.item.id;
        if (tiny) {
          dropMark();
        } else if (tool === "group") {
          // A named frame: what's inside belongs together. Its name is typed next.
          dropMark();
          if (!ui.getState().locked) act.setTool("select");
          act.addGroup(
            [Math.round(Math.min(from[0], to[0])), Math.round(Math.min(from[1], to[1]))],
            [
              Math.max(120, Math.round(Math.abs(to[0] - from[0]))),
              Math.max(80, Math.round(Math.abs(to[1] - from[1]))),
            ],
          );
        } else if (tool === "arrow" && a && b && a !== b) {
          // From one thing to another: a relation, its word typed next.
          dropMark();
          if (!ui.getState().locked) act.setTool("select");
          act.connect(a, b);
        } else {
          void act.saveMarks();
        }
      },
      onCancel: dropMark,
    });
  };

  return (
    <div
      data-ui
      role="presentation"
      className={cn(
        "absolute inset-0 z-[1] touch-none",
        tool === "hand" && "cursor-grab active:cursor-grabbing",
        (tool === "draw" || tool === "box" || tool === "arrow" || tool === "group") &&
          "cursor-crosshair",
        (tool === "note" || tool === "text") && "cursor-text",
      )}
      style={tool === "eraser" ? { cursor: ERASER_CURSOR } : undefined}
      onPointerDown={down}
    />
  );
}
