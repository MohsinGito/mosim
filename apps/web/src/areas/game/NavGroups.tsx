import { type ReactNode, useState } from "react";
import { ChevronDown, ChevronRight } from "@/kit/icons";

/** A group in a side list: a folder of docs, a family of curves. `label: null` has no header. */
export type NavGroup<T> = { key: string; label: string | null; items: T[] };

/** Groups this small start open; bigger ones start closed unless they hold the selection. */
const SMALL = 6;

/**
 * Which groups of a side list are open, kept per list (`id`) across visits. A group is open by
 * default when it is small or holds the selection; a click overrides that until it is clicked again.
 */
export function useOpenGroups(id: string) {
  const key = `mosim.nav.${id}`;
  const [overrides, setOverrides] = useState<Record<string, boolean>>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, boolean>;
    } catch {
      return {};
    }
  });
  const isOpen = (group: NavGroup<unknown>, holdsSelection: boolean) =>
    overrides[group.key] ?? (holdsSelection || group.items.length <= SMALL);
  const toggle = (group: string, open: boolean) =>
    setOverrides((o) => {
      const next = { ...o, [group]: open };
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        // storage unavailable: the choice lasts for this visit
      }
      return next;
    });
  return { isOpen, toggle };
}

/** A collapsible group header and its rows. */
export function NavFolder({
  label,
  count,
  open,
  onToggle,
  children,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: (open: boolean) => void;
  children: ReactNode;
}) {
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <section className="grid gap-0.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => onToggle(!open)}
        className="flex h-7 items-center gap-1.5 rounded-[var(--radius-control)] px-1.5 text-left text-2xs font-semibold tracking-wide text-faint uppercase hover:text-muted"
      >
        <Chevron className="size-3 shrink-0" />
        <span className="truncate">{label}</span>
        <span className="ml-auto font-normal tabular-nums">{count}</span>
      </button>
      {open ? <div className="grid gap-0.5">{children}</div> : null}
    </section>
  );
}

/** Whether every word of `query` is in one of `texts` (any case). */
export function matches(query: string, ...texts: string[]): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = texts.join(" ").toLowerCase();
  return words.every((w) => hay.includes(w));
}
