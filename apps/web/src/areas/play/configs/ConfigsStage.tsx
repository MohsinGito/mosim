import { usePlay } from "@/stores/play";
import { useGameDevice } from "../GameView";
import type { Session } from "../link";
import { SideBySide } from "./SideBySide";
import { useSettleLocal, useTune, useTuning } from "./store";

/**
 * Configs over Play's view (doc 18): with changes, old and new side by side in place of the
 * game: two copies replay what the player just did from the same moment, one with the old
 * values and one with the new. The knobs themselves are changed in the list and the inspector.
 */
export function ConfigsStage({
  session,
  game,
}: {
  session: Session | undefined;
  /** The Game view shows: side by side only makes sense over it. */
  game: boolean;
}) {
  const { files } = useTuning(session);
  useSettleLocal(files);
  const run = useTune((s) => s.run);
  const muted = usePlay((s) => s.muted);
  const { device } = useGameDevice();
  if (!run || !device || !game) return null;
  return (
    <div className="absolute inset-0 z-10 flex bg-chrome">
      <SideBySide run={run} device={device} muted={muted} inset={0} />
    </div>
  );
}
