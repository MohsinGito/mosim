import { useMemo } from "react";
import { markPath } from "../plan";
import { usePointing } from "../pointing";
import { useBoard } from "./Canvas";
import { facing, normalOf, routeArrows, routeBetween } from "./geometry";
import { useShownBoxes, useUi } from "./state";

const NONE: string[] = [];
const inkColor = (ink: string) => `var(--${ink})`;

/**
 * The board's arrows, the one being pulled, and the marks being drawn (canvas units). Arrows
 * follow their ends live while items move or resize.
 */
export function Arrows() {
  const { plan } = useBoard();
  const { act, ui, key } = plan;
  const boxes = useShownBoxes(plan);
  const picks = usePointing((s) => s.picks[key] ?? NONE);
  const erasing = useUi(plan, (s) => s.erasing);
  const link = useUi(plan, (s) => s.link);
  const tool = useUi(plan, (s) => s.tool);

  const arrows = useMemo(() => plan.board.items.filter((i) => i.type === "arrow"), [plan.board]);
  const hover = useUi(plan, (s) => s.hover);
  const routes = useMemo(() => {
    const byId = new Map(boxes.map((p) => [p.item.id, p]));
    return routeArrows(arrows, (id) => byId.get(id));
  }, [arrows, boxes]);
  // Arrows from one group to another cross the board: faint until one of their ends is pointed at.
  const crossing = useMemo(() => {
    const groups = boxes.filter((p) => p.item.type === "group");
    const groupOf = (id: string | undefined) => {
      const p = boxes.find((b) => b.item.id === id);
      if (!p) return undefined;
      const [cx, cy] = [p.x + p.w / 2, p.y + p.h / 2];
      let best: (typeof groups)[number] | undefined;
      for (const g of groups)
        if (g !== p && cx >= g.x && cx <= g.x + g.w && cy >= g.y && cy <= g.y + g.h)
          if (!best || g.w * g.h < best.w * best.h) best = g;
      return best?.item.id;
    };
    return new Set(arrows.filter((a) => groupOf(a.from) !== groupOf(a.to)).map((a) => a.id));
  }, [arrows, boxes]);

  const pull = useMemo(() => {
    if (!link) return null;
    const target = link.target ? boxes.find((p) => p.item.id === link.target) : undefined;
    const from = boxes.find((p) => p.item.id === link.from);
    if (target && from) {
      const [, side] = facing(from, target);
      const tip = {
        top: [target.x + target.w / 2, target.y],
        bottom: [target.x + target.w / 2, target.y + target.h],
        left: [target.x, target.y + target.h / 2],
        right: [target.x + target.w, target.y + target.h / 2],
      }[side] as [number, number];
      return { route: routeBetween(link.a, normalOf(link.side), tip, normalOf(side)), target };
    }
    return { route: routeBetween(link.a, normalOf(link.side), link.b), target: null };
  }, [link, boxes]);

  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
      width={1}
      height={1}
    >
      {arrows.map((a) => {
        const r = routes.get(a.id);
        if (!r) return null;
        const on = picks.includes(a.id);
        const color = on ? "var(--accent)" : "var(--muted)";
        const ends = [a.id, a.from, a.to];
        const faint =
          crossing.has(a.id) && !ends.some((id) => id && (id === hover || picks.includes(id)));
        const words = faint ? "" : [a.relation, a.label].filter(Boolean).join(" · ");
        return (
          <g
            key={a.id}
            className="transition-opacity duration-[var(--dur-fast)]"
            opacity={erasing.includes(a.id) ? 0.3 : faint ? 0.15 : 1}
          >
            {/* A wider, unseen line to click: picks the arrow (Delete takes it off); a
                double-click types its word. */}
            {/* biome-ignore lint/a11y/noStaticElementInteractions: a line on the canvas, picked with the pointer like the board's items. */}
            <path
              data-node
              d={r.d}
              fill="none"
              stroke="transparent"
              style={{ strokeWidth: "calc(14px * var(--inv-k, 1))" }}
              pointerEvents={tool === "select" ? "stroke" : "none"}
              className="cursor-pointer"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                if (e.shiftKey) act.togglePick(a.id);
                else act.setPicked(a.id);
              }}
              onPointerEnter={() => ui.setState({ hover: a.id })}
              onPointerLeave={() => ui.setState((s) => (s.hover === a.id ? { hover: null } : s))}
              onDoubleClick={() => {
                act.setPicked(a.id);
                ui.setState({ editing: a.id });
              }}
            />
            <path
              d={r.d}
              fill="none"
              stroke={color}
              strokeWidth={on ? 2.25 : 1.75}
              strokeLinecap="round"
            />
            <path d={r.head} fill={color} stroke={color} strokeWidth={1} strokeLinejoin="round" />
            {words ? (
              <text
                x={r.mid[0]}
                y={r.mid[1]}
                dy="0.35em"
                textAnchor="middle"
                fill={on ? "var(--accent)" : "var(--fg)"}
                stroke="var(--bg-2)"
                strokeWidth={5}
                strokeLinejoin="round"
                paintOrder="stroke"
                fontSize={12}
                fontWeight={500}
              >
                {words}
              </text>
            ) : null}
          </g>
        );
      })}
      {pull ? (
        <g>
          {pull.target ? (
            <rect
              x={pull.target.x - 4}
              y={pull.target.y - 4}
              width={pull.target.w + 8}
              height={pull.target.h + 8}
              rx={8}
              fill="none"
              stroke="var(--accent)"
              style={{ strokeWidth: "calc(2px * var(--inv-k, 1))" }}
            />
          ) : null}
          <path
            d={pull.route.d}
            fill="none"
            stroke="var(--accent)"
            strokeWidth={2}
            strokeDasharray={pull.target ? undefined : "6 4"}
            strokeLinecap="round"
          />
          <path d={pull.route.head} fill="var(--accent)" />
        </g>
      ) : null}
    </svg>
  );
}

/**
 * The marks being drawn, on their own layer: a pen stroke redraws only itself on every frame,
 * not the board's arrows.
 */
export function Marks() {
  const { plan } = useBoard();
  const marks = useUi(plan, (s) => s.marks);
  if (marks.length === 0) return null;
  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute top-0 left-0 overflow-visible"
      width={1}
      height={1}
    >
      {marks.map((m, i) => (
        <path
          // biome-ignore lint/suspicious/noArrayIndexKey: marks only grow while drawing.
          key={i}
          d={markPath(m)}
          fill="none"
          stroke={inkColor(m.ink)}
          strokeWidth={m.width}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ))}
    </svg>
  );
}
