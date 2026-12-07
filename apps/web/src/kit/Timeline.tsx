import { type ReactNode, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/** One thing on a lane: a bar (start..end), a diamond mark or a card at `start`. */
export interface TimelineItem {
  id: string;
  start: number;
  /** Bars only. */
  end?: number;
  shape?: "bar" | "mark" | "card";
  /** Token background class (`bg-iris`, `bg-accent`…). */
  tone?: string;
  label?: ReactNode;
  title?: string;
  selected?: boolean;
  /** Not draggable. */
  locked?: boolean;
}

export interface TimelineRow {
  id: string;
  label: ReactNode;
  items: TimelineItem[];
  /** Height class for the lane (cards need more). */
  height?: string;
  /** Drawn between neighbouring items (pose strip gaps). */
  gaps?: { from: string; to: string; label: ReactNode; onClick?: () => void; active?: boolean }[];
  onLaneClick?: (time: number) => void;
}

/** Ruler ticks: a round step that gives 4–8 labels. */
export function rulerTicks(
  end: number,
  steps = [1, 2, 5, 10, 25, 50, 100, 200, 250, 500, 1000],
): number[] {
  const step = steps.find((s) => end / s <= 8) ?? steps[steps.length - 1] ?? 1;
  const out: number[] = [];
  for (let t = 0; t <= end + 1e-9; t += step) out.push(Math.round(t * 1000) / 1000);
  return out;
}

/**
 * The shared timeline (doc 12, doc 19): a ruler, lanes of bars, marks or cards, a playhead.
 * Drag an item to retime it (`snap` rounds; Shift passes `fine`), click the ruler to scrub.
 * Feel's layers, the pose strip and the beats lane are built on it.
 */
export function Timeline({
  end,
  rows,
  playhead = null,
  onScrub,
  onSelect,
  onMove,
  snap = (t) => t,
  nudge = 1,
  format = (t) => String(t),
  labelWidth = 120,
  footer,
  className,
}: {
  end: number;
  rows: TimelineRow[];
  playhead?: number | null;
  onScrub?: (time: number) => void;
  /** `extend` is true when shift is held (select a range). */
  onSelect?: (row: string, item: string, extend: boolean) => void;
  /** While dragging (`done` false) and once at the end (`done` true). */
  onMove?: (row: string, item: string, start: number, done: boolean) => void;
  snap?: (time: number, fine: boolean) => number;
  /** Arrow-key step (Shift: ×10). */
  nudge?: number;
  format?: (time: number) => string;
  labelWidth?: number;
  footer?: ReactNode;
  className?: string;
}) {
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{
    row: string;
    item: string;
    x: number;
    t0: number;
    t: number;
  } | null>(null);
  const span = Math.max(1e-6, end);
  const perPx = () => span / Math.max(1, track.current?.clientWidth ?? 1);
  const pct = (t: number) => `${Math.max(0, Math.min(100, (t / span) * 100))}%`;
  const timeAt = (clientX: number) => {
    const r = track.current?.getBoundingClientRect();
    if (!r) return 0;
    return Math.max(0, Math.min(span, ((clientX - r.left) / Math.max(1, r.width)) * span));
  };
  const grid = { gridTemplateColumns: `${labelWidth}px 1fr` };

  return (
    <div
      className={cn(
        "grid gap-1 rounded-[var(--radius-card)] border border-line bg-surface p-3",
        className,
      )}
    >
      <div className="grid items-end gap-3" style={grid}>
        <span />
        <div
          ref={track}
          className={cn("relative mb-1 h-4 border-b border-line", onScrub && "cursor-ew-resize")}
          onPointerDown={(e) => {
            if (!onScrub) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            onScrub(snap(timeAt(e.clientX), e.shiftKey));
          }}
          onPointerMove={(e) => {
            if (onScrub && e.buttons === 1) onScrub(snap(timeAt(e.clientX), e.shiftKey));
          }}
        >
          {rulerTicks(span).map((t) => (
            <span
              key={t}
              className="pointer-events-none absolute -translate-x-1/2 font-mono text-2xs text-faint"
              style={{ left: pct(t) }}
            >
              {format(t)}
            </span>
          ))}
        </div>
      </div>
      <div className="relative grid gap-1">
        {rows.map((row) => (
          <div key={row.id} className="grid items-center gap-3" style={grid}>
            <div className="truncate text-xs text-muted">{row.label}</div>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: clicking empty lane space is a shortcut; items are buttons */}
            <div
              className={cn("relative rounded-[var(--radius-small)] bg-bg-2", row.height ?? "h-6")}
              onDoubleClick={(e) => {
                if (e.target === e.currentTarget)
                  row.onLaneClick?.(snap(timeAt(e.clientX), e.shiftKey));
              }}
            >
              {row.gaps?.map((g) => {
                const a = row.items.find((i) => i.id === g.from);
                const b = row.items.find((i) => i.id === g.to);
                if (!a || !b) return null;
                const ta = drag?.item === a.id && drag.row === row.id ? drag.t : a.start;
                const tb = drag?.item === b.id && drag.row === row.id ? drag.t : b.start;
                return (
                  <button
                    key={`${g.from}-${g.to}`}
                    type="button"
                    onClick={g.onClick}
                    className={cn(
                      "absolute top-1/2 z-0 -translate-y-1/2 truncate border-t border-dashed border-line-2 px-1 pt-0.5 text-center font-mono text-2xs leading-none text-faint hover:text-fg",
                      g.active && "border-accent text-accent",
                    )}
                    style={{ left: pct(Math.min(ta, tb)), width: pct(Math.abs(tb - ta)) }}
                  >
                    {g.label}
                  </button>
                );
              })}
              {row.items.map((item) => {
                const t = drag?.row === row.id && drag.item === item.id ? drag.t : item.start;
                const shape = item.shape ?? "bar";
                const length = Math.max(0, (item.end ?? item.start) - item.start);
                const pointer = {
                  onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
                    onSelect?.(row.id, item.id, e.shiftKey);
                    if (item.locked || !onMove || e.shiftKey) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    setDrag({
                      row: row.id,
                      item: item.id,
                      x: e.clientX,
                      t0: item.start,
                      t: item.start,
                    });
                  },
                  onPointerMove: (e: React.PointerEvent<HTMLButtonElement>) => {
                    if (!drag || drag.item !== item.id || drag.row !== row.id) return;
                    const raw = drag.t0 + (e.clientX - drag.x) * perPx();
                    const next = Math.max(0, snap(raw, e.shiftKey));
                    if (next !== drag.t) {
                      setDrag({ ...drag, t: next });
                      onMove?.(row.id, item.id, next, false);
                    }
                  },
                  onPointerUp: () => {
                    if (drag && drag.item === item.id && drag.t !== drag.t0) {
                      onMove?.(row.id, item.id, drag.t, true);
                    }
                    setDrag(null);
                  },
                  onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
                    if (item.locked || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
                    e.preventDefault();
                    const dir = e.key === "ArrowLeft" ? -1 : 1;
                    const next = Math.max(0, snap(t + dir * (e.shiftKey ? 10 : 1) * nudge, false));
                    onMove?.(row.id, item.id, next, true);
                  },
                };
                if (shape === "mark") {
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={item.title}
                      aria-label={item.title ?? `at ${format(t)}`}
                      className={cn(
                        "absolute top-1/2 z-10 size-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 cursor-grab rounded-[2px] active:cursor-grabbing",
                        item.tone ?? "bg-iris",
                        item.selected && "ring-2 ring-fg/70",
                      )}
                      style={{ left: pct(t) }}
                      {...pointer}
                    />
                  );
                }
                if (shape === "card") {
                  return (
                    <button
                      key={item.id}
                      type="button"
                      title={item.title}
                      className={cn(
                        "absolute top-1 bottom-1 z-10 -translate-x-1/2 cursor-grab truncate rounded-[var(--radius-control)] border px-1.5 text-2xs font-medium active:cursor-grabbing",
                        item.selected
                          ? "border-accent bg-accent/15 text-fg"
                          : "border-line-2 bg-surface-2 text-muted hover:text-fg",
                        item.locked && "cursor-pointer",
                      )}
                      style={{ left: pct(t) }}
                      {...pointer}
                    >
                      {item.label}
                    </button>
                  );
                }
                return (
                  <button
                    key={item.id}
                    type="button"
                    title={item.title}
                    aria-label={item.title ?? `at ${format(t)}`}
                    className={cn(
                      "absolute top-1 bottom-1 z-10 min-w-1.5 cursor-grab overflow-hidden rounded-[var(--radius-small)] px-1.5 text-left text-2xs leading-none font-semibold whitespace-nowrap text-chrome opacity-80 hover:opacity-100 active:cursor-grabbing",
                      item.tone ?? "bg-faint",
                      item.selected && "opacity-100 ring-2 ring-fg/70",
                    )}
                    style={{ left: pct(t), width: pct(length) }}
                    {...pointer}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
        {playhead !== null ? (
          <div
            className="pointer-events-none absolute inset-y-0 right-0"
            style={{ left: labelWidth + 12 }}
          >
            <span
              className="absolute inset-y-0 z-20 w-px bg-accent"
              style={{ left: pct(playhead) }}
            />
          </div>
        ) : null}
      </div>
      {footer ? <div className="pt-1 font-mono text-2xs text-faint">{footer}</div> : null}
    </div>
  );
}
