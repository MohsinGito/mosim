import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Illustration, type IllustrationName } from "./Illustration";

/** Always says what to do next (doc 13): a line drawing, one sentence, one action. */
export function EmptyState({
  art = "compass",
  title,
  children,
  action,
  className,
  compact,
}: {
  art?: IllustrationName;
  title: ReactNode;
  children?: ReactNode;
  action?: ReactNode;
  className?: string;
  compact?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex flex-1 flex-col items-center justify-center text-center",
        compact ? "gap-2 p-6" : "grain gap-3 p-10",
        className,
      )}
    >
      {!compact && <Illustration name={art} className="mb-1 h-24 w-36 text-line-2" />}
      <h3
        className={cn(
          "text-balance text-fg",
          compact ? "text-base font-medium" : "font-display text-[22px] leading-7",
        )}
      >
        {title}
      </h3>
      {children ? <p className="max-w-[46ch] text-balance text-sm text-muted">{children}</p> : null}
      {action ? <div className="mt-2 flex items-center gap-2">{action}</div> : null}
    </div>
  );
}

/** A budget meter: tokens against a budget, ember when over. */
export function Meter({
  value,
  max,
  className,
  tone,
}: {
  value: number;
  max: number;
  className?: string;
  tone?: "accent" | "ok" | "iris" | "warn" | "bad";
}) {
  const ratio = max > 0 ? Math.min(value / max, 1) : 0;
  const over = value > max;
  const color = over
    ? "bg-bad"
    : tone === "ok"
      ? "bg-ok"
      : tone === "iris"
        ? "bg-iris"
        : tone === "warn"
          ? "bg-warn"
          : ratio > 0.8
            ? "bg-warn"
            : "bg-accent";
  return (
    // biome-ignore lint/a11y/useSemanticElements: <meter> can't be styled consistently across engines
    <div
      role="meter"
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      className={cn("h-1 w-full overflow-hidden rounded-full bg-surface-3", className)}
    >
      <div
        className={cn("h-full rounded-full transition-[width] duration-[var(--dur-panel)]", color)}
        style={{ width: `${Math.max(ratio * 100, value > 0 ? 3 : 0)}%` }}
      />
    </div>
  );
}

/** A number with a label. */
export function Stat({
  label,
  value,
  hint,
  tone,
  onClick,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode | undefined;
  tone?: "bad" | "warn" | "ok" | undefined;
  onClick?: () => void;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "grid gap-0.5 rounded-[var(--radius-card)] border border-line bg-surface px-3 py-2.5 text-left shadow-raised",
        onClick && "transition-colors hover:border-line-2 hover:bg-surface-2",
      )}
    >
      <span className="text-xs text-faint">{label}</span>
      <span
        className={cn(
          "text-lg font-semibold tabular-nums",
          tone === "bad" && "text-bad",
          tone === "warn" && "text-warn",
          tone === "ok" && "text-ok",
        )}
      >
        {value}
      </span>
      {hint ? <span className="text-xs text-muted">{hint}</span> : null}
    </Comp>
  );
}

/** Skeleton lines while data arrives (it rarely takes long: topics are pushed). */
export function Skeleton({ lines = 3, className }: { lines?: number; className?: string }) {
  return (
    <div className={cn("grid gap-2 p-4", className)} aria-busy>
      {Array.from({ length: lines }, (_, i) => (
        <div
          // biome-ignore lint/suspicious/noArrayIndexKey: static placeholder rows
          key={i}
          className="h-3 animate-pulse rounded-[var(--radius-small)] bg-surface-3"
          style={{ width: `${90 - i * 17}%` }}
        />
      ))}
    </div>
  );
}
