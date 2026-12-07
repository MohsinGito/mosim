import { type ComponentType, useState } from "react";
import { Input } from "@/kit";
import { LayersIcon, X } from "@/kit/icons";
import { cn } from "@/lib/utils";

/*
 * The tab row at the top of an area that opens things beside its home (Studio, Animation, Design):
 * Home (or the area's own fixed tabs), then one tab per open item, each with a close button
 * (middle click closes too). Clicking the
 * open tab renames it in place, when it can be renamed; clicking another switches to it.
 */

export interface OpenTab {
  key: string;
  label: string;
  title?: string;
  icon: ComponentType<{ className?: string }>;
  on: boolean;
  onClick: () => void;
  /** Left out on an area's fixed tabs. */
  onClose?: () => void;
  /** Can be renamed: a click on it while it's open edits its name. */
  onRename?: ((name: string) => void) | undefined;
}

export function OpenTabs({
  home,
  onHome,
  tabs,
  label,
}: {
  /** Home is the one on screen. */
  home?: boolean;
  /** Left out by an area whose fixed tabs are its home. */
  onHome?: () => void;
  tabs: OpenTab[];
  label: string;
}) {
  return (
    <div
      role="tablist"
      aria-label={label}
      className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
    >
      {onHome ? <Tab label="Home" icon={LayersIcon} on={!!home} onClick={onHome} /> : null}
      {tabs.map(({ key, ...t }) => (
        <Tab key={key} {...t} />
      ))}
    </div>
  );
}

function Tab({
  label,
  title,
  icon: Icon,
  on,
  onClick,
  onClose,
  onRename,
}: {
  label: string;
  title?: string | undefined;
  icon: ComponentType<{ className?: string }>;
  on: boolean;
  onClick: () => void;
  onClose?: (() => void) | undefined;
  onRename?: ((name: string) => void) | undefined;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const done = () => {
    const next = draft?.trim();
    setDraft(null);
    if (next && next !== label) onRename?.(next);
  };
  if (draft !== null)
    return (
      <Input
        aria-label="Name"
        autoFocus
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onFocus={(e) => e.target.select()}
        onBlur={done}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Enter") done();
          if (e.key === "Escape") setDraft(null);
        }}
        className="h-7 w-44 shrink-0 text-xs"
      />
    );
  return (
    <div
      className={cn(
        "group inline-flex h-7 max-w-52 shrink-0 items-center rounded-[var(--radius-control)] text-xs",
        on ? "bg-selected text-fg" : "text-muted hover:bg-surface-3 hover:text-fg",
      )}
    >
      <button
        type="button"
        role="tab"
        aria-selected={on}
        title={on && onRename ? "Rename" : title}
        onClick={() => (on && onRename ? setDraft(label) : onClick())}
        onAuxClick={(e) => {
          if (e.button === 1) onClose?.();
        }}
        className="inline-flex h-full min-w-0 items-center gap-1.5 rounded-[inherit] px-2"
      >
        <Icon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">{label}</span>
      </button>
      {onClose ? (
        <button
          type="button"
          aria-label={`Close ${label}`}
          onClick={onClose}
          className={cn(
            "mr-1 grid size-4 place-items-center rounded-[var(--radius-small)] text-faint hover:bg-surface-3 hover:text-fg",
            !on && "opacity-0 group-hover:opacity-100",
          )}
        >
          <X aria-hidden className="size-3" />
        </button>
      ) : null}
    </div>
  );
}
