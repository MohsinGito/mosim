import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import type { GameXray } from "@/generated/GameXray";
import type { Source } from "@/generated/Source";
import type { XrayArea } from "@/generated/XrayArea";
import { Button, Chip, Skeleton } from "@/kit";
import { Sparkles } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { AREAS, areaName, lightWord } from "./model";
import { Cite, Cover, NotMeasured } from "./parts";
import { gameRef, tellStudy } from "./StudyArea";

/** Ready-made asks, each about this game. */
const ASKS = [
  { label: "Study everything", ask: (g: string) => `Study everything about ${g}.` },
  {
    label: "What happens in the first minute?",
    ask: (g: string) => `What happens in the first minute of ${g}? Put it in its X-ray.`,
  },
  {
    label: "Why do players come back?",
    ask: (g: string) => `Why do players come back to ${g}? Put it in its X-ray.`,
  },
  {
    label: "Read the reviews",
    ask: (g: string) => `Read the store reviews of ${g}: what players love and hate, with sources.`,
  },
  {
    label: "Find games like this",
    ask: (g: string) =>
      `Find 3 games like ${g}, each with why and a store link, and ask me which to study.`,
  },
];

const RING = {
  learned: "border-accent text-accent",
  reading: "border-iris text-iris animate-breathe",
  found: "border-line-2 text-muted",
  none: "border-line text-faint",
} as const;

/** A spot on the ellipse around the game for area `i` of `n` (percent of the map). */
function spot(i: number, n: number): { left: number; top: number } {
  const a = -Math.PI / 2 + (i / n) * Math.PI * 2;
  return { left: 50 + Math.cos(a) * 40, top: 50 + Math.sin(a) * 38 };
}

/**
 * The X-ray: the game in the middle, its nine areas around it, each lighting up as the study
 * learns it. Clicking one shows what is known, each fact with its source.
 */
export function Xray({
  game,
  xray,
  area,
  onArea,
}: {
  game: Source;
  xray: GameXray | undefined;
  area: string | undefined;
  onArea: (id: string) => void;
}) {
  const project = useProjectId();
  if (!xray) return <Skeleton lines={8} className="mx-auto max-w-[1120px] p-7" />;
  const picked =
    xray.areas.find((a) => a.id === area) ??
    xray.areas.find((a) => a.light === "learned") ??
    xray.areas[0];
  const ref = gameRef(game);
  return (
    <div className="mx-auto grid w-full max-w-[1120px] gap-5 px-7 py-6">
      <div className="flex flex-wrap gap-1.5">
        {ASKS.map((a) => (
          <Chip key={a.label} onClick={() => void tellStudy(project, a.ask(ref))}>
            <Sparkles className="size-3 text-iris" />
            {a.label}
          </Chip>
        ))}
      </div>
      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_340px]">
        <div className="relative aspect-[16/11] min-h-[380px] rounded-[var(--radius-card)] border border-line bg-bg-2">
          <svg className="absolute inset-0 size-full" aria-hidden>
            {AREAS.map((a, i) => {
              const s = spot(i, AREAS.length);
              const light = xray.areas.find((x) => x.id === a.id)?.light ?? "none";
              return (
                <line
                  key={a.id}
                  x1="50%"
                  y1="50%"
                  x2={`${s.left}%`}
                  y2={`${s.top}%`}
                  className={cn(
                    "stroke-1",
                    light === "learned"
                      ? "stroke-accent/50"
                      : light === "reading"
                        ? "stroke-iris/60"
                        : "stroke-line",
                  )}
                  strokeDasharray={light === "none" || light === "found" ? "3 4" : undefined}
                />
              );
            })}
          </svg>
          <span className="absolute top-1/2 left-1/2 size-28 -translate-x-1/2 -translate-y-1/2 overflow-hidden rounded-[22px] border border-line-2 shadow-raised">
            <Cover path={xray.cover} className="size-full" />
          </span>
          {AREAS.map((a, i) => {
            const s = spot(i, AREAS.length);
            const x = xray.areas.find((y) => y.id === a.id);
            const light = x?.light ?? "none";
            const on = picked?.id === a.id;
            return (
              <button
                key={a.id}
                type="button"
                {...dragRef(`study:${game.id}/${a.id}`, `${game.name} ${a.name}`)}
                onClick={() => onArea(a.id)}
                style={{ left: `${s.left}%`, top: `${s.top}%` }}
                className={cn(
                  "absolute grid -translate-x-1/2 -translate-y-1/2 justify-items-center gap-0.5 rounded-[var(--radius-control)] px-2 py-1 text-center transition-colors",
                  on ? "bg-selected" : "hover:bg-surface-2",
                )}
              >
                <span
                  className={cn(
                    "grid size-9 place-items-center rounded-full border-2 bg-surface text-2xs font-bold",
                    RING[light],
                  )}
                >
                  {x?.facts.length || (light === "learned" ? "✓" : "")}
                </span>
                <span className="text-xs font-medium whitespace-nowrap text-fg">{a.name}</span>
                <span className="text-2xs whitespace-nowrap text-faint">
                  {x ? lightWord(x) : ""}
                </span>
              </button>
            );
          })}
          <div className="absolute bottom-2.5 left-3 flex gap-3 text-2xs text-faint">
            <span className="flex items-center gap-1">
              <i className="size-2 rounded-full bg-accent" />
              Learned
            </span>
            <span className="flex items-center gap-1">
              <i className="size-2 rounded-full bg-iris" />
              Reading now
            </span>
            <span className="flex items-center gap-1">
              <i className="size-2 rounded-full bg-line-2" />
              Found by tools
            </span>
            <span className="flex items-center gap-1">
              <i className="size-2 rounded-full bg-surface-3" />
              Not yet
            </span>
          </div>
        </div>
        {picked ? <AreaDetail game={game} area={picked} /> : null}
      </div>
    </div>
  );
}

/** What is known about one area, each fact with its source; what wasn't found says so. */
function AreaDetail({ game, area }: { game: Source; area: XrayArea }) {
  const project = useProjectId();
  const name = areaName(area.id);
  return (
    <section className="grid content-start gap-3 rounded-[var(--radius-card)] border border-line bg-surface p-4">
      <header className="grid gap-0.5">
        <h2 className="text-md font-semibold">{name}</h2>
        <span className={cn("text-xs", area.light === "reading" ? "text-iris" : "text-faint")}>
          {lightWord(area)}
        </span>
      </header>
      {area.summary ? <p className="text-sm leading-relaxed text-fg">{area.summary}</p> : null}
      {area.facts.length > 0 ? (
        <ul className="grid gap-1.5 text-sm text-muted">
          {area.facts.map((f) => (
            <li key={f.text} className="leading-relaxed">
              {f.text}
              <Cite>{f.cite}</Cite>
            </li>
          ))}
        </ul>
      ) : null}
      {area.missing.map((m) => (
        <p key={m} className="text-sm text-muted">
          {m}: <NotMeasured />
        </p>
      ))}
      {area.light === "reading" ? (
        <div className="grid gap-1.5">
          <Skeleton lines={2} />
        </div>
      ) : null}
      {area.light === "none" || area.light === "found" ? (
        <p className="text-sm text-muted">
          <NotMeasured>
            {area.light === "found"
              ? "Tools found material for it; not read yet."
              : "Not measured yet."}
          </NotMeasured>
        </p>
      ) : null}
      {area.light !== "reading" ? (
        <Button
          size="sm"
          variant="outline"
          icon={Sparkles}
          className="justify-self-start"
          onClick={() =>
            void tellStudy(
              project,
              `Study the ${name.toLowerCase()} of ${gameRef(game)} and put it in its X-ray, with sources.`,
            )
          }
        >
          {area.light === "learned" ? "Dig deeper" : "Study this"}
        </Button>
      ) : null}
    </section>
  );
}
