import { useState } from "react";
import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { GameDetail } from "@/generated/GameDetail";
import type { Source } from "@/generated/Source";
import { Button, Dialog, Skeleton } from "@/kit";
import { Sparkles } from "@/kit/icons";
import { fileUrl, previewUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { mockupDoc } from "../releases/plan";
import { clock, secs } from "./model";
import { Cite, NotMeasured, SectionTitle } from "./parts";
import { gameRef, tellStudy } from "./StudyArea";

const MOCKUP = /\.(html?|svg)$/i;

/** Files in one folder (none when it isn't there yet). */
export function useFolder(project: string | null, dir: string) {
  const list = useRpc("code.dir", project ? { project, dir } : null, { retry: false });
  return list.data?.filter((e) => !e.isDir).map((e) => e.path) ?? [];
}

/** Screens: the trailer as a timeline, store shots, its colours, redrawn screens, contact sheets. */
export function Screens({ game, detail }: { game: Source; detail: GameDetail }) {
  const project = useProjectId();
  const [big, setBig] = useState<string | null>(null);
  const m = detail.media;
  const mockups = useFolder(project, `.mosim/reference/${game.id}/mockups`).filter((f) =>
    MOCKUP.test(f),
  );
  if (!project) return null;
  const nothing =
    !m.seconds && m.shots.length === 0 && m.sheets.length === 0 && m.palette.length === 0;
  return (
    <div className="mx-auto grid w-full max-w-[1120px] gap-6 px-7 py-6">
      {nothing ? (
        <p className="text-sm text-muted">
          No screens yet: <NotMeasured>not measured</NotMeasured>. The agent's free tools grab store
          shots and pull frames from videos as it studies.
        </p>
      ) : null}
      {m.seconds ? <Timeline detail={detail} /> : null}

      {m.shots.length > 0 ? (
        <section className="grid gap-3">
          <SectionTitle title="Store screens" note={`${m.shots.length} pictures`} />
          <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            {m.shots.map((p, i) => (
              <button
                key={p}
                type="button"
                {...dragRef(`file:${p}`, `${game.name} screen ${i + 1}`)}
                onClick={() => setBig(p)}
                className="grid gap-1 text-left"
              >
                <span className="block aspect-[9/16] overflow-hidden rounded-[var(--radius-card)] border border-line bg-bg-2 hover:border-line-2">
                  <img
                    src={fileUrl(project, p)}
                    alt=""
                    loading="lazy"
                    className="size-full object-cover"
                  />
                </span>
                <Cite>screen {i + 1}</Cite>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {m.palette.length > 0 ? (
        <section className="grid gap-3">
          <SectionTitle title="Its colours" note="Sampled from its pictures" />
          <div className="flex flex-wrap gap-3">
            {m.palette.map((c) => (
              <span
                key={c}
                className="grid justify-items-center gap-1 text-2xs text-muted uppercase"
              >
                <i
                  className="block size-12 rounded-[var(--radius-control)] border border-line"
                  style={{ background: c }}
                />
                {c}
              </span>
            ))}
          </div>
        </section>
      ) : null}

      <section className="grid gap-3">
        <SectionTitle title="Redrawn screens" note="Its key screens as clean layouts" />
        {mockups.length === 0 ? (
          <Button
            size="sm"
            variant="outline"
            icon={Sparkles}
            className="justify-self-start"
            onClick={() =>
              void tellStudy(
                project,
                `Redraw the key screens of ${gameRef(game)} as mockups in \`.mosim/reference/${game.id}/mockups/\`, one file per screen, from its screenshots and data.`,
              )
            }
          >
            Redraw its screens as clean layouts
          </Button>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
            {mockups.map((f) => (
              <button
                key={f}
                type="button"
                {...dragRef(`file:${f}`, title(f))}
                onClick={() => setBig(f)}
                className="grid gap-1 text-left"
              >
                <span className="block aspect-[390/844] overflow-hidden rounded-[var(--radius-card)] border border-line hover:border-line-2">
                  {project ? (
                    // A picture of the page: the live page only runs when opened big.
                    <img
                      src={previewUrl(project, f)}
                      alt=""
                      loading="lazy"
                      draggable={false}
                      className="size-full object-cover object-top"
                    />
                  ) : null}
                </span>
                <span className="truncate text-xs text-muted capitalize">{title(f)}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {m.sheets.length > 0 ? (
        <section className="grid gap-3">
          <SectionTitle title="Contact sheets" note="Many frames in one picture" />
          <div className="grid grid-cols-[repeat(auto-fill,minmax(260px,1fr))] gap-3">
            {m.sheets.map((s) => (
              <button
                key={s.file}
                type="button"
                {...dragRef(`file:${s.file}`)}
                onClick={() => setBig(s.file)}
                className="grid gap-1 text-left"
              >
                <span className="block overflow-hidden rounded-[var(--radius-card)] border border-line bg-bg-2 hover:border-line-2">
                  <img src={fileUrl(project, s.file)} alt="" loading="lazy" className="w-full" />
                </span>
                <span className="text-2xs text-faint">
                  {s.frames} frames
                  {s.from != null && s.to != null ? ` · ${clock(s.from)}–${clock(s.to)}` : ""}
                </span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <Dialog
        open={big != null}
        onOpenChange={(o) => !o && setBig(null)}
        title={big ? title(big) : ""}
        className="w-[min(1100px,94vw)]"
      >
        {big && MOCKUP.test(big) && !big.endsWith(".svg") ? (
          <div className="grid place-items-center p-4">
            <div className="h-[844px] max-h-[80vh] w-[390px] overflow-auto rounded-[var(--radius-card)] border border-line">
              <MockupFrame path={big} width={390} live />
            </div>
          </div>
        ) : big ? (
          <img src={fileUrl(project, big)} alt="" className="max-h-[80vh] w-full object-contain" />
        ) : null}
      </Dialog>
    </div>
  );
}

/** The video taken apart: scene cuts timed by tools, feel moments the study named. */
function Timeline({ detail }: { detail: GameDetail }) {
  const m = detail.media;
  const total = m.seconds ?? 1;
  const at = (t: number) => `${Math.min(100, (t / total) * 100)}%`;
  const wide = (ms: number) => `${Math.max(0.6, (ms / 1000 / total) * 100)}%`;
  const ticks = Array.from({ length: 6 }, (_, i) => (total * i) / 5);
  const lane = (label: string, items: GameDetail["media"]["cuts"], tone: string) => (
    <>
      <span className="text-2xs text-faint">{label}</span>
      <div className="relative h-6 rounded-[4px] bg-bg-2">
        {items.length === 0 ? (
          <span className="absolute inset-0 flex items-center px-2 text-2xs">
            <NotMeasured />
          </span>
        ) : null}
        {items.map((c) => (
          <span
            key={`${c.start}`}
            title={`${clock(c.start)} · ${secs(c.ms)}`}
            className={cn(
              "absolute top-1 bottom-1 overflow-hidden rounded-[3px] px-1 text-[9.5px] leading-4 whitespace-nowrap",
              tone,
            )}
            style={{ left: at(c.start), width: wide(c.ms) }}
          >
            {c.name ?? secs(c.ms)}
          </span>
        ))}
      </div>
    </>
  );
  return (
    <section className="grid gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <SectionTitle
        title="The video, taken apart"
        note={`${clock(total)} long · every scene change caught by a tool`}
      />
      <div className="grid grid-cols-[100px_1fr] items-center gap-x-3 gap-y-2">
        {lane("Scene cuts", m.cuts, "bg-surface-3 text-muted")}
        {lane("Feel moments", m.moments, "bg-iris/25 text-fg")}
        <span />
        <div className="flex justify-between text-2xs text-faint tabular-nums">
          {ticks.map((t) => (
            <span key={t}>{clock(t)}</span>
          ))}
        </div>
      </div>
    </section>
  );
}

/** `.mosim/reference/x/mockups/hat-shop.html` → `hat shop`. */
function title(path: string): string {
  return (path.split("/").pop() ?? path).replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
}

/** A mockup at the phone size, scaled to `width`, in a closed frame (the mockup guide). */
function MockupFrame({ path, width, live }: { path: string; width: number; live?: boolean }) {
  const project = useProjectId();
  const svg = path.endsWith(".svg");
  const file = useRpc("file.read", project && !svg ? { project, path } : null);
  if (!project) return null;
  if (svg) return <img src={fileUrl(project, path)} alt="" className="size-full object-contain" />;
  if (!file.data) return <Skeleton lines={4} className="p-3" />;
  const k = width / 390;
  return (
    <iframe
      title={title(path)}
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      srcDoc={mockupDoc(file.data.text)}
      className={cn("origin-top-left border-0", !live && "pointer-events-none")}
      style={{ width: 390, height: 844, transform: `scale(${k})` }}
    />
  );
}
