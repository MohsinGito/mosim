import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { formatTick, niceTicks } from "../../run/model";

const HEIGHT = 300;
const PAD = { top: 20, right: 20, bottom: 40, left: 60 };
/** Markers only while they stay readable; past this, drag anywhere picks the nearest level. */
const MAX_MARKERS = 60;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry?.contentRect.width ?? 0));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width] as const;
}

/**
 * One curve column as a line you can drag (doc 17): points move up and down, x stays. The
 * reference's values (the "ghost") show dashed behind ours, and the values before Mosim's last
 * change (`before`) faint. A crosshair reads out the level.
 */
export function CurveEditor({
  xs,
  values,
  ghost,
  before,
  xLabel,
  yLabel,
  readOnly,
  onChange,
  onCommit,
}: {
  xs: number[];
  values: number[];
  ghost?: number[] | undefined;
  before?: number[] | undefined;
  xLabel: string;
  yLabel: string;
  readOnly?: boolean;
  onChange: (values: number[]) => void;
  onCommit: (values: number[]) => void;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const drag = useRef<{ index: number; values: number[] } | null>(null);
  const n = xs.length;
  const all = [...values, ...(ghost ?? []), ...(before ?? [])].filter(Number.isFinite);
  const max = Math.max(1, ...all);
  const min = Math.min(0, ...all);
  const ticks = useMemo(() => niceTicks(min, max * 1.05), [min, max]);
  const top = ticks[ticks.length - 1] ?? max;
  const bottom = ticks[0] ?? 0;
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const x0 = xs[0] ?? 0;
  const x1 = xs[n - 1] ?? 1;
  const xAt = (x: number) => PAD.left + (x1 === x0 ? plotW / 2 : ((x - x0) / (x1 - x0)) * plotW);
  const yAt = (v: number) => PAD.top + plotH - ((v - bottom) / (top - bottom || 1)) * plotH;
  const valueAt = (py: number) => bottom + ((PAD.top + plotH - py) / plotH) * (top - bottom);
  const path = (vs: number[]) =>
    xs.map((x, i) => `${i ? "L" : "M"}${xAt(x).toFixed(1)},${yAt(vs[i] ?? 0).toFixed(1)}`).join("");

  const local = (e: React.PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { px: e.clientX - r.left, py: e.clientY - r.top };
  };
  const nearest = (px: number) => {
    let best = 0;
    let dist = Number.POSITIVE_INFINITY;
    xs.forEach((x, i) => {
      const d = Math.abs(xAt(x) - px);
      if (d < dist) {
        dist = d;
        best = i;
      }
    });
    return best;
  };
  const move = (py: number) => {
    const d = drag.current;
    if (!d) return;
    const next = d.values.slice();
    const raw = Math.max(0, valueAt(py));
    // Snap to whole numbers once they're big enough to read as such.
    next[d.index] = raw >= 10 ? Math.round(raw) : Math.round(raw * 10) / 10;
    d.values = next;
    onChange(next);
  };

  const hx = hover === null ? undefined : xs[hover];
  return (
    <div ref={ref} className="relative w-full select-none">
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`${yLabel} by ${xLabel}`}
        className={cn("block touch-none", !readOnly && "cursor-ns-resize")}
        onPointerDown={(e) => {
          if (readOnly || n === 0) return;
          const { px, py } = local(e);
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { index: nearest(px), values: values.slice() };
          move(py);
        }}
        onPointerMove={(e) => {
          const { px, py } = local(e);
          if (drag.current) move(py);
          else if (n > 0) setHover(nearest(px));
        }}
        onPointerUp={() => {
          const d = drag.current;
          drag.current = null;
          if (d) onCommit(d.values);
        }}
        onPointerLeave={() => !drag.current && setHover(null)}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={PAD.left + plotW}
              y1={yAt(t)}
              y2={yAt(t)}
              stroke={t === bottom ? "var(--line-2)" : "var(--line)"}
              strokeWidth={1}
            />
            <text
              x={PAD.left - 8}
              y={yAt(t)}
              dy="0.32em"
              textAnchor="end"
              className="fill-[var(--faint)] text-2xs tabular-nums"
            >
              {formatTick(t, top)}
            </text>
          </g>
        ))}
        {xTicks(x0, x1).map((x) => (
          <text
            key={x}
            x={xAt(x)}
            y={HEIGHT - 22}
            textAnchor={x === x0 ? "start" : x === x1 ? "end" : "middle"}
            className="fill-[var(--faint)] text-2xs tabular-nums"
          >
            {x}
          </text>
        ))}
        <text
          x={PAD.left + plotW}
          y={HEIGHT - 6}
          textAnchor="end"
          className="fill-[var(--faint)] text-2xs"
        >
          {xLabel}
        </text>
        <text
          x={14}
          y={PAD.top + plotH / 2}
          textAnchor="middle"
          transform={`rotate(-90 14 ${PAD.top + plotH / 2})`}
          className="fill-[var(--faint)] text-2xs"
        >
          {yLabel}
        </text>
        {ghost ? (
          <path
            d={path(ghost)}
            fill="none"
            stroke="var(--muted)"
            strokeWidth={1.5}
            strokeDasharray="4 4"
            opacity={0.55}
          />
        ) : null}
        {before ? (
          <path
            d={path(before)}
            fill="none"
            stroke="var(--iris)"
            strokeWidth={1.5}
            opacity={0.55}
          />
        ) : null}
        <path
          d={path(values)}
          fill="none"
          stroke="var(--accent)"
          strokeWidth={2.2}
          strokeLinejoin="round"
          strokeLinecap="round"
        />
        {n <= MAX_MARKERS
          ? xs.map((x, i) => (
              <circle
                key={x}
                cx={xAt(x)}
                cy={yAt(values[i] ?? 0)}
                r={3.5}
                fill="var(--surface)"
                stroke="var(--accent)"
                strokeWidth={1.6}
              />
            ))
          : null}
        {hover !== null && hx !== undefined ? (
          <>
            <line
              x1={xAt(hx)}
              x2={xAt(hx)}
              y1={PAD.top}
              y2={PAD.top + plotH}
              stroke="var(--muted)"
              strokeDasharray="3 3"
            />
            <circle
              cx={xAt(hx)}
              cy={yAt(values[hover] ?? 0)}
              r={6}
              fill="var(--accent)"
              stroke="var(--surface)"
              strokeWidth={2}
            />
          </>
        ) : null}
      </svg>
      {hover !== null && hx !== undefined ? (
        <div
          className="pointer-events-none absolute rounded-[var(--radius-control)] border border-line-2 bg-surface-3 px-2.5 py-1.5 text-xs shadow-raised"
          style={{
            left: Math.min(Math.max(xAt(hx) + 10, 0), Math.max(width - 180, 0)),
            top: Math.min(Math.max(yAt(values[hover] ?? 0) - 58, 0), HEIGHT - 80),
          }}
        >
          <div className="text-muted capitalize">
            {xLabel} {hx}
          </div>
          <div className="font-semibold tabular-nums text-fg">
            {(values[hover] ?? 0).toLocaleString("en-US")} {yLabel}
            {before?.[hover] !== undefined && before[hover] !== values[hover] ? (
              <span className="font-medium text-ok">
                {" "}
                (was {(before[hover] ?? 0).toLocaleString("en-US")})
              </span>
            ) : null}
          </div>
          {ghost?.[hover] !== undefined ? (
            <div className="tabular-nums text-muted">
              reference {(ghost[hover] ?? 0).toLocaleString("en-US")}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** The first and last x, and round steps between them. */
function xTicks(x0: number, x1: number): number[] {
  const span = x1 - x0;
  if (span <= 0) return [x0];
  const step =
    [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((s) => span / s <= 8) ?? 1000;
  const out = [x0];
  for (let x = Math.ceil((x0 + 1) / step) * step; x < x1; x += step) {
    if (x - x0 >= step / 2 && x1 - x >= step / 2) out.push(x);
  }
  out.push(x1);
  return out;
}
