import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** Renders `Mod+K` as ⌘K on macOS and Ctrl K elsewhere. */
export function formatShortcut(shortcut: string): string {
  return shortcut
    .split("+")
    .map((k) => {
      if (k === "Mod") return isMac ? "⌘" : "Ctrl";
      if (k === "Shift") return isMac ? "⇧" : "Shift";
      if (k === "Alt") return isMac ? "⌥" : "Alt";
      return k;
    })
    .join(isMac ? "" : " ");
}

export function Kbd({ children, className }: { children: ReactNode; className?: string }) {
  const text = typeof children === "string" ? formatShortcut(children) : children;
  return (
    <kbd
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[var(--radius-small)] border border-line-2 bg-surface px-1 font-mono text-2xs text-muted",
        className,
      )}
    >
      {text}
    </kbd>
  );
}
