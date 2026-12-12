import { type ComponentProps, useEffect, useState } from "react";
import { useComments } from "@/comments";
import { useProject, useProjectId, useProjects, useSessions } from "@/data/project";
import { useToolUpdates } from "@/data/queries";
import { Kbd, Menu, type MenuItem, Popover, Spinner, Tooltip } from "@/kit";
import {
  Bot,
  Check,
  ChevronDown,
  FolderOpen,
  type IconType,
  LogoMark,
  MessageSquare,
  Plus,
  Search,
  Settings,
  Sparkles,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { NewsList, useHasNew } from "@/news";
import { useApp } from "@/stores/app";
import { useKeymap } from "@/stores/keymap";
import { dockHere } from "./areas";
import { useOpenProject } from "./projectActions";

/** The desktop app on macOS: the traffic lights sit at the header's left. */
const MAC_DESKTOP = window.mosim?.platform === "darwin";

/**
 * Logo, project switcher, command palette, then Comment, Ask, Agents and Settings (doc 01,
 * doc 28). With no project open it keeps only the recent-projects menu. Ask shows only where the
 * dock can open; it toggles the dock and stays highlighted while it is open.
 */
export function TitleBar() {
  const fullScreen = useFullScreen();
  const project = useProject();
  const hasProject = Boolean(useProjectId());
  const projects = useProjects();
  const openPalette = useApp((s) => s.openPalette);
  const setOpenDialog = useApp((s) => s.setOpenProjectDialog);
  const toggleDock = useApp((s) => s.toggleDock);
  const dockOpen = useApp((s) => s.dockOpen);
  const railCollapsed = useApp((s) => s.railCollapsed);
  const toggleRail = useApp((s) => s.toggleRail);
  const route = useApp((s) => s.route);
  const openProject = useOpenProject();
  const opening = useApp((s) => s.opening);
  const openingName = opening && projects?.recent.find((r) => r.path === opening)?.name;
  const dockShows = dockHere(route);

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
      {hasProject ? (
        <ProjectTools
          dockHere={dockShows}
          dockOpen={dockOpen}
          openPalette={() => openPalette()}
          toggleDock={toggleDock}
        />
      ) : null}
    </header>
  );
}

/**
 * The header's middle and right: search, then buttons for
 * Ask (the dock toggle, where the dock can open), Agents and Settings with their badge dots.
 */
function ProjectTools({
  dockHere,
  dockOpen,
  openPalette,
  toggleDock,
}: {
  dockHere: boolean;
  dockOpen: boolean;
  openPalette: () => void;
  toggleDock: (open?: boolean) => void;
}) {
  const dockCombo = useKeymap((s) => s.bindings.dock);
  const commentCombo = useKeymap((s) => s.bindings.comment);
  const commenting = useComments((s) => s.on);
  const setCommenting = useComments((s) => s.setOn);
  const area = useApp((s) => s.route.area);
  const navigate = useApp((s) => s.navigate);
  const sessions = useSessions();
  const toolUpdates = useToolUpdates();
  const working = sessions?.filter((r) => r.status === "running" || r.status === "checking");
  const count = working?.length ?? 0;
  const news = useHasNew();
  const [newsOpen, setNewsOpen] = useState(false);
  return (
    <>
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
      <div className="flex shrink-0 items-center gap-1.5">
        <TitleIcon
          icon={MessageSquare}
          text="Comment"
          label={commenting ? "Stop commenting (Esc)" : "Comment: draw a box on anything"}
          shortcut={commentCombo}
          on={commenting}
          iris
          onClick={() => setCommenting(!commenting)}
        />
        {dockHere ? (
          <TitleIcon
            icon={Bot}
            text="Ask Agent"
            label={dockOpen ? "Hide agents" : "Agents"}
            shortcut={dockCombo}
            on={dockOpen}
            dot={count > 0}
            iris
            onClick={() => toggleDock()}
          />
        ) : null}
        <Popover
          open={newsOpen}
          onOpenChange={setNewsOpen}
          align="end"
          className="w-80"
          trigger={<TitleIcon icon={Sparkles} label="What's new" on={newsOpen} dot={news} />}
        >
          <NewsList />
        </Popover>
        <TitleIcon
          icon={Settings}
          label="Settings"
          on={area === "settings"}
          dot={(toolUpdates.data?.length ?? 0) > 0}
          onClick={() => navigate("settings")}
        />
      </div>
    </>
  );
}

/**
 * A 30px icon button in the header (with a word beside the icon when `text` is given), with a warn
 * dot when something there wants a look. As a popover's trigger it takes the popover's props.
 */
function TitleIcon({
  icon: Icon,
  text,
  label,
  shortcut,
  on,
  dot,
  iris,
  ...rest
}: {
  icon: IconType;
  text?: string;
  label: string;
  shortcut?: string | undefined;
  on: boolean;
  dot?: boolean;
  iris?: boolean;
} & Omit<ComponentProps<"button">, "children" | "className" | "type">) {
  return (
    <Tooltip content={label} shortcut={shortcut}>
      <button
        type="button"
        {...rest}
        aria-label={label}
        aria-pressed={on}
        className={cn(
          "relative flex h-[30px] items-center justify-center gap-1.5 rounded-[var(--radius-control)] text-muted",
          text ? "px-2.5 text-sm" : "w-[30px]",
          " transition-colors hover:bg-surface-2 hover:text-fg",
          iris && "text-iris hover:text-iris",
          on &&
            (iris ? "bg-iris/15 hover:bg-iris/20" : "bg-selected text-accent hover:bg-selected-2"),
        )}
      >
        <Icon className="size-4" aria-hidden />
        {text ? <span className="whitespace-nowrap">{text}</span> : null}
        {dot ? (
          <span className="absolute top-1 right-1 size-2 rounded-full bg-warn ring-2 ring-chrome" />
        ) : null}
      </button>
    </Tooltip>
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
