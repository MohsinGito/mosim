import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { GameXray } from "@/generated/GameXray";
import type { IntakeState } from "@/generated/IntakeState";
import type { Source } from "@/generated/Source";
import { ContextMenu, confirmDelete, EmptyState, IconButton, Spinner } from "@/kit";
import { Trash2 } from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { isWorking } from "../game/start/model";
import { AREAS, gamesOf, kindTag, shelfLine } from "./model";
import { Cover } from "./parts";

const DOT = {
  learned: "bg-accent",
  reading: "bg-iris animate-breathe",
  found: "bg-line-2",
  none: "bg-surface-3",
} as const;

/** The nine dots: one per area of a game (learned, reading now, found, not yet). */
export function NineDots({ xray }: { xray: GameXray | undefined }) {
  return (
    <span className="grid grid-cols-9 gap-[3px]" aria-hidden>
      {AREAS.map((a) => {
        const light = xray?.areas.find((x) => x.id === a.id)?.light ?? "none";
        return <i key={a.id} className={cn("size-[7px] rounded-full", DOT[light])} />;
      })}
    </span>
  );
}

/** Your games (`#/study`): one card per studied game. */
export function Shelf({ intake }: { intake: IntakeState }) {
  const navigate = useApp((s) => s.navigate);
  const project = useProjectId();
  const remove = async (g: Source) => {
    if (!project) return;
    const yes = await confirmDelete({
      title: `Delete ${g.name}?`,
      description: "Everything learned about this game goes away. This can't be undone.",
    });
    if (!yes) return;
    try {
      await rpc("intake.forget", { project, source: g.id });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const games = gamesOf(intake.sources);
  const studying = intake.study ? isWorking(intake.study) : false;
  if (games.length === 0) {
    return (
      <EmptyState art="compass" title={studying ? "Looking for games" : "No games yet"}>
        {studying
          ? "The agent is finding games to study. Each one shows here as it comes in."
          : "Paste a store link, a web game, a video or the app below, or just say what to look for."}
      </EmptyState>
    );
  }
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      <div className="mx-auto grid w-full max-w-[1120px] grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-4 px-7 py-6">
        {games.map((g) => {
          const xray = intake.xrays.find((x) => x.source === g.id);
          const line = shelfLine(g, xray, studying);
          return (
            <ContextMenu
              key={g.id}
              items={[
                { label: "Delete", icon: Trash2, danger: true, onSelect: () => void remove(g) },
              ]}
            >
              <div className="group relative grid">
                <button
                  type="button"
                  {...dragRef(`study:${g.id}`, g.name)}
                  onClick={() => navigate("study", ["game", g.id, "xray"])}
                  className="group grid overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left transition-colors hover:border-line-2"
                >
                  <span className="relative block aspect-[16/10] overflow-hidden">
                    <Cover path={xray?.cover} className="size-full" />
                    <span className="absolute top-2 left-2 rounded-full bg-bg/80 px-2 py-0.5 text-2xs font-medium text-muted">
                      {kindTag(g)}
                    </span>
                  </span>
                  <span className="grid gap-1.5 px-3 py-2.5">
                    <span className="truncate text-sm font-semibold text-fg">{g.name}</span>
                    <NineDots xray={xray} />
                    <span
                      className={cn(
                        "flex items-center gap-1.5 truncate text-2xs",
                        line.tone === "warn"
                          ? "text-warn"
                          : line.tone === "ok"
                            ? "text-ok"
                            : "text-faint",
                      )}
                    >
                      {line.live ? <Spinner /> : null}
                      <span className="truncate">{line.text}</span>
                    </span>
                  </span>
                </button>
                <span className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                  <IconButton
                    size="sm"
                    icon={Trash2}
                    label={`Delete ${g.name}`}
                    onClick={() => void remove(g)}
                  />
                </span>
              </div>
            </ContextMenu>
          );
        })}
      </div>
    </div>
  );
}
