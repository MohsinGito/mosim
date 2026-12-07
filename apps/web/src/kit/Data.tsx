import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/*
 * Numbers and rows (doc 28): a tile for one measured number with where it came from, and the
 * plain table every list of records uses (28px head, 32px rows, hairlines, hover tint).
 */

/** One measured number: a label, the value (with its unit), and a faint line under it. */
export function Kpi({
  label,
  value,
  unit,
  badge,
  hint,
  source,
  children,
  className,
}: {
  label: ReactNode;
  /** The number; `undefined` shows "not measured". */
  value: ReactNode | undefined;
  unit?: ReactNode;
  badge?: ReactNode;
  hint?: ReactNode;
  /** Where the number came from (`adapter · dau`). */
  source?: ReactNode;
  /** Under the number (a budget bar). */
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn("grid min-w-0 content-start gap-1 px-3.5 py-3", className)}>
      <span className="truncate text-2xs font-semibold tracking-wide text-faint uppercase">
        {label}
      </span>
      {value === undefined ? (
        <span className="py-1 text-md text-faint">not measured</span>
      ) : (
        <span className="flex min-w-0 items-center gap-2">
          <span className="shrink-0 text-[22px] leading-7 font-semibold tracking-[-0.02em] whitespace-nowrap tabular-nums">
            {value}
            {unit ? <span className="ml-1 text-sm font-normal text-muted">{unit}</span> : null}
          </span>
          {badge ? (
            <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">{badge}</span>
          ) : null}
        </span>
      )}
      {children}
      {hint ? <span className="truncate text-xs text-faint">{hint}</span> : null}
      {source ? <span className="truncate font-mono text-2xs text-faint">{source}</span> : null}
    </div>
  );
}

/** Several `Kpi`s in one card, split by hairlines. */
export function KpiStrip({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        "grid auto-cols-fr grid-flow-col divide-x divide-line rounded-[var(--radius-card)] border border-line bg-surface shadow-raised",
        className,
      )}
    >
      {children}
    </div>
  );
}

/** A table of records. `head` cells marked `num` align right. */
export function Table({
  head,
  children,
  className,
}: {
  head: readonly (string | { label: ReactNode; num?: boolean; width?: string })[];
  children: ReactNode;
  className?: string;
}) {
  return (
    <table className={cn("w-full border-collapse text-sm", className)}>
      <thead>
        <tr>
          {head.map((h, i) => {
            const cell = typeof h === "string" ? { label: h } : h;
            return (
              <th
                // biome-ignore lint/suspicious/noArrayIndexKey: columns are positional
                key={i}
                style={cell.width ? { width: cell.width } : undefined}
                className={cn(
                  "h-7 border-b border-line px-3 text-left text-2xs font-medium whitespace-nowrap text-faint",
                  "num" in cell && cell.num && "text-right",
                )}
              >
                {cell.label}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody className="[&_tr:last-child_td]:border-b-0">{children}</tbody>
    </table>
  );
}

/** A table row: hover tint, the selected one a light accent tint. */
export function Tr({
  children,
  selected,
  onClick,
  className,
}: {
  children: ReactNode;
  selected?: boolean;
  onClick?: () => void;
  className?: string;
}) {
  return (
    <tr
      onClick={onClick}
      aria-selected={selected}
      className={cn(
        "[&>td]:transition-colors hover:[&>td]:bg-surface-2",
        onClick && "cursor-default",
        selected && "[&>td]:bg-selected hover:[&>td]:bg-selected-2",
        className,
      )}
    >
      {children}
    </tr>
  );
}

/** A table cell: muted text; `fg` for the row's name, `num` for right-aligned tabular numbers. */
export function Td({
  children,
  num,
  fg,
  mono,
  title,
  className,
}: {
  children?: ReactNode;
  num?: boolean;
  fg?: boolean;
  mono?: boolean;
  title?: string | undefined;
  className?: string;
}) {
  return (
    <td
      title={title}
      className={cn(
        "h-8 max-w-0 truncate border-b border-line px-3 text-muted",
        num && "text-right tabular-nums",
        fg && "font-medium text-fg",
        mono && "font-mono text-xs",
        className,
      )}
    >
      {children}
    </td>
  );
}
