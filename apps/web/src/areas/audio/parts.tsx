import { type ReactNode, useRef } from "react";
import { Input } from "@/kit";
import { cn } from "@/lib/utils";
import { newGroup } from "./data";
import { formatDuration, formatLufs } from "./loudness";
import { useAnalysis } from "./player";

/** A file's waveform as bars (peaks), or a flat line while it decodes. */
export function Waveform({
  project,
  path,
  className,
  bars = 96,
}: {
  project: string | null;
  path: string;
  className?: string;
  bars?: number;
}) {
  const { analysis, error } = useAnalysis(project, path);
  const peaks = analysis?.peaks ?? [];
  const step = Math.max(1, Math.floor(peaks.length / bars));
  const shown = peaks.filter((_, i) => i % step === 0);
  return (
    <svg
      viewBox={`0 0 ${Math.max(1, shown.length)} 2`}
      preserveAspectRatio="none"
      className={cn("h-7 w-full", error ? "text-bad" : "text-iris", className)}
      role="img"
      aria-label={error ? `Can't decode ${path}` : `Waveform of ${path}`}
    >
      {shown.length === 0 ? (
        <line x1="0" x2="1" y1="1" y2="1" stroke="currentColor" strokeWidth="0.04" opacity="0.4" />
      ) : (
        shown.map((p, i) => (
          <rect
            // biome-ignore lint/suspicious/noArrayIndexKey: bars are positional
            key={i}
            x={i + 0.15}
            width={0.7}
            y={1 - Math.max(0.03, p)}
            height={Math.max(0.06, p * 2)}
            fill="currentColor"
            opacity={0.85}
          />
        ))
      )}
    </svg>
  );
}

/** `0.42 s · −14.1 LUFS`, or why it can't be read. */
export function FileStats({ project, path }: { project: string | null; path: string }) {
  const { analysis, error } = useAnalysis(project, path);
  if (error) return <span className="text-2xs text-bad">can't decode</span>;
  if (!analysis) return <span className="text-2xs text-faint">reading…</span>;
  return (
    <span className="font-mono text-2xs whitespace-nowrap text-faint">
      {formatDuration(analysis.duration)} · {formatLufs(analysis.lufs)}
    </span>
  );
}

/**
 * A live range control. Every move patches (throttled), and the whole drag is one undo step.
 */
export function RangeField({
  label,
  value,
  min,
  max,
  step,
  onChange,
  format = (v) => v.toFixed(2),
  className,
  bare,
}: {
  /** Hides the label column (when the row already has one). */
  bare?: boolean;
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number, group: string) => void;
  format?: (value: number) => string;
  className?: string;
}) {
  const group = useRef<string | null>(null);
  const last = useRef(0);
  const pending = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const begin = () => {
    group.current ??= newGroup(label);
  };
  const send = (v: number) => {
    begin();
    const g = group.current ?? newGroup(label);
    const now = Date.now();
    if (now - last.current >= 60) {
      last.current = now;
      onChange(v, g);
      return;
    }
    pending.current = v;
    if (!timer.current)
      timer.current = setTimeout(() => {
        timer.current = null;
        if (pending.current !== null) {
          last.current = Date.now();
          onChange(pending.current, g);
          pending.current = null;
        }
      }, 60);
  };
  const end = () => {
    group.current = null;
  };
  return (
    <div
      className={cn(
        "grid items-center gap-2",
        bare ? "grid-cols-[1fr_52px]" : "grid-cols-[72px_1fr_52px]",
        className,
      )}
    >
      {bare ? null : <span className="text-xs text-faint">{label}</span>}
      <Input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onPointerDown={begin}
        onPointerUp={end}
        onKeyUp={end}
        onChange={(e) => send(Number(e.target.value))}
        className="h-4 border-0 bg-transparent px-0 accent-[var(--accent)] shadow-none"
      />
      <span className="text-right font-mono text-xs text-fg">{format(value)}</span>
    </div>
  );
}

/** A label/value row for the event card. */
export function Prop({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <span className="pt-1.5 text-xs text-faint">{label}</span>
      <div className="min-w-0">{children}</div>
    </>
  );
}
