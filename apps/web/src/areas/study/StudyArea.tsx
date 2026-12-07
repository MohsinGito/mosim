import { useEffect } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useIntake, useProjectId } from "@/data/project";
import { AreaHeader, Button, Skeleton } from "@/kit";
import { GamepadIcon } from "@/kit/icons";
import { useApp } from "@/stores/app";
import { CopyStep } from "../game/start/Copy";
import { OpenTabs } from "../shared/OpenTabs";
import { routeTabs } from "../shared/routeTabs";
import { BringPrompt, StudyBar } from "./BringPrompt";
import { GamePage } from "./GamePage";
import { gamesOf, parseRoute } from "./model";
import { Shelf } from "./Shelf";

/** Study's open tabs, per project: each game opened from the home keeps a tab (key: its source id). */
const useStudyTabs = routeTabs("mosim.study.tabs");

/**
 * The Study area (route `study`, `docs/plans/study.md`): taking other games apart. A home with your
 * games (`#/study`) and Bring a game (`#/study/bring`, one prompt), with each game opened as a tab
 * beside it, like Studio and Animation (`#/study/game/<source>/<tab>`: its X-ray, screens, characters, systems, numbers, feel, and Bring to my game). Each job starts a
 * fresh study agent on the side; every page fills in as it learns.
 */
export default function StudyArea() {
  const intake = useIntake();
  const projectId = useProjectId();
  const path = useApp((s) => s.route.path);
  const navigate = useApp((s) => s.navigate);
  const tabs = useStudyTabs((s) => (projectId ? s.open[projectId] : undefined)) ?? [];
  const games = intake ? gamesOf(intake.sources) : undefined;
  let route = parseRoute(path);
  if (route.page === "shelf" && games?.length === 0 && !intake?.study) route = { page: "bring" };
  const asked = route.page === "game" ? route.source : undefined;
  const game = asked ? games?.find((g) => g.id === asked) : undefined;
  if (route.page === "game" && games && !game) route = { page: "shelf" };
  const openKey = game?.id;

  // What's opened gets its tab, which remembers the page it's on.
  const pathKey = path.join("/");
  useEffect(() => {
    if (projectId && openKey)
      useStudyTabs.getState().add(projectId, { key: openKey, path: pathKey.split("/") });
  }, [projectId, openKey, pathKey]);
  // A deleted game's tab goes with it.
  useEffect(() => {
    if (!projectId || !games) return;
    for (const t of useStudyTabs.getState().open[projectId] ?? [])
      if (!games.some((g) => g.id === t.key)) useStudyTabs.getState().remove(projectId, t.key);
  }, [projectId, games]);

  if (intake === undefined || !games) return <Skeleton lines={6} className="p-8" />;
  if (intake === null) return null;

  const closeTab = (key: string) => {
    if (!projectId) return;
    const i = tabs.findIndex((t) => t.key === key);
    useStudyTabs.getState().remove(projectId, key);
    if (key !== openKey) return;
    const next = tabs[i + 1] ?? tabs[i - 1];
    navigate("study", next && next.key !== key ? next.path : []);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <AreaHeader
        tabs={
          <OpenTabs
            label="Open games"
            home={!openKey}
            onHome={() => navigate("study", [])}
            tabs={tabs.map((t) => ({
              key: t.key,
              label: games.find((g) => g.id === t.key)?.name ?? t.key,
              icon: GamepadIcon,
              on: t.key === openKey,
              onClick: () => navigate("study", t.path),
              onClose: () => closeTab(t.key),
            }))}
          />
        }
        actions={
          route.page === "game" && game ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => navigate("study", ["game", game.id, "copy"])}
            >
              Bring to my game
            </Button>
          ) : undefined
        }
      />
      {route.page === "game" && game ? (
        <GamePage intake={intake} game={game} tab={route.tab} area={route.area} />
      ) : route.page === "bring" ? (
        <BringPrompt intake={intake} />
      ) : route.page === "ours" ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <CopyStep intake={intake} onProceed={() => navigate("design", [])} />
        </div>
      ) : (
        <>
          <Shelf intake={intake} />
          <StudyBar />
        </>
      )}
    </div>
  );
}

/**
 * Starts a fresh study session for one job (`message`), or to study everything when unset.
 * Every Study button gets its own session; replies in the dock go to the open one.
 */
export async function tellStudy(project: string | null, message?: string) {
  if (!project) return;
  try {
    await rpc("intake.study", { project, ...(message ? { message } : {}) });
  } catch (e) {
    toast.error((e as Error).message);
  }
}

/** How the agent is told about one game: its name and where its folder is. */
export function gameRef(game: { id: string; name: string }): string {
  return `${game.name} (\`.mosim/reference/${game.id}/\`)`;
}
