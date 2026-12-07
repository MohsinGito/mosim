import { useEffect, useMemo, useRef, useState } from "react";
import type { ChartKind } from "@/generated/ChartKind";
import type { ValueFormat } from "@/generated/ValueFormat";
import { columnLabel, formatTick, formatValue, niceTicks } from "./model";

/** Series colours in fixed order (tokens `--chart-1…6`); a 7th series reuses nothing. */
const SERIES = [1, 2, 3, 4, 5, 6].map((n) => `var(--chart-${n})`);
const HEIGHT = 220;
const PAD = { top: 12, right: 16, bottom: 24, left: 44 };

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
 * A line, area or bar chart over rows (doc 09 `chart`). One axis, thin marks, a legend from two
 * series up, a crosshair tooltip, and the numbers as a table.
 */
export function Chart({
  rows,
  x,
  y,
  kind = "line",
  format,
  asTable,
}: {
  rows: Record<string, unknown>[];
  x: string;
  y: string[];
  kind?: ChartKind | undefined;
  format?: ValueFormat | undefined;
  asTable: boolean;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const series = y.slice(0, SERIES.length);
  const values = rows.flatMap((r) => series.map((k) => Number(r[k])).filter(Number.isFinite));
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const ticks = useMemo(() => niceTicks(min, max), [min, max]);
  const top = ticks[ticks.length - 1] ?? 1;
  const bottom = ticks[0] ?? 0;
  const plotW = Math.max(0, width - PAD.left - PAD.right);
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const n = rows.length;
  const band = n > 0 ? plotW / n : 0;
  const xAt = (i: number) =>
    kind === "bar"
      ? PAD.left + band * (i + 0.5)
      : PAD.left + (n <= 1 ? plotW / 2 : (plotW * i) / (n - 1));
  const yAt = (v: number) => PAD.top + plotH - ((v - bottom) / (top - bottom || 1)) * plotH;
  const fmt = (v: unknown) => formatValue(v, format);
  // Label every k-th x value so labels never collide (the longest label, ~6.5px a letter, plus a gap).
  const longest = Math.max(1, ...rows.map((r) => String(r[x] ?? "").length));
  const every = Math.max(1, Math.ceil(n / Math.max(1, Math.floor(plotW / (longest * 6.5 + 16)))));

  if (asTable) {
    return (
      <div className="max-h-72 overflow-auto">
        <table className="w-full text-sm tabular-nums">
          <thead className="sticky top-0 bg-surface text-left text-xs text-faint">
            <tr>
              <th className="py-1 pr-3 font-medium">{columnLabel(x)}</th>
              {series.map((k) => (
                <th key={k} className="py-1 pr-3 text-right font-medium">
                  {columnLabel(k)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
              <tr key={i} className="border-t border-line">
                <td className="py-1 pr-3 text-muted">{String(r[x] ?? "")}</td>
                {series.map((k) => (
                  <td key={k} className="py-1 pr-3 text-right">
                    {fmt(r[k])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }

  const groupW = Math.min(band * 0.7, 24 * series.length + 2 * (series.length - 1));
  const barW = series.length > 0 ? (groupW - 2 * (series.length - 1)) / series.length : 0;
  const zero = yAt(Math.max(bottom, 0));
  const hovered = hover === null ? undefined : rows[hover];

  return (
    <div className="grid gap-2">
      {series.length > 1 ? (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          {series.map((k, i) => (
            <span key={k} className="flex items-center gap-1.5">
              <span className="size-2 rounded-full" style={{ background: SERIES[i] }} />
              {columnLabel(k)}
            </span>
          ))}
        </div>
      ) : null}
      <div ref={ref} className="relative">
        {width > 0 ? (
          <svg
            width={width}
            height={HEIGHT}
            role="img"
            aria-label={`${kind} chart of ${series.map(columnLabel).join(", ")} by ${columnLabel(x)}`}
            onMouseLeave={() => setHover(null)}
            onMouseMove={(e) => {
              const box = e.currentTarget.getBoundingClientRect();
              const px = e.clientX - box.left;
              let best = 0;
              for (let i = 1; i < n; i++)
                if (Math.abs(xAt(i) - px) < Math.abs(xAt(best) - px)) best = i;
              setHover(n ? best : null);
            }}
          >
            {ticks.map((t) => (
              <g key={t}>
                <line
                  x1={PAD.left}
                  x2={width - PAD.right}
                  y1={yAt(t)}
                  y2={yAt(t)}
                  stroke="var(--line)"
                  strokeWidth={1}
                />
                <text
                  x={PAD.left - 8}
                  y={yAt(t)}
                  textAnchor="end"
                  dominantBaseline="middle"
                  className="fill-faint text-[10px] tabular-nums"
                >
                  {formatTick(t, top)}
                </text>
              </g>
            ))}
            {rows.map((r, i) =>
              i % every === 0 ? (
                <text
                  // biome-ignore lint/suspicious/noArrayIndexKey: rows are positional
                  key={i}
                  x={xAt(i)}
                  y={HEIGHT - 6}
                  textAnchor="middle"
                  className="fill-faint text-[10px]"
                >
                  {String(r[x] ?? "")}
                </text>
              ) : null,
            )}
            {hover !== null && kind !== "bar" ? (
              <line
                x1={xAt(hover)}
                x2={xAt(hover)}
                y1={PAD.top}
                y2={PAD.top + plotH}
                stroke="var(--line-2)"
                strokeWidth={1}
              />
            ) : null}
            {kind === "bar"
              ? rows.map((r, i) =>
                  series.map((k, s) => {
                    const v = Number(r[k]);
                    if (!Number.isFinite(v)) return null;
                    const x0 = xAt(i) - groupW / 2 + s * (barW + 2);
                    const y0 = yAt(v);
                    const h = Math.abs(zero - y0);
                    const up = v >= 0;
                    const rr = Math.min(4, h, barW / 2);
                    // 4px rounded data end, square at the baseline.
                    const d = up
                      ? `M${x0},${zero}V${y0 + rr}Q${x0},${y0} ${x0 + rr},${y0}H${x0 + barW - rr}Q${x0 + barW},${y0} ${x0 + barW},${y0 + rr}V${zero}Z`
                      : `M${x0},${zero}V${y0 - rr}Q${x0},${y0} ${x0 + rr},${y0}H${x0 + barW - rr}Q${x0 + barW},${y0} ${x0 + barW},${y0 - rr}V${zero}Z`;
                    return (
                      <path
                        // biome-ignore lint/suspicious/noArrayIndexKey: bars are positional
                        key={`${i}-${k}`}
                        d={d}
                        fill={SERIES[s]}
                        opacity={hover === null || hover === i ? 1 : 0.45}
                      />
                    );
                  }),
                )
              : series.map((k, s) => {
                  const pts = rows
                    .map((r, i) => [xAt(i), Number(r[k])] as const)
                    .filter(([, v]) => Number.isFinite(v))
                    .map(([px, v]) => [px, yAt(v)] as const);
                  if (pts.length === 0) return null;
                  const line = pts.map(([px, py], i) => `${i ? "L" : "M"}${px},${py}`).join("");
                  const last = pts[pts.length - 1];
                  const first = pts[0];
                  return (
                    <g key={k}>
                      {kind === "area" && first && last ? (
                        <path
                          d={`${line}L${last[0]},${zero}L${first[0]},${zero}Z`}
                          fill={SERIES[s]}
                          opacity={0.1}
                        />
                      ) : null}
                      <path
                        d={line}
                        fill="none"
                        stroke={SERIES[s]}
                        strokeWidth={2}
                        strokeLinejoin="round"
                        strokeLinecap="round"
                      />
                      {last ? (
                        <circle
                          cx={last[0]}
                          cy={last[1]}
                          r={4}
                          fill={SERIES[s]}
                          stroke="var(--surface)"
                          strokeWidth={2}
                        />
                      ) : null}
                      {hover !== null && pts[hover] ? (
                        <circle
                          cx={pts[hover][0]}
                          cy={pts[hover][1]}
                          r={4}
                          fill={SERIES[s]}
                          stroke="var(--surface)"
                          strokeWidth={2}
                        />
                      ) : null}
                    </g>
                  );
                })}
          </svg>
        ) : (
          <div style={{ height: HEIGHT }} />
        )}
        {hovered && hover !== null ? (
          <div
            className="pointer-events-none absolute top-1 z-10 grid min-w-32 gap-1 rounded-[var(--radius-card)] border border-line-2 bg-surface-2 px-2.5 py-2 text-xs shadow-float"
            style={
              xAt(hover) > width / 2
                ? { right: width - xAt(hover) + 12 }
                : { left: xAt(hover) + 12 }
            }
          >
            <span className="text-faint">
              {columnLabel(x)} {String(hovered[x] ?? "")}
            </span>
            {series.map((k, s) => (
              <span key={k} className="flex items-center gap-1.5 text-fg">
                <span className="size-2 rounded-full" style={{ background: SERIES[s] }} />
                <span className="text-muted">{columnLabel(k)}</span>
                <span className="ml-auto pl-3 tabular-nums">{fmt(hovered[k])}</span>
              </span>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** A small trend line under a stat. */
export function Sparkline({
  values,
  color = "var(--chart-1)",
  width = 96,
  height = 24,
}: {
  values: number[];
  color?: string;
  width?: number;
  height?: number;
}) {
  if (values.length < 2) return null;
  const w = width;
  const h = height;
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const pts = values.map((v, i) => [
    (i / (values.length - 1)) * (w - 4) + 2,
    h - 3 - ((v - lo) / (hi - lo || 1)) * (h - 6),
  ]);
  const last = pts[pts.length - 1] ?? [0, 0];
  return (
    <svg width={w} height={h} aria-hidden className="overflow-visible">
      <path
        d={pts.map(([px, py], i) => `${i ? "L" : "M"}${px},${py}`).join("")}
        fill="none"
        stroke={color}
        strokeWidth={1.5}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={last[0]} cy={last[1]} r={2.5} fill={color} />
    </svg>
  );
}
