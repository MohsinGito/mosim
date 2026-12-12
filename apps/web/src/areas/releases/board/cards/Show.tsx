import { useEffect, useState } from "react";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { CardView } from "@/generated/CardView";
import type { Shown } from "@/generated/Shown";
import type { ShownFrame } from "@/generated/ShownFrame";
import { Button } from "@/kit";
import { Pause, Play } from "@/kit/icons";
import { fileUrl } from "@/lib/core";

/** How much slower than the game the strip plays, so a two-frame flash can be seen. */
const SLOW = 4;

/**
 * Show: the thing playing, as the renderer's pictures over time (`show.render`, the same files
 * `mosim show` gives an agent), with the reference clip above it at the same times. One button.
 */
export function Show({ view }: { view: CardView }) {
  const project = useProjectId();
  const [shown, setShown] = useState<Shown | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [at, setAt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const count = shown?.frames.length ?? 0;

  useEffect(() => {
    if (!playing || !shown || count < 2) return;
    const now = shown.frames[at]?.t ?? 0;
    const next = shown.frames[(at + 1) % count]?.t ?? 0;
    const wait = Math.max(40, (next > now ? next - now : 0.1) * 1000 * SLOW);
    const timer = window.setTimeout(() => setAt((i) => (i + 1) % count), wait);
    return () => window.clearTimeout(timer);
  }, [playing, shown, at, count]);

  const play = () => {
    if (shown) {
      setPlaying((p) => !p);
      return;
    }
    if (!project) return;
    setBusy(true);
    setError(null);
    rpc("show.render", {
      project,
      show: {
        what: view.of,
        ...(view.beside ? { beside: view.beside } : {}),
        sheet: false,
        silhouette: false,
        xray: false,
        graph: false,
      },
    })
      .then((s) => {
        setShown(s);
        setAt(0);
        setPlaying(true);
      })
      .catch((e: Error) => setError(e.message))
      .finally(() => setBusy(false));
  };

  return (
    <div className="flex size-full flex-col gap-2 p-2" data-ui>
      <div className="grid min-h-0 flex-1 auto-rows-fr gap-1">
        {shown && shown.beside.length > 0 ? (
          <Frame project={project} frame={nearest(shown.beside, shown.frames[at]?.t)} />
        ) : null}
        {shown ? (
          <Frame project={project} frame={shown.frames[at]} />
        ) : (
          <div className="grid place-items-center rounded-[var(--radius-control)] bg-bg-2 text-sm text-faint">
            {error ?? (busy ? "Playing it…" : "Press play to see it")}
          </div>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button
          size="sm"
          icon={playing ? Pause : Play}
          loading={busy}
          onClick={play}
          aria-label={playing ? "Pause" : "Play"}
        >
          {playing ? "Pause" : "Play"}
        </Button>
        {shown && count > 0 ? (
          <input
            type="range"
            aria-label="Frame"
            min={0}
            max={count - 1}
            value={at}
            onChange={(e) => {
              setPlaying(false);
              setAt(Number(e.currentTarget.value));
            }}
            className="min-w-0 flex-1 accent-[var(--accent)]"
          />
        ) : null}
        {shown?.frames[at] ? (
          <span className="w-12 text-right text-xs text-muted tabular-nums">
            {shown.frames[at]?.t.toFixed(2)} s
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** The reference frame closest to the game's time `t`. */
function nearest(frames: ShownFrame[], t: number | undefined): ShownFrame | undefined {
  if (t === undefined) return frames[0];
  return frames.reduce<ShownFrame | undefined>(
    (best, f) => (!best || Math.abs(f.t - t) < Math.abs(best.t - t) ? f : best),
    undefined,
  );
}

function Frame({
  project,
  frame,
}: {
  project: string | null | undefined;
  frame: ShownFrame | undefined;
}) {
  if (!project || !frame) return <div className="rounded-[var(--radius-control)] bg-bg-2" />;
  return (
    <img
      src={fileUrl(project, frame.file)}
      alt={`At ${frame.t.toFixed(2)} s`}
      draggable={false}
      className="size-full min-h-0 rounded-[var(--radius-control)] bg-bg-2 object-contain"
    />
  );
}
