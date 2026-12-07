import { useEffect } from "react";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { IntakeState } from "@/generated/IntakeState";
import type { Source } from "@/generated/Source";
import { AreaBar, Skeleton, Tabs } from "@/kit";
import { useApp } from "@/stores/app";
import { isWorking } from "../game/start/model";
import { BringToGame } from "./BringToGame";
import { Characters } from "./Characters";
import { Feel } from "./Feel";
import { type GameTab, TABS } from "./model";
import { Numbers } from "./Numbers";
import { Screens } from "./Screens";
import { Systems } from "./Systems";
import { Xray } from "./Xray";

/** While the study works, the page asks for what is new this often (ms). */
const LIVE_MS = 6_000;

/**
 * One game's page (`#/study/game/<source>/<tab>`), open in its own tab: its page tabs in a bar
 * over the page (Bring to my game sits in the area's header). It opens empty and fills in as the study learns.
 */
export function GamePage({
  intake,
  game,
  tab,
  area,
}: {
  intake: IntakeState;
  game: Source;
  tab: GameTab;
  area: string | undefined;
}) {
  const project = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const xray = intake.xrays.find((x) => x.source === game.id);
  const working = intake.study ? isWorking(intake.study) : false;
  const detail = useRpc("intake.game", project ? { project, source: game.id } : null, {
    refetchInterval: working ? LIVE_MS : false,
  });
  // What the topic says changed (a step, a decode, the X-ray) shows on every tab at once.
  const stamp = JSON.stringify([game.steps, game.media.length, game.digests.length, xray]);
  const { refetch } = detail;
  useEffect(() => {
    if (stamp) void refetch();
  }, [stamp, refetch]);

  const go = (to: GameTab, more: string[] = []) =>
    navigate("study", ["game", game.id, to, ...more]);

  return (
    <>
      <AreaBar tabs={<Tabs<GameTab> size="sm" value={tab} onChange={(t) => go(t)} tabs={TABS} />} />
      <div className="min-h-0 flex-1 overflow-auto">
        {tab === "xray" ? (
          <Xray game={game} xray={xray} area={area} onArea={(a) => go("xray", [a])} />
        ) : !detail.data ? (
          <Skeleton lines={8} className="mx-auto max-w-[1120px] p-7" />
        ) : tab === "screens" ? (
          <Screens game={game} detail={detail.data} />
        ) : tab === "characters" ? (
          <Characters game={game} detail={detail.data} />
        ) : tab === "systems" ? (
          <Systems
            game={game}
            detail={detail.data}
            picked={area}
            onPick={(id) => go("systems", [id])}
            onTable={(t) => go("numbers", [t])}
          />
        ) : tab === "numbers" ? (
          <Numbers
            game={game}
            detail={detail.data}
            picked={area}
            onPick={(t) => go("numbers", [t])}
          />
        ) : tab === "feel" ? (
          <Feel game={game} detail={detail.data} xray={xray} />
        ) : (
          <BringToGame game={game} detail={detail.data} xray={xray} />
        )}
      </div>
    </>
  );
}
