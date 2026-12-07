import { platformView } from "@/areas/build/model";
import { parseSelection } from "@/areas/releases/model";
import {
  useBuild,
  useDirection,
  useDocs,
  useProjectId,
  useReleases,
  useSections,
  useSkins,
} from "@/data/project";
import { useApp } from "@/stores/app";
import { type GameAsk, gameAsk, gameRoute } from "./game";
import { type Place, placeOf } from "./place";
import { releaseAsk } from "./release";
import { skinAsk } from "./skin";
import { useDock } from "./store";

/** The place the dock is in now, live from the route, the selection and the project. */
export function usePlace(): Place {
  const project = useProjectId();
  const area = useApp((s) => s.route.area);
  const routePath = useApp((s) => s.route.path);
  const params = useApp((s) => s.route.params);
  const artImage = useApp((s) => s.art?.img);
  const selection = useApp((s) => s.selection);
  const where = useApp((s) => s.where);
  const preset = useDock((s) => (s.preset?.area === area ? s.preset : null));
  const direction = useDirection();
  const docs = useDocs();
  const releases = useReleases();
  const build = useBuild();
  const skins = useSkins();
  const gamePath = gameRoute(area, routePath);
  let game: GameAsk | undefined;
  if (gamePath) game = gameAsk(gamePath, { cards: direction?.cards ?? [], docs: docs ?? [] });
  else if (area === "releases" && releases) {
    // The release in view, else the one its open task is in, else the current one.
    const open = parseSelection(params);
    const ofTask =
      open?.kind === "task"
        ? releases.releases.find((r) => r.tasks.some((t) => t.id === open.id))?.id
        : undefined;
    const id = routePath[0] || ofTask || releases.current;
    const release = releases.releases.find((r) => r.id === id) ?? releases.releases[0];
    if (release) game = releaseAsk(release, open);
  } else if (area === "reskin") {
    // A skin's page: the dock works on that skin.
    const skin = skins?.find((s) => s.id === routePath[0]);
    if (skin) game = skinAsk(skin, routePath[1]);
  }
  return placeOf({
    project,
    area,
    selection,
    where,
    game,
    preset,
    gameSection: area === "section" ? routePath[0] : undefined,
    rigTab:
      area === "characters" && ["scene", "moves", "body", "outfits"].includes(routePath[1] ?? ""),
    build: area === "build" && build ? platformView(build, routePath[0]).current : undefined,
    artImage,
  });
}

/** The section's own jobs, for picking one from the words. */
export function useSectionJobs(section: string): string[] {
  const sections = useSections();
  return Object.keys(sections?.find((s) => s.id === section)?.jobs ?? {});
}
