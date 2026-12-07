import { useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { GameDetail } from "@/generated/GameDetail";
import type { GameXray } from "@/generated/GameXray";
import type { Source } from "@/generated/Source";
import { Button } from "@/kit";
import { ArrowRight, Sparkles } from "@/kit/icons";
import { secs } from "./model";
import { Cite, NotMeasured, SectionTitle } from "./parts";
import { gameRef, tellStudy } from "./StudyArea";

/** Feel: each moment's measured timing and speed shape, with where it was measured; the quality bar. */
export function Feel({
  game,
  detail,
  xray,
}: {
  game: Source;
  detail: GameDetail;
  xray: GameXray | undefined;
}) {
  const project = useProjectId();
  const [busy, setBusy] = useState(false);
  const moments = detail.feel;
  const longest = Math.max(1, ...moments.map((m) => m.ms));
  const named = moments.filter((m) => m.named).length;
  const feel = xray?.areas.find((a) => a.id === "feel");
  const audio = xray?.areas.find((a) => a.id === "audio");

  // Copy the measured timings into our Feel: the pick, then tools write the feel files.
  const copy = async () => {
    if (!project) return;
    setBusy(true);
    try {
      await rpc("intake.pick", { project, source: game.id, area: "feel", pick: "copy" });
      const out = await rpc("intake.bring", { project, source: game.id });
      if (out.written.length)
        toast.success(`${out.written.length} feel files written from its timings`);
      else toast.info("Picked. Its timings come in once the study names its moments.");
      for (const p of out.problems.slice(0, 3)) toast.error(p);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-auto grid w-full max-w-[1120px] gap-5 px-7 py-6">
      <div className="flex flex-wrap items-end gap-3">
        <div className="grid flex-1 gap-0.5">
          <SectionTitle title="How it feels, measured" />
          <span className="text-xs text-faint">
            Timings come from the game's own animation files and the video's frames. Nothing is
            guessed.
          </span>
        </div>
        {named > 0 ? (
          <Button
            size="sm"
            variant="primary"
            icon={ArrowRight}
            loading={busy}
            onClick={() => void copy()}
          >
            Copy to my Feel
          </Button>
        ) : (
          <Button
            size="sm"
            variant="outline"
            icon={Sparkles}
            onClick={() =>
              void tellStudy(
                project,
                `Name the feel moments of ${gameRef(game)} from its measured clips and video changes in \`feel-map.json\`, with its quality bar.`,
              )
            }
          >
            Name its moments
          </Button>
        )}
      </div>

      {moments.length === 0 ? (
        <p className="text-sm text-muted">
          No timings yet: <NotMeasured />. They come from its animation files or a video of it.
        </p>
      ) : (
        <div className="overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface">
          <div className="grid grid-cols-[minmax(120px,1.2fr)_minmax(120px,2fr)_minmax(80px,1fr)_minmax(120px,1fr)] gap-3 border-b border-line px-4 py-2 text-2xs font-semibold tracking-wide text-faint uppercase">
            <span>Moment</span>
            <span>How long it takes</span>
            <span>Speed shape</span>
            <span>Measured from</span>
          </div>
          {moments.map((m) => (
            <div
              key={`${m.name}-${m.cite}`}
              {...dragRef(`study:${game.id}/feel/${m.name.replace(/\s+/g, "_")}`, m.name)}
              className="grid grid-cols-[minmax(120px,1.2fr)_minmax(120px,2fr)_minmax(80px,1fr)_minmax(120px,1fr)] items-center gap-3 border-b border-line px-4 py-2 text-sm last:border-b-0"
            >
              <span className={m.named ? "truncate text-fg" : "truncate text-muted"} title={m.name}>
                {m.name}
              </span>
              <span className="flex items-center gap-2">
                <span
                  className="h-1.5 rounded-full bg-accent"
                  style={{ width: `${(m.ms / longest) * 100}%` }}
                />
                <span className="shrink-0 text-xs text-muted tabular-nums">{secs(m.ms)}</span>
              </span>
              <span className="truncate text-xs text-muted">{m.curve ?? <NotMeasured />}</span>
              <span className="truncate">
                <Cite>{m.cite.replace(/^[a-z]+:[^#]+#/, "")}</Cite>
              </span>
            </div>
          ))}
        </div>
      )}

      <SectionTitle title="Its quality bar" note="What the agent noted while watching" />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {detail.bar.map((b) => (
          <div
            key={b.key}
            className="grid content-start gap-1 rounded-[var(--radius-card)] border border-line bg-surface p-3"
          >
            <b className="text-sm capitalize">{b.key}</b>
            <p className="text-sm text-muted">{b.text}</p>
          </div>
        ))}
        {feel?.facts.map((f) => (
          <div
            key={f.text}
            className="rounded-[var(--radius-card)] border border-line bg-surface p-3 text-sm text-muted"
          >
            {f.text}
            <Cite>{f.cite}</Cite>
          </div>
        ))}
        <div className="grid content-start gap-1 rounded-[var(--radius-card)] border border-line bg-surface p-3">
          <b className="text-sm">Sound</b>
          {audio && audio.facts.length > 0 ? (
            audio.facts.map((f) => (
              <p key={f.text} className="text-sm text-muted">
                {f.text}
                <Cite>{f.cite}</Cite>
              </p>
            ))
          ) : (
            <p className="text-sm">
              <NotMeasured>Not measured.</NotMeasured>
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
