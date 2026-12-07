import { Fragment } from "react";
import { ArrowUp, ChevronRight, Folder } from "@/kit/icons";
import { cn } from "@/lib/utils";
import type { FolderEntry } from "./folders";

/**
 * A folder as a tile among the items: double-click (or Enter) opens it. `large` matches the
 * Content tab's tiles, else the Audio and Images tabs' small ones.
 */
export function FolderTile({
  folder,
  large,
  onOpen,
}: {
  folder: FolderEntry;
  large?: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onDoubleClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen();
      }}
      title={`${folder.name} · ${folder.count} inside · double-click to open`}
      className={cn(
        "group flex w-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line text-left transition-colors hover:border-line-2 focus-visible:outline-1 focus-visible:outline-accent",
        large ? "bg-surface hover:bg-surface-2" : "items-center gap-1 bg-surface-2 p-1.5",
      )}
    >
      <div
        className={cn(
          "grid w-full place-items-center bg-bg",
          large ? "aspect-[4/3] border-b border-line" : "h-16 rounded-[3px] bg-bg-2",
        )}
      >
        <Folder className={cn("text-faint group-hover:text-muted", large ? "size-9" : "size-7")} />
      </div>
      <div
        className={cn(
          "flex w-full min-w-0 items-center gap-1.5",
          large ? "px-2.5 py-2 text-xs" : "text-2xs",
        )}
      >
        <span className="min-w-0 flex-1 truncate text-muted group-hover:text-fg">
          {folder.name}
        </span>
        <span className="shrink-0 text-2xs text-faint tabular-nums">{folder.count}</span>
      </div>
    </button>
  );
}

/** The open folder's path: each part goes back to it; Up goes one folder back. */
export function FolderPath({
  root,
  at,
  onGo,
}: {
  root: string;
  at: readonly string[];
  onGo: (at: string[]) => void;
}) {
  if (at.length === 0) return null;
  return (
    <div className="flex min-w-0 items-center gap-0.5 border-b border-line px-2 py-1 text-xs">
      <button
        type="button"
        onClick={() => onGo(at.slice(0, -1))}
        title="Up one folder"
        aria-label="Up one folder"
        className="grid size-5 shrink-0 place-items-center rounded text-faint hover:bg-surface-2 hover:text-fg"
      >
        <ArrowUp className="size-3.5" />
      </button>
      {[root, ...at].map((name, n) => {
        const last = n === at.length;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: a path's parts are positional
          <Fragment key={n}>
            {n > 0 ? <ChevronRight className="size-3 shrink-0 text-faint" /> : null}
            <button
              type="button"
              disabled={last}
              onClick={() => onGo(at.slice(0, n))}
              className={cn(
                "truncate rounded px-1 py-0.5",
                last ? "text-fg" : "text-muted hover:bg-surface-2 hover:text-fg",
              )}
            >
              {name}
            </button>
          </Fragment>
        );
      })}
    </div>
  );
}
