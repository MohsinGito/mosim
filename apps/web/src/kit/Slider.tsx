import { Slider as S } from "radix-ui";
import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * A horizontal slider. `onChange` fires while dragging (live preview), `onCommit` once when the
 * drag or key press ends, so a drag can be one undo step.
 */
export function Slider({
  value,
  onChange,
  onCommit,
  min = 0,
  max = 1,
  step = 0.01,
  label,
  tone = "accent",
  mark,
  className,
}: {
  value: number;
  onChange?: (value: number) => void;
  onCommit?: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  label: string;
  tone?: "accent" | "iris";
  /** A small tick at a value on the track (what it was before a change). */
  mark?: number | undefined;
  className?: string;
}) {
  const markAt =
    mark === undefined || max <= min ? null : Math.min(1, Math.max(0, (mark - min) / (max - min)));
  return (
    <S.Root
      aria-label={label}
      value={[value]}
      min={min}
      max={max}
      step={step}
      onValueChange={(v) => v[0] !== undefined && onChange?.(v[0])}
      onValueCommit={(v) => v[0] !== undefined && onCommit?.(v[0])}
      className={cn("relative flex h-5 w-full touch-none items-center select-none", className)}
    >
      <S.Track className="relative h-1 grow overflow-hidden rounded-full bg-surface-3">
        <S.Range className={cn("absolute h-full", tone === "iris" ? "bg-iris" : "bg-accent")} />
      </S.Track>
      {markAt !== null ? (
        <span
          aria-hidden
          title="Before"
          className="pointer-events-none absolute top-0.5 h-4 w-0.5 -translate-x-1/2 rounded-full bg-faint"
          style={{ left: `calc(7px + ${markAt} * (100% - 14px))` }}
        />
      ) : null}
      <S.Thumb
        className="block size-3.5 rounded-full border border-line-2 bg-fg shadow-raised transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-accent"
        aria-label={label}
      />
    </S.Root>
  );
}

/** Tile size for a gallery: a small and a big square either side of a slider. */
export function TileZoom({
  value,
  onChange,
  min = 140,
  max = 320,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
}) {
  return (
    <div className="flex items-center gap-2 text-faint">
      <span className="size-2.5 rounded-[2px] border border-current" />
      <Slider
        label="Tile size"
        value={value}
        min={min}
        max={max}
        step={10}
        onChange={onChange}
        className="w-24"
      />
      <span className="size-3.5 rounded-[3px] border border-current" />
    </div>
  );
}

/**
 * A compact slider with its number in one pill: drag the short slider for feel, or type the exact
 * value (Enter or leaving the box sets it; arrow keys step). `curve` spreads big ranges so small
 * values get most of the track (brush sizes).
 */
export function SliderNumber({
  label,
  value,
  onChange,
  min,
  max,
  step = 1,
  suffix,
  curve,
  className,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
  min: number;
  max: number;
  step?: number;
  suffix?: string;
  curve?: boolean;
  className?: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const clamp = (n: number) => Math.min(max, Math.max(min, Math.round(n / step) * step));
  // The track runs 0..1; with `curve` it is the square root of where the value sits.
  const toTrack = (v: number) => {
    const t = (clamp(v) - min) / (max - min || 1);
    return curve ? Math.sqrt(t) : t;
  };
  const fromTrack = (t: number) => clamp(min + (curve ? t * t : t) * (max - min));
  const commit = (raw: string) => {
    setDraft(null);
    const n = Number(raw);
    if (Number.isFinite(n) && clamp(n) !== value) onChange(clamp(n));
  };
  return (
    <div
      className={cn(
        "flex h-[var(--control-h)] items-center gap-2 rounded-[var(--radius-control)] border border-line-2 bg-bg-2 pl-2 focus-within:border-accent",
        className,
      )}
    >
      <span className="text-2xs font-semibold whitespace-nowrap text-faint">{label}</span>
      <Slider
        label={label}
        value={toTrack(value)}
        min={0}
        max={1}
        step={0.001}
        onChange={(t) => {
          const v = fromTrack(t);
          if (v !== value) onChange(v);
        }}
        className="w-16"
      />
      <span className="flex items-center pr-2">
        <input
          inputMode="decimal"
          aria-label={label}
          value={draft ?? String(value)}
          onChange={(e) => setDraft(e.target.value)}
          onFocus={(e) => e.currentTarget.select()}
          onBlur={(e) => commit(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              setDraft(null);
              e.currentTarget.blur();
            }
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const by = (e.key === "ArrowUp" ? step : -step) * (e.shiftKey ? 10 : 1);
              setDraft(null);
              onChange(clamp(value + by));
            }
          }}
          style={{ width: `${Math.max(2, String(max).length)}ch` }}
          className="bg-transparent text-right font-mono text-xs text-fg focus:outline-none"
        />
        {suffix ? <span className="pl-0.5 text-xs text-faint">{suffix}</span> : null}
      </span>
    </div>
  );
}
