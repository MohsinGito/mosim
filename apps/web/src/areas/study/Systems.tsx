import { dragRef } from "@/data/attach";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { GameDetail } from "@/generated/GameDetail";
import type { Source } from "@/generated/Source";
import { Badge, Button, Markdown, Skeleton, stripFrontmatter } from "@/kit";
import { Sparkles } from "@/kit/icons";
import { cn, plural } from "@/lib/utils";
import { areaName } from "./model";
import { NotMeasured, SectionTitle } from "./parts";
import { gameRef, tellStudy } from "./StudyArea";

/**
 * Systems: the game's tables grouped into the systems you'd recognise (by tools, from its own
 * table names, then the study), each with a short "how it works" and the study's page on it.
 */
export function Systems({
  game,
  detail,
  picked: asked,
  onPick,
  onTable,
}: {
  game: Source;
  detail: GameDetail;
  picked: string | undefined;
  onPick: (id: string) => void;
  onTable: (table: string) => void;
}) {
  const project = useProjectId();
  const systems = detail.systems;
  const picked = systems.find((s) => s.id === asked) ?? systems[0];
  const page = useRpc("file.read", project && picked?.page ? { project, path: picked.page } : null);
  const ask = () =>
    void tellStudy(
      project,
      `Break ${gameRef(game)} down system by system in \`.mosim/reference/${game.id}/systems/\`, with its numbers and where each comes from, and say in a few words how each works (\`routes.json\`).`,
    );

  if (systems.length === 0) {
    return (
      <div className="mx-auto grid w-full max-w-[1120px] gap-3 px-7 py-6">
        <SectionTitle title="Systems" />
        <p className="text-sm text-muted">
          No systems yet: <NotMeasured />. They come from the game's own tables once its data is
          decoded.
        </p>
        <Button
          size="sm"
          variant="outline"
          icon={Sparkles}
          className="justify-self-start"
          onClick={ask}
        >
          Break it down
        </Button>
      </div>
    );
  }

  return (
    <div className="mx-auto grid w-full max-w-[1120px] gap-4 px-7 py-6 lg:grid-cols-[260px_minmax(0,1fr)]">
      <nav aria-label="Systems" className="grid content-start gap-1">
        {systems.map((s) => (
          <button
            key={s.id}
            type="button"
            {...dragRef(`study:${game.id}/system/${s.id}`, s.name)}
            onClick={() => onPick(s.id)}
            className={cn(
              "grid gap-0.5 rounded-[var(--radius-control)] px-3 py-2 text-left transition-colors",
              s.id === picked?.id ? "bg-selected" : "hover:bg-surface-2",
            )}
          >
            <span className="truncate text-sm font-medium text-fg">{s.name}</span>
            <span className="truncate text-2xs text-faint">
              {[s.areas.map(areaName).join(", "), plural(s.tables.length, "table")]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </button>
        ))}
        <p className="px-3 py-2 text-2xs text-faint">
          Grouped by tools from the game's own table names.
        </p>
      </nav>
      {picked ? (
        <section className="grid content-start gap-4 rounded-[var(--radius-card)] border border-line bg-surface p-5">
          <header className="flex flex-wrap items-center gap-2">
            <h2 className="text-lg font-semibold">{picked.name}</h2>
            {picked.areas.map((a) => (
              <Badge key={a}>{areaName(a)}</Badge>
            ))}
          </header>
          {picked.how ? (
            <p className="text-sm leading-relaxed text-fg">{picked.how}</p>
          ) : (
            <p className="text-sm text-muted">
              How it works: <NotMeasured>not written yet</NotMeasured>
            </p>
          )}
          <div className="grid gap-1.5">
            <span className="text-2xs font-semibold tracking-wide text-faint uppercase">
              Tables in this system
            </span>
            <div className="flex flex-wrap gap-1.5">
              {picked.tables.map((t) => (
                <button
                  key={t.name}
                  type="button"
                  onClick={() => onTable(t.name)}
                  className="rounded-full border border-line-2 px-2.5 py-0.5 text-2xs text-muted hover:text-fg"
                >
                  {t.name} · {plural(t.rows, "row")}
                </button>
              ))}
            </div>
          </div>
          {picked.page ? (
            page.data ? (
              <div className="border-t border-line pt-4">
                <Markdown>{stripFrontmatter(page.data.text)}</Markdown>
              </div>
            ) : (
              <Skeleton lines={5} />
            )
          ) : (
            <Button
              size="sm"
              variant="outline"
              icon={Sparkles}
              className="justify-self-start"
              onClick={ask}
            >
              Explain how it works
            </Button>
          )}
        </section>
      ) : null}
    </div>
  );
}
