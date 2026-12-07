import { useEffect, useId, useMemo, useRef, useState } from "react";
import { formatTick, niceTicks } from "../../run/model";
import { fmt } from "./sim";

const HEIGHT = 250;
const PAD = { top: 26, right: 16, bottom: 30, left: 48 };
/** Purchase labels closer than this to the last one shown are left as dots only. */
const LABEL_GAP = 90;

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
 * One currency by day (doc 28, R9): a filled line, a dot on the day each thing is first bought,
 * and a readout under the pointer. `asTable` shows the numbers instead.
 */
export function DayChart({
  values,
  unit,
  color,
  marks,
  asTable,
}: {
  /** The balance at the end of day 1, 2, … */
  values: number[];
  unit: string;
  color: string;
  marks: { day: number; label: string }[];
  asTable: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const fill = useId();
  const n = values.length;
  const max = Math.max(1, ...values);
  const min = Math.min(0, ...values);
  const ticks = useMemo(() => niceTicks(min, max), [min, max]);
  const top = ticks[ticks.length - 1] ?? max;
  const bottom = ticks[0] ?? 0;
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const xAt = (i: number) => PAD.left + (n <= 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const yAt = (v: number) => PAD.top + plotH - ((v - bottom) / (top - bottom || 1)) * plotH;
  const line = values.map((v, i) => `${i ? "L" : "M"}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`);
  const area = `${line.join("")}L${xAt(n - 1).toFixed(1)},${yAt(bottom)}L${xAt(0)},${yAt(bottom)}Z`;
  // Day labels: the first, the last, and a few round days between.
  const step = n <= 10 ? 1 : n <= 30 ? 5 : n <= 90 ? 10 : 30;
  const days = [1, ...Array.from({ length: Math.floor(n / step) }, (_, k) => (k + 1) * step)]
    .filter((d, i, all) => d <= n && all.indexOf(d) === i)
    .filter((d) => n - d >= step / 2 || d === n);
  if (!days.includes(n)) days.push(n);
  let lastLabel = Number.NEGATIVE_INFINITY;
  const shown = marks
    .filter((m) => m.day >= 1 && m.day <= n)
    .sort((a, b) => a.day - b.day)
    .map((m) => {
      const x = xAt(m.day - 1);
      const labelled = x - lastLabel >= LABEL_GAP;
      if (labelled) lastLabel = x;
      return { ...m, x, labelled };
    });

  if (asTable) {
    return (
      <div className="max-h-[250px] overflow-auto">
        <table className="w-full text-sm tabular-nums">
          <thead className="sticky top-0 bg-surface text-left text-xs text-faint">
            <tr>
              <th className="h-7 px-3.5 font-medium">Day</th>
              <th className="h-7 px-3.5 text-right font-medium">{unit}</th>
              <th className="h-7 px-3.5 font-medium">First bought</th>
            </tr>
          </thead>
          <tbody>
            {values.map((v, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: one row per day
              <tr key={i} className="border-t border-line">
                <td className="h-8 px-3.5 text-muted">Day {i + 1}</td>
                <td className="h-8 px-3.5 text-right text-fg">
                  {Math.round(v).toLocaleString("en-US")}
                </td>
                <td className="h-8 truncate px-3.5 text-muted">
                  {marks
                    .filter((m) => m.day === i + 1)
                    .map((m) => m.label)
                    .join(", ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const hv = hover === null ? undefined : values[hover];
  return (
    <div ref={ref} className="relative w-full select-none">
      <svg
        width={width}
        height={HEIGHT}
        role="img"
        aria-label={`${unit} by day`}
        className="block"
        onPointerMove={(e) => {
          if (n === 0 || plotW <= 0) return;
          const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
          const i = Math.round(((px - PAD.left) / plotW) * (n - 1));
          setHover(Math.min(Math.max(i, 0), n - 1));
        }}
        onPointerLeave={() => setHover(null)}
      >
        <defs>
          <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" style={{ stopColor: color, stopOpacity: 0.25 }} />
            <stop offset="1" style={{ stopColor: color, stopOpacity: 0 }} />
          </linearGradient>
        </defs>
        {ticks.map((t) => (
          <g key={t}>
            <line
              x1={PAD.left}
              x2={PAD.left + plotW}
              y1={yAt(t)}
              y2={yAt(t)}
              stroke={t === bottom ? "var(--line-2)" : "var(--line)"}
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
        {days.map((d, k) => (
          <text
            key={d}
            x={xAt(d - 1)}
            y={HEIGHT - 10}
            textAnchor={k === 0 ? "start" : d === n ? "end" : "middle"}
            className="fill-[var(--faint)] text-2xs tabular-nums"
          >
            Day {d}
          </text>
        ))}
        {n > 0 ? (
          <>
            <path d={area} fill={`url(#${fill})`} />
            <path
              d={line.join("")}
              fill="none"
              stroke={color}
              strokeWidth={2}
              strokeLinejoin="round"
            />
          </>
        ) : null}
        {shown.map((m) => {
          const y = yAt(values[m.day - 1] ?? 0);
          return (
            <g key={`${m.day}-${m.label}`}>
              <circle
                cx={m.x}
                cy={y}
                r={4}
                fill="var(--surface)"
                stroke="var(--fg)"
                strokeWidth={1.5}
              >
                <title>
                  {m.label} · day {m.day}
                </title>
              </circle>
              {m.labelled ? (
                <text
                  x={m.x}
                  y={y - 12}
                  textAnchor="middle"
                  className="fill-[var(--muted)] text-2xs"
                >
                  {m.label}
                </text>
              ) : null}
            </g>
          );
        })}
        {hover !== null && hv !== undefined ? (
          <>
            <line
              x1={xAt(hover)}
              x2={xAt(hover)}
              y1={PAD.top}
              y2={PAD.top + plotH}
              stroke="var(--muted)"
              strokeDasharray="3 3"
            />
            <circle
              cx={xAt(hover)}
              cy={yAt(hv)}
              r={4.5}
              fill={color}
              stroke="var(--surface)"
              strokeWidth={2}
            />
          </>
        ) : null}
      </svg>
      {hover !== null && hv !== undefined ? (
        <div
          className="pointer-events-none absolute rounded-[var(--radius-control)] border border-line-2 bg-surface-3 px-2.5 py-1.5 text-xs shadow-raised"
          style={{
            left: Math.min(xAt(hover) + 10, Math.max(width - 150, 0)),
            top: Math.min(Math.max(yAt(hv) - 20, 0), HEIGHT - 60),
          }}
        >
          <div className="text-muted">Day {hover + 1}</div>
          <div className="font-semibold tabular-nums text-fg">
            {fmt(hv)} {unit}
          </div>
        </div>
      ) : null}
    </div>
  );
}
