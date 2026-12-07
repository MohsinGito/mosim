import { useEffect } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import type { StudioMedia } from "@/generated/StudioMedia";
import type { StudioProject } from "@/generated/StudioProject";
import { Button, ContextMenu, Menu } from "@/kit";
import { CopyIcon, ImageIcon, PlusIcon } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { displayName, pagesOf, useLastPage } from "./items";

/*
 * A design's work can hold several pictures (a set of store screenshots, one per screen), like
 * documents open as tabs in a picture editor: each its own layers, undo and export. The tabs sit
 * first in the editor's bar, before the tool's options; the open one is renamed from Studio's own tab. Agents add pictures with
 * `mosim pic new <format> --into <work>` or `mosim pic copy <image>`.
 */

export function PageTabs({
  project,
  set,
  open,
  onOpen,
}: {
  project: string;
  set: StudioProject;
  open: StudioMedia;
  onOpen: (path: string) => void;
}) {
  const pages = pagesOf(set);
  // The work opens on this picture next time.
  useEffect(
    () => useLastPage.getState().set(project, set.id, open.path),
    [project, set.id, open.path],
  );
  const add = async (copy: boolean) => {
    try {
      const made = await rpc("picture.add", {
        project,
        work: set.id,
        ...(copy ? { copy: open.path } : open.design?.format ? { format: open.design.format } : {}),
      });
      onOpen(made.image);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const remove = async (m: StudioMedia) => {
    const i = pages.findIndex((p) => p.path === m.path);
    const next = pages[i + 1] ?? pages[i - 1];
    try {
      await rpc("studio.delete", { project, id: set.id, paths: [m.path] });
      if (m.path === open.path && next) onOpen(next.path);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <div className="mr-2 flex min-w-0 shrink! items-center gap-1 border-line border-r pr-2">
      <div
        role="tablist"
        aria-label="Pictures in this work"
        // A mouse wheel scrolls the tabs sideways when they don't all fit.
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY;
        }}
        className="flex min-w-0 items-center gap-1 overflow-x-auto overscroll-x-contain [scrollbar-width:none]"
      >
        {pages.map((m) => {
          const on = m.path === open.path;
          return (
            <ContextMenu
              key={m.path}
              items={
                pages.length > 1
                  ? [{ label: "Delete", danger: true, onSelect: () => void remove(m) }]
                  : []
              }
            >
              <button
                type="button"
                role="tab"
                aria-selected={on}
                title={m.path}
                ref={
                  on
                    ? (el) => el?.scrollIntoView({ block: "nearest", inline: "nearest" })
                    : undefined
                }
                onClick={() => !on && onOpen(m.path)}
                className={cn(
                  "inline-flex h-7 max-w-48 shrink-0 items-center gap-1.5 rounded-[var(--radius-control)] px-2 text-xs",
                  on ? "bg-selected text-fg" : "text-muted hover:bg-surface-3 hover:text-fg",
                )}
              >
                <ImageIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{displayName(m.path)}</span>
              </button>
            </ContextMenu>
          );
        })}
      </div>
      <Menu
        align="start"
        trigger={
          <Button size="sm" variant="ghost" icon={PlusIcon}>
            Add picture
          </Button>
        }
        items={[
          { label: "New picture", icon: PlusIcon, onSelect: () => void add(false) },
          { label: "Copy of this one", icon: CopyIcon, onSelect: () => void add(true) },
        ]}
      />
    </div>
  );
}
