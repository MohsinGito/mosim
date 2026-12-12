import { type ReactNode, useMemo, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import type { Scenario } from "@/generated/Scenario";
import {
  Badge,
  EmptyState,
  IconButton,
  Menu,
  PanelHead,
  SearchInput,
  Segmented,
  Spinner,
} from "@/kit";
import {
  Check,
  ChevronDown,
  ChevronRight,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Wand2,
} from "@/kit/icons";
import type { Tone } from "@/kit/Status";
import { cn } from "@/lib/utils";
import { NewDot, useNewIds } from "@/news";
import { fixPrompt, scenarioPicture, useScenariosState } from "../ScenarioTiles";
import { chaptersOf, groupScenarios, type ScenarioFilter, scenarioName } from "./model";
import { askAgent } from "./store";

/** A Scenario's health as a dot: broken by reading or playing, looks different, or fine. */
export function scenarioTone(s: Scenario): Tone {
  if (s.link === "broken" || s.play === "broken") return "bad";
  if (s.play === "looks-different") return "warn";
  if (s.play === "works") return "ok";
  return "neutral";
}

const STATUS: Record<Scenario["play"], string> = {
  works: "Works",
  broken: "Broken",
  "looks-different": "Looks different",
  "not-checked": "Not checked",
};

const DOT: Record<Tone, string> = {
  ok: "bg-ok",
  bad: "bg-bad",
  warn: "bg-warn",
  neutral: "bg-faint",
  accent: "bg-accent",
  iris: "bg-iris",
  info: "bg-info",
};

/**
 * Play's Game view, left side, Scenarios tab (doc 29): every Scenario as a row with its picture and health, grouped by folder. Picking one plays the game
 * from there.
 */
export function ScenarioList({
  tabs,
  selected,
  playing,
  onSelect,
  onEdit,
}: {
  /** Play's left side tabs, in this panel's head. */
  tabs: ReactNode;
  /** The Scenario the game starts from (Play's `scenario` param). */
  selected: string | undefined;
  /** The Scenario the running game is on, if any. */
  playing: string | null;
  onSelect: (id: string) => void;
  /** Opens a Scenario in Scene view to edit it. */
  onEdit: (id: string) => void;
}) {
  const projectId = useProjectId();
  const state = useScenariosState();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ScenarioFilter>("all");
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const list = state?.scenarios ?? [];
  const running = state?.running ?? [];
  const newIds = useNewIds("scenario");
  // What's new this visit sits in its own group on top.
  const groups = useMemo(() => {
    const all = groupScenarios(list, filter, query);
    // A Scenario is new when it or one of its chapters is.
    const isNew = (s: Scenario) =>
      newIds.has(s.id) || chaptersOf(list, s.id).some((c) => newIds.has(c.id));
    const fresh = all.flatMap((g) => g.items.filter(isNew));
    if (fresh.length === 0) return all;
    const rest = all
      .map((g) => ({ ...g, items: g.items.filter((s) => !isNew(s)) }))
      .filter((g) => g.items.length > 0);
    return [{ name: "New and updated", items: fresh }, ...rest];
  }, [list, filter, query, newIds]);
  // A chapter picked in the inspector keeps its Scenario's card picked.
  const chosenChapter = list.find((s) => s.id === selected && s.chapterOf);
  const chosenFile = chosenChapter?.chapterOf;
  const playingFile = list.find((s) => s.id === playing)?.chapterOf;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <PanelHead className="pl-1.5">{tabs}</PanelHead>
      <div className="min-h-0 flex-1 overflow-auto">
        <div className="grid gap-2 p-2">
          <SearchInput value={query} onChange={setQuery} placeholder="Find a scenario" />
          <Segmented
            size="sm"
            label="Show"
            value={filter}
            onChange={setFilter}
            className="w-full"
            options={[
              { value: "all", label: "All" },
              { value: "gameplay", label: "Gameplay" },
              { value: "screens", label: "Screens" },
              { value: "feel", label: "Feel" },
            ]}
          />
        </div>
        <div className="px-1.5 pb-2">
          {list.length === 0 ? (
            <EmptyState compact title="No scenarios yet">
              A scenario starts the game in one situation, like “boss fight, full health”.
            </EmptyState>
          ) : groups.length === 0 ? (
            <p className="px-2 py-2 text-sm text-faint">Nothing matches.</p>
          ) : (
            groups.map((g) => {
              const open = !closed.has(g.name);
              const Chevron = open ? ChevronDown : ChevronRight;
              return (
                <section key={g.name}>
                  <button
                    type="button"
                    aria-expanded={open}
                    onClick={() => {
                      const next = new Set(closed);
                      if (open) next.add(g.name);
                      else next.delete(g.name);
                      setClosed(next);
                    }}
                    className="flex h-7 w-full items-center gap-1.5 px-1.5 text-[10.5px] font-semibold tracking-wider text-faint uppercase hover:text-muted"
                  >
                    <Chevron aria-hidden className="size-3" />
                    <span className="truncate">{g.name}</span>
                    <span className="ml-auto font-medium tracking-normal normal-case">
                      {g.items.length}
                    </span>
                  </button>
                  {open
                    ? g.items.map((s) => (
                        <ScenarioRow
                          key={`${s.path}#${s.id}`}
                          s={s}
                          chapters={chaptersOf(list, s.id)}
                          projectId={projectId}
                          chosen={s.id === selected || s.id === chosenFile}
                          playing={s.id === playing || s.id === playingFile}
                          running={running.includes(s.id)}
                          onPick={() => onSelect(s.id)}
                          onEdit={() => onEdit(s.id)}
                        />
                      ))
                    : null}
                </section>
              );
            })
          )}
          <button
            type="button"
            onClick={() => askAgent("Make a new Scenario: ")}
            className="mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-[var(--radius-card)] border border-dashed border-line-2 text-sm text-muted hover:border-faint hover:text-fg"
          >
            <Plus aria-hidden className="size-3.5" />
            New scenario
          </button>
        </div>
      </div>
    </div>
  );
}

function ScenarioRow({
  s,
  chapters,
  projectId,
  chosen,
  playing,
  running,
  onPick,
  onEdit,
}: {
  s: Scenario;
  chapters: readonly Scenario[];
  projectId: string | null;
  chosen: boolean;
  playing: boolean;
  running: boolean;
  onPick: () => void;
  onEdit: () => void;
}) {
  const tone = scenarioTone(s);
  const broken = s.link === "broken" || s.play === "broken";
  const picture = projectId ? scenarioPicture(projectId, s) : undefined;
  const problems = [...s.problems.map((p) => p.message), ...s.playProblems];
  const check = () => {
    if (!projectId) return;
    void rpc("scenario.check", { project: projectId, ids: [s.id] }).catch((e: Error) =>
      toast.error(e.message),
    );
  };
  const approve = () => {
    if (!projectId) return;
    void rpc("scenario.approve", { project: projectId, id: s.id })
      .then(() => toast.success("This is how it should look now"))
      .catch((e: Error) => toast.error(e.message));
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: holds a menu button, so it can't be a <button>
    <div
      role="button"
      tabIndex={0}
      {...dragRef(`scenario:${s.id}`, scenarioName(s))}
      onClick={onPick}
      onKeyDown={(e) => {
        if (e.key === "Enter") onPick();
      }}
      title={[s.path, ...problems.slice(0, 4)].join(" · ")}
      aria-pressed={chosen}
      className={cn(
        "group flex w-full cursor-default items-center gap-2.5 rounded-[var(--radius-control)] px-1.5 py-1.5 text-left hover:bg-surface focus-visible:outline-1 focus-visible:outline-accent",
        chosen && "bg-selected hover:bg-selected-2",
      )}
    >
      <span className="dot-grid relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-[var(--radius-control)] border border-line bg-bg">
        {picture ? (
          <img
            src={picture}
            alt=""
            className="absolute inset-0 size-full object-cover"
            draggable={false}
          />
        ) : running ? null : (
          <Play aria-hidden className="size-3.5 text-faint" />
        )}
        {running ? (
          <span className="absolute inset-0 grid place-items-center bg-bg/40">
            <Spinner className="size-3.5 text-accent" />
          </span>
        ) : null}
      </span>
      <span className="grid min-w-0 flex-1">
        <span
          className={cn("truncate text-sm text-muted group-hover:text-fg", chosen && "text-fg")}
        >
          {scenarioName(s)}
        </span>
        <span className="flex items-center gap-1.5 text-xs text-faint">
          <span className={cn("size-1.5 shrink-0 rounded-full", DOT[tone])} />
          {s.link === "broken" ? "Broken" : STATUS[s.play]}
        </span>
      </span>
      {chosen ? null : <NewDot kind="scenario" id={[s.id, ...chapters.map((c) => c.id)]} />}
      {playing ? <Badge tone="accent">Playing</Badge> : null}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: keeps menu clicks off the row */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: only stops clicks bubbling */}
      <span
        className="opacity-0 group-hover:opacity-100 has-[[data-state=open]]:opacity-100"
        onClick={(e) => e.stopPropagation()}
      >
        <Menu
          align="end"
          trigger={<IconButton size="sm" icon={MoreHorizontal} label="More" />}
          items={[
            { label: "Play from here", icon: Play, onSelect: onPick },
            { label: "Edit it in Scene", icon: Pencil, onSelect: onEdit },
            { label: "Check it", icon: RotateCcw, onSelect: check },
            ...(s.shot ? [{ label: "Approve this look", icon: Check, onSelect: approve }] : []),
            ...(broken
              ? [
                  {
                    label: "Ask the agent to fix it",
                    icon: Wand2,
                    onSelect: () => askAgent(fixPrompt(s)),
                  },
                ]
              : []),
          ]}
        />
      </span>
    </div>
  );
}
