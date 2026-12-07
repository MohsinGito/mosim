import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useEffect, useRef } from "react";
import { cn } from "@/lib/utils";

/** Where each named list was scrolled, so leaving and coming back lands in the same spot. */
const offsets = new Map<string, number>();

/** A virtualized list: every list that can grow past ~50 rows uses this (doc 12). */
export function VirtualList<T>({
  items,
  rowHeight = 28,
  render,
  getKey,
  className,
  overscan = 8,
  followEnd = false,
  scrollTo,
  remember,
}: {
  items: readonly T[];
  rowHeight?: number;
  render: (item: T, index: number) => ReactNode;
  getKey: (item: T, index: number) => string;
  className?: string;
  overscan?: number;
  /** Keep the last row in view as rows arrive (transcripts, logs), unless scrolled up. */
  followEnd?: boolean;
  /** Bring this row into view when it changes (keyboard selection). */
  scrollTo?: number | undefined;
  /** A name to keep this list's scroll under while it is closed (one per list and tab). */
  remember?: string;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parent.current,
    estimateSize: () => rowHeight,
    overscan,
    initialOffset: remember ? (offsets.get(remember) ?? 0) : 0,
    getItemKey: (i) => {
      const item = items[i];
      return item === undefined ? i : getKey(item, i);
    },
  });
  const pinned = useRef(true);
  useEffect(() => {
    if (followEnd && pinned.current && items.length > 0) {
      virtualizer.scrollToIndex(items.length - 1, { align: "end" });
    }
  }, [followEnd, items.length, virtualizer]);
  useEffect(() => {
    if (scrollTo !== undefined && scrollTo >= 0) virtualizer.scrollToIndex(scrollTo);
  }, [scrollTo, virtualizer]);
  return (
    <div
      ref={parent}
      onScroll={
        followEnd || remember
          ? (e) => {
              const el = e.currentTarget;
              if (remember) offsets.set(remember, el.scrollTop);
              if (followEnd) pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
            }
          : undefined
      }
      className={cn("min-h-0 flex-1 overflow-auto", className)}
    >
      <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
        {virtualizer.getVirtualItems().map((row) => {
          const item = items[row.index];
          if (item === undefined) return null;
          return (
            <div
              key={row.key}
              data-index={row.index}
              ref={virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                right: 0,
                transform: `translateY(${row.start}px)`,
              }}
            >
              {render(item, row.index)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
