import { useEffect, useState } from "react";
import { useProject, useProjectId, useProjects } from "@/data/project";
import { Kbd, Menu, type MenuItem, Spinner, Tooltip } from "@/kit";
import { Check, ChevronDown, FolderOpen, LogoMark, Plus, Search } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useOpenProject } from "./projectActions";

/** The desktop app on macOS: the traffic lights sit at the header's left. */
const MAC_DESKTOP = window.mosim?.platform === "darwin";

/**
 * Logo, project switcher and command palette (doc 01). Comment, Ask Agent and Settings are hidden
 * for now; their shortcuts and the palette still reach them. With no project open it keeps only
 * the recent-projects menu.
 */
export function TitleBar() {
  const fullScreen = useFullScreen();
  const project = useProject();
  const hasProject = Boolean(useProjectId());
  const projects = useProjects();
  const openPalette = useApp((s) => s.openPalette);
  const setOpenDialog = useApp((s) => s.setOpenProjectDialog);
  const railCollapsed = useApp((s) => s.railCollapsed);
  const toggleRail = useApp((s) => s.toggleRail);
  const openProject = useOpenProject();
  const opening = useApp((s) => s.opening);
  const openingName = opening && projects?.recent.find((r) => r.path === opening)?.name;

  const items: (MenuItem | "separator")[] = [
    ...(projects?.recent ?? []).slice(0, 8).map((r) => ({
      label: r.name,
      icon: r.path === project?.root ? Check : FolderOpen,
      disabled: !r.exists || opening !== null,
      onSelect: () => void openProject(r.path),
    })),
    "separator",
    {
      label: "Open folder…",
      icon: FolderOpen,
      shortcut: "⌘O",
      onSelect: () => setOpenDialog(true),
    },
    { label: "New game in a folder…", icon: Plus, onSelect: () => setOpenDialog(true) },
  ];

  return (
    <header
      className={cn(
        "app-drag flex h-12 shrink-0 items-center gap-3 bg-chrome pl-4",
        MAC_DESKTOP && !fullScreen && "pl-[84px]",
      )}
      // In the desktop app the window controls sit over the header's right end (Windows, Linux).
      style={{
        paddingRight:
          "calc(100vw - env(titlebar-area-x, 0px) - env(titlebar-area-width, 100vw) + 8px)",
      }}
    >
      {hasProject ? (
        <Tooltip content={railCollapsed ? "Show side bar labels" : "Icons only side bar"}>
          <button
            type="button"
            aria-label={railCollapsed ? "Show side bar labels" : "Icons only side bar"}
            aria-pressed={railCollapsed}
            onClick={toggleRail}
            className="grid size-[30px] shrink-0 place-items-center rounded-[var(--radius-control)] transition-colors hover:bg-surface-2"
          >
            <Logo size={20} />
          </button>
        </Tooltip>
      ) : (
        <Logo size={20} />
      )}
      <AppMenus />
      <Menu
        align="start"
        items={items}
        trigger={
          <button
            type="button"
            className="flex h-8 max-w-64 items-center gap-1.5 rounded-[var(--radius-control)] px-2.5 text-base font-semibold text-fg hover:bg-surface-2"
          >
            {opening ? <Spinner className="shrink-0 text-accent" /> : null}
            <span className="truncate">
              {opening
                ? `Opening ${openingName ?? "game"}…`
                : (project?.config.name ?? (hasProject ? "No project" : "Open recent"))}
            </span>
            <ChevronDown className="size-3.5 text-faint" />
          </button>
        }
      />
      {hasProject ? <ProjectTools openPalette={() => openPalette()} /> : null}
    </header>
  );
}

/** The header's middle: search and the command palette. */
function ProjectTools({ openPalette }: { openPalette: () => void }) {
  return (
    <div className="flex flex-1 justify-center">
      <button
        type="button"
        onClick={() => openPalette()}
        className="flex h-8 w-full max-w-[520px] items-center gap-2 rounded-[var(--radius-card)] border border-line bg-surface px-3 text-sm text-faint shadow-raised transition-colors hover:border-line-2 hover:text-muted"
      >
        <Search className="size-4" />
        <span className="truncate">Search screens, moments, code, or run a command</span>
        <Kbd className="ml-auto">Mod+K</Kbd>
      </button>
    </div>
  );
}

/** Whether the desktop window is in full screen, where macOS hides the traffic lights. */
function useFullScreen() {
  const [fullScreen, setFullScreen] = useState(false);
  useEffect(() => window.mosim?.onFullScreen(setFullScreen), []);
  return fullScreen;
}

/**
 * The desktop app's menus (File, Edit, View…) on Windows and Linux, where the header replaces the
 * native title bar and its menu bar. Each opens the real application menu under its button.
 */
function AppMenus() {
  const [menus, setMenus] = useState<string[]>([]);
  useEffect(() => {
    void window.mosim
      ?.menus()
      .then(setMenus)
      .catch(() => {});
  }, []);
  if (menus.length === 0) return null;
  return (
    <nav aria-label="Application menu" className="-ml-1 flex shrink-0 items-center">
      {menus.map((label, i) => (
        <button
          key={label}
          type="button"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            void window.mosim?.openMenu(i, r.left, r.bottom + 4);
          }}
          className="h-7 rounded-[var(--radius-control)] px-2 text-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg"
        >
          {label}
        </button>
      ))}
    </nav>
  );
}

/** The Mosim mark (brand/logo-color.svg). */
export function Logo({ size = 22 }: { size?: number }) {
  return <LogoMark size={size} />;
}
