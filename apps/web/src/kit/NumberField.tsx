import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A number you can type or scrub: drag the label left/right (Unity-style). Commits on blur,
 * Enter, or the end of a drag, never on every pixel.
 */
export function NumberField({
  value,
  onCommit,
  label,
  min,
  max,
  step = 1,
  suffix,
  className,
  labelClassName,
}: {
  value: number;
  onCommit: (value: number) => void;
  label: string;
  /** The scrub label's own look (an axis colour). */
  labelClassName?: string;
  min?: number;
  max?: number;
  step?: number;
  suffix?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState(String(value));
  const drag = useRef<{ x: number; start: number; moved: boolean } | null>(null);
  useEffect(() => setDraft(String(value)), [value]);

  const clamp = (n: number) =>
    Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min ?? Number.NEGATIVE_INFINITY, n));
  const commit = (raw: string) => {
    const n = Number(raw);
    if (!Number.isFinite(n)) {
      setDraft(String(value));
      return;
    }
    const next = clamp(Math.round(n / step) * step);
    setDraft(String(next));
    if (next !== value) onCommit(next);
  };

  return (
    <div
      className={cn(
        "flex h-[var(--control-h)] min-w-0 items-center overflow-hidden rounded-[var(--radius-control)] border border-line-2 bg-bg-2 focus-within:border-accent",
        className,
      )}
    >
      <span
        role="slider"
        tabIndex={-1}
        aria-label={`${label} (drag to change)`}
        aria-valuenow={value}
        className={cn(
          "flex h-full cursor-ew-resize items-center pl-2 text-2xs font-semibold whitespace-nowrap text-faint select-none hover:text-fg",
          labelClassName,
        )}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, start: Number(draft) || 0, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          if (Math.abs(dx) > 2) d.moved = true;
          const factor = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
          setDraft(
            String(clamp(Math.round((d.start + Math.round(dx / 4) * step * factor) / step) * step)),
          );
        }}
        onPointerUp={() => {
          if (drag.current?.moved) commit(draft);
          drag.current = null;
        }}
      >
        {label}
      </span>
      <input
        inputMode="decimal"
        aria-label={label}
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => commit(draft)}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit(draft);
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            commit(
              String(Number(draft) + (e.key === "ArrowUp" ? step : -step) * (e.shiftKey ? 10 : 1)),
            );
          }
        }}
        className="h-full w-full min-w-0 bg-transparent px-1.5 font-mono text-xs text-fg focus:outline-none"
      />
      {suffix ? <span className="pr-2 text-xs text-faint">{suffix}</span> : null}
    </div>
  );
}
