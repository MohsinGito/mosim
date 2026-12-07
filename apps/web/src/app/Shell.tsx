import { useEffect, useRef } from "react";
import { ArtOverlay } from "@/areas/art/ArtOverlay";
import { SharedGame } from "@/areas/play/SharedGame";
import { AgentExports } from "@/areas/studio/AgentExports";
import { CommentMode } from "@/comments";
import { rpc, useSocketStatus } from "@/data/core";
import { useFileRefresh } from "@/data/files";
import { useIntake, useProject, useProjectId, useProjects } from "@/data/project";
import { HereSync } from "@/dock/here";
import { MakeDock } from "@/dock/MakeDock";
import { useDock } from "@/dock/store";
import { Button, ConfirmHost, EmptyState, Spinner } from "@/kit";
import { cn } from "@/lib/utils";
import { NewsWatch } from "@/news";
import { PictureRenders } from "@/picture/Renders";
import { useApp } from "@/stores/app";
import { applyPreferences, usePreferences } from "@/stores/preferences";
import { ActivityBar } from "./ActivityBar";
import { AreaHost } from "./AreaHost";
import { dockHere } from "./areas";
import { CommandPalette } from "./CommandPalette";
import { useGlobalHotkeys } from "./hotkeys";
import { OpenProjectDialog } from "./OpenProjectDialog";
import { TitleBar } from "./TitleBar";
import { Welcome } from "./Welcome";

/** A floating panel on the chrome: areas, the dock and the welcome screen each sit in one. */
export const PANEL =
  "flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-[var(--radius-sheet)] border border-line bg-bg shadow-raised";

export function Shell() {
  useGlobalHotkeys();
  const theme = usePreferences((s) => s.theme);
  const density = usePreferences((s) => s.density);
  const reduceMotion = usePreferences((s) => s.reduceMotion);
  const accent = usePreferences((s) => s.accent);
  const fontSize = usePreferences((s) => s.fontSize);
  useEffect(
    () => applyPreferences({ theme, density, reduceMotion, accent, fontSize }),
    [theme, density, reduceMotion, accent, fontSize],
  );

  return (
    <div className="flex h-full flex-col">
      <TitleBar />
      <Body />
      <CommandPalette />
      <OpenProjectDialog />
      <ConfirmHost />
      <PictureRenders />
      <AgentExports />
    </div>
  );
}

/** Whether the window opened on the default place (no `#/…` to restore). */
const OPENED_ON_DEFAULT = typeof window !== "undefined" && !window.location.hash;

/**
 * Mosim opens on Play, but a game that isn't set up yet has nothing to play: it opens on the
 * Study tab instead. Only on launch; Play stays reachable after.
 */
function useSetupFirst() {
  const intake = useIntake();
  const navigate = useApp((s) => s.navigate);
  const checked = useRef(!OPENED_ON_DEFAULT);
  useEffect(() => {
    if (checked.current || intake === undefined) return;
    checked.current = true;
    const setUp = intake == null || intake.settled || intake.roadmap;
    if (!setUp && useApp.getState().route.area === "play") navigate("study");
  }, [intake, navigate]);
}

function Body() {
  const status = useSocketStatus();
  const projectId = useProjectId();
  const projects = useProjects();
  const project = useProject();
  const route = useApp((s) => s.route);
  const dockOpen = useApp((s) => s.dockOpen);
  const fullDock = useDock((s) => s.full);
  const artOpen = useApp((s) => s.art !== null);
  const setProject = useApp((s) => s.setProject);
  const health = project?.health;
  useFileRefresh();
  useSetupFirst();

  // Going to another place leaves a full-screen dock (its open board).
  const place = `${route.area}/${route.path.join("/")}`;
  useEffect(() => {
    if (place) useDock.setState({ full: false, board: false });
  }, [place]);

  // The window's title names its project (the macOS Window menu, the taskbar, ⌘` switching).
  const projectName = project?.config.name;
  useEffect(() => {
    document.title = projectName ? `${projectName} — Mosim` : "Mosim";
  }, [projectName]);

  // Reopen the last project after a core restart (the core forgets open projects), or the one a
  // restored desktop window was opened on (a path, no id yet).
  const projectPath = useApp((s) => s.projectPath);
  const known = projects?.open.some((p) => p.id === projectId) ?? false;
  const lost = Boolean(projects && (projectId ? !known : projectPath));
  const reopening = useRef(false);
  useEffect(() => {
    if (!lost || reopening.current) return;
    reopening.current = true;
    const done = () => {
      reopening.current = false;
    };
    if (!projectPath) {
      setProject(null);
      done();
      return;
    }
    rpc("project.open", { path: projectPath })
      .then((summary) => setProject(summary.id, summary.root))
      .catch(() => setProject(null))
      .finally(done);
  }, [lost, projectPath, setProject]);

  if (status !== "open" && !projects) {
    return (
      <main className="flex min-h-0 flex-1 px-2 pb-2">
        <div className={PANEL}>
          <EmptyState
            art="signal"
            title={
              status === "connecting"
                ? "Connecting to the Mosim core…"
                : "The Mosim core isn't running"
            }
          >
            {status === "connecting" ? (
              <span className="inline-flex items-center gap-2">
                <Spinner /> One moment.
              </span>
            ) : (
              "Run `mosim serve`; Mosim reconnects."
            )}
          </EmptyState>
        </div>
      </main>
    );
  }

  if (!projectId || !known) {
    return (
      <main className="flex min-h-0 flex-1 px-2 pb-2">
        <div className={PANEL}>
          {lost ? (
            <EmptyState art="lantern" title="Reopening your game…" compact>
              <Spinner />
            </EmptyState>
          ) : (
            <Welcome />
          )}
        </div>
      </main>
    );
  }

  const badges = {
    ui: health?.lintErrors ?? 0,
    game: health?.proposals ?? 0,
  };
  const showDock = dockOpen && (dockHere(route) || artOpen);
  // A full-screen dock hides the area (kept mounted, so its game keeps running).
  const full = fullDock && showDock;
  return (
    <main className="flex min-h-0 flex-1 gap-2 pr-2 pb-2">
      <HereSync />
      <NewsWatch />
      <CommentMode />
      <ActivityBar badges={badges} />
      {/* Relative: the shared game is placed over its slot, in the area or in the dock. */}
      <div className="relative flex min-h-0 min-w-0 flex-1 gap-2">
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-2", full && "hidden")}>
          <div className={cn(PANEL, "relative")}>
            <AreaHost />
            <ArtOverlay />
          </div>
        </div>
        {showDock ? <MakeDock /> : null}
        <SharedGame session="game" />
      </div>
      {!project ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <Button variant="ghost" loading>
            Loading project
          </Button>
        </div>
      ) : null}
    </main>
  );
}
