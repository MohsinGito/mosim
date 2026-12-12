import { type Ref, useEffect, useMemo, useRef, useState } from "react";
import { fullPath, isCell } from "@/areas/play/configs/model";
import { openKnob } from "@/areas/play/configs/store";
import { scenarioPicture, useScenariosState } from "@/areas/play/ScenarioTiles";
import {
  topics,
  useCharacters,
  useConfigs,
  useDocs,
  usePlayables,
  useProject,
  useProjectId,
  useSessions,
  useSkins,
  useStudioEdits,
} from "@/data/project";
import { useTopic } from "@/data/topics";
import type { ActionsState } from "@/generated/ActionsState";
import { Badge, Button, PopoverClose } from "@/kit";
import {
  CharactersIcon,
  Clapperboard,
  FileCog,
  FileText,
  Film,
  Hand,
  type IconType,
  Palette,
  Zap,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { type AreaId, useApp } from "@/stores/app";
import { type PlaySide, usePlay } from "@/stores/play";
import { madeIn } from "./made";
import { type Change, type Stamped, useNewsStore } from "./store";

export { useNewsStore };

/**
 * What's new: things that showed up or changed since the user last looked (an agent made a
 * character, added an action, rewrote a scenario…). The dot leads all the way to the thing: the
 * rail's tab, the tab inside it, then the thing itself, which keeps its dot until it has been on
 * screen. The header's What's new list names each one and opens where it is. Nothing is new the
 * first time a game is opened.
 */
export type NewsKind =
  | "scenario"
  | "action"
  | "knob"
  | "character"
  | "edit"
  | "playable"
  | "skin"
  | "doc";

interface Thing extends Stamped {
  name: string;
  /** The thing it is part of (a chapter's Scenario): the list names the whole once. */
  under?: string | undefined;
  /** Where it is on disk, project-relative: its file, or its folder (ending in `/`). */
  at?: string | undefined;
  /** Its picture's URL, when it has one (a Scenario's shot, an action's drawing). */
  picture?: string | undefined;
}

/** The folder a file is in, with its `/`. */
const folderOf = (file: string) => file.slice(0, file.lastIndexOf("/") + 1);

interface Source {
  kind: NewsKind;
  area: AreaId;
  /** Where its things are, as the list heads them. */
  place: string;
  /** On a card of a thing with no picture. */
  icon: IconType;
  /** Its things now. One with a `stamp` is news again when the stamp changes. */
  useThings: () => Thing[] | undefined;
  /** Goes to where the thing shows with its dot. */
  open: (id: string) => void;
}

/** A picture's URL with when it last changed, so a redrawn one shows. */
const stamped = (url: string, at: number | null) =>
  `${url}${url.includes("?") ? "&" : "?"}t=${at ?? 0}`;

/** A short stamp of any value. */
function stampOf(value: unknown): string {
  const text = JSON.stringify(value) ?? "";
  let hash = 0;
  for (let i = 0; i < text.length; i++) hash = (Math.imul(hash, 31) + text.charCodeAt(i)) | 0;
  return `${text.length}.${hash}`;
}

/** Opens one of the Game view's left side tabs, its panel shown. */
function openPlaySide(side: PlaySide) {
  const play = usePlay.getState();
  play.setSide(side);
  if (!play.panels.hierarchy) play.togglePanel("hierarchy");
  const { route, lastPaths, navigate } = useApp.getState();
  const params = route.area === "play" ? route.params : lastPaths.play?.params;
  navigate("play", ["game"], params ?? {});
}

const openArea = (area: AreaId) => () => useApp.getState().navigate(area, []);

/** Everything that can be new, and where it lives. Add a line to watch something more. */
const SOURCES: Source[] = [
  {
    kind: "scenario",
    area: "play",
    place: "Play › Scenarios",
    icon: Clapperboard,
    useThings: () => {
      const project = useProjectId();
      return useScenariosState()?.scenarios.map((s) => ({
        id: s.id,
        name: s.name ?? s.id,
        stamp: String(s.modified ?? ""),
        under: s.chapterOf,
        at: s.path,
        picture: project ? scenarioPicture(project, s) : undefined,
      }));
    },
    open: () => openPlaySide("scenarios"),
  },
  {
    kind: "action",
    area: "play",
    place: "Play › Actions",
    icon: Zap,
    useThings: () => {
      const project = useProjectId();
      const state = useTopic<ActionsState>(project ? topics.part(project, "actions") : null);
      return state?.actions.map((a) => ({
        id: a.id,
        name: a.name,
        stamp: String(a.modified ?? ""),
        at: a.path,
        picture: project && a.icon ? stamped(fileUrl(project, a.icon), a.iconAt) : undefined,
      }));
    },
    open: () => openPlaySide("actions"),
  },
  {
    kind: "knob",
    area: "play",
    place: "Play › Configs",
    icon: FileCog,
    useThings: () => {
      const files = useConfigs()?.files;
      const content = useProject()?.config.content;
      return useMemo(
        () =>
          files?.flatMap((f) =>
            f.knobs
              .filter((k) => !isCell(k))
              .map((k) => ({
                id: fullPath(k),
                name: k.name,
                stamp: stampOf([k.name, k.says, k.min, k.max, k.step, k.unit, k.options, k.value]),
                at: content ? `${content}/${f.file}` : undefined,
              })),
          ),
        [files, content],
      );
    },
    open: (id) => openKnob(id),
  },
  {
    kind: "character",
    area: "characters",
    place: "Animation",
    icon: CharactersIcon,
    useThings: () =>
      useCharacters()?.map((c) => ({
        id: c.id,
        name: String((c.data as { name?: unknown } | null)?.name ?? c.id),
        at: folderOf(c.path),
      })),
    open: openArea("characters"),
  },
  {
    kind: "edit",
    area: "studio",
    place: "Studio › Videos",
    icon: Film,
    useThings: () =>
      useStudioEdits()?.map((e) => ({
        id: e.id,
        name: e.name || "Untitled edit",
        at: `.mosim/studio/edits/${e.id}/`,
      })),
    open: openArea("studio"),
  },
  {
    kind: "playable",
    area: "studio",
    place: "Studio › Playables",
    icon: Hand,
    useThings: () =>
      usePlayables()?.map((p) => ({
        id: p.id,
        name: p.doc.name || p.id,
        at: `.mosim/studio/${p.id}/`,
      })),
    open: openArea("studio"),
  },
  {
    kind: "skin",
    area: "reskin",
    place: "Reskin",
    icon: Palette,
    useThings: () => useSkins()?.map((s) => ({ id: s.id, name: s.title, at: folderOf(s.path) })),
    open: openArea("reskin"),
  },
  {
    kind: "doc",
    area: "design",
    place: "Design",
    icon: FileText,
    useThings: () =>
      useDocs()?.map((d) => ({
        id: d.id,
        name: d.title,
        stamp: `${d.title}\n${d.status}\n${d.words}`,
        at: d.path,
      })),
    // Its folder, where its tile is (a loose doc is on the first page).
    open: (id) => useApp.getState().navigate("design", [id.split("/").slice(0, -1)[0] ?? "game"]),
  },
];

/** When an agent last worked on the game (never ends while one does). */
let agentAt = 0;
/** How long after an agent stops a change still counts as its work (the list comes a beat late). */
const AGENT_GRACE_MS = 10_000;

function Watch({ source }: { source: Source }) {
  const things = source.useThings();
  const first = useRef(true);
  const key = things?.map((t) => `${t.id}\t${t.stamp ?? ""}`).join("\n");
  // biome-ignore lint/correctness/useExhaustiveDependencies: the joined ids and stamps are the trigger
  useEffect(() => {
    if (!things) return;
    // A change the user made is no news: they are on its tab, in this window, and no agent is at
    // work. The first list after opening always counts: it holds what happened while away.
    const mine =
      !first.current &&
      useApp.getState().route.area === source.area &&
      document.hasFocus() &&
      Date.now() - agentAt > AGENT_GRACE_MS;
    first.current = false;
    useNewsStore.getState().sync(source.kind, things, !mine);
  }, [key, source]);
  return null;
}

/** Follows every source for the open game. Mounted once in the shell. */
export function NewsWatch() {
  const projectId = useProjectId();
  const opened = useNewsStore((s) => s.project);
  const working =
    useSessions()?.some((r) => r.status === "running" || r.status === "checking") ?? false;
  useEffect(() => {
    if (projectId) useNewsStore.getState().open(projectId);
  }, [projectId]);
  useEffect(() => {
    if (!working) return;
    agentAt = Number.POSITIVE_INFINITY;
    return () => {
      agentAt = Date.now();
    };
  }, [working]);
  if (!projectId || opened !== projectId) return null;
  return SOURCES.map((s) => <Watch key={`${projectId}:${s.kind}`} source={s} />);
}

const count = (fresh: Record<string, Change> | undefined) => Object.keys(fresh ?? {}).length;

/** Tabs holding something new, for the rail's dots. */
export function useNewAreas(): Partial<Record<AreaId, boolean>> {
  const fresh = useNewsStore((s) => s.fresh);
  const out: Partial<Record<AreaId, boolean>> = {};
  for (const s of SOURCES) if (count(fresh[s.kind])) out[s.area] = true;
  return out;
}

/** Whether any of these kinds (every kind, when none is given) has something new. */
export function useHasNew(...kinds: NewsKind[]): boolean {
  return useNewsStore((s) =>
    (kinds.length ? kinds : Object.keys(s.fresh)).some((k) => count(s.fresh[k]) > 0),
  );
}

/** Whether one of these things is new (a folder's tab, by its docs). */
export function useAnyNew(kind: NewsKind, ids: readonly string[]): boolean {
  return useNewsStore((s) => ids.some((id) => s.fresh[kind]?.[id]));
}

/** A thing open in full counts as seen (a doc on its own page). */
export function useSeen(kind: NewsKind, id: string) {
  const fresh = useNewsStore((s) => Boolean(s.fresh[kind]?.[id]));
  useEffect(() => {
    if (fresh) useNewsStore.getState().seen(kind, id);
  }, [fresh, kind, id]);
}

/**
 * The ids of a kind that are new for this visit: once new, an id stays in the set while the
 * component is up, so a list doesn't reshuffle the moment the user looks at it.
 */
export function useNewIds(kind: NewsKind): ReadonlySet<string> {
  const fresh = useNewsStore((s) => s.fresh[kind]);
  const now = Object.keys(fresh ?? {});
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(now));
  if (now.some((id) => !ids.has(id))) setIds(new Set([...ids, ...now]));
  return ids;
}

/**
 * The small dot on something new or updated. Once it has been on screen for a moment it counts as
 * seen: the rail's dot goes, and this one stays until the user leaves, so they can still spot it.
 */
export function NewDot({
  kind,
  id,
  className,
}: {
  kind: NewsKind;
  /** The thing, or several that share one spot on screen (a Scenario and its chapters). */
  id: string | readonly string[];
  className?: string;
}) {
  const ids = typeof id === "string" ? [id] : id;
  const key = ids.join("\n");
  const fresh = useNewsStore((s) => {
    const changes = ids.map((i) => s.fresh[kind]?.[i]);
    return changes.includes("new") ? "new" : changes.find(Boolean);
  });
  const was = useRef<Change | undefined>(undefined);
  if (fresh) was.current = fresh;
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || !fresh) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const io = new IntersectionObserver(([e]) => {
      clearTimeout(timer);
      if (e?.isIntersecting)
        timer = setTimeout(() => {
          for (const i of key.split("\n")) useNewsStore.getState().seen(kind, i);
        }, 800);
    });
    io.observe(el);
    return () => {
      clearTimeout(timer);
      io.disconnect();
    };
  }, [fresh, kind, key]);
  if (!was.current) return null;
  return <NewMark ref={ref} label={LABEL[was.current]} className={className} />;
}

const LABEL: Record<Change, string> = { new: "New", updated: "Updated" };

/** The dot itself, for a tab inside a tab that holds something new. */
export function NewMark({
  ref,
  label = "Something new here",
  className,
}: {
  ref?: Ref<HTMLSpanElement>;
  label?: string;
  className?: string | undefined;
}) {
  return (
    <span
      ref={ref}
      role="img"
      aria-label={label}
      title={label}
      className={cn("inline-block size-2 shrink-0 rounded-full bg-warn", className)}
    />
  );
}

/**
 * The header's What's new panel: everything not looked at yet, under the place it lives in. A
 * row opens that place, where the thing carries its dot.
 */
export function NewsList() {
  const any = useHasNew();
  return (
    <div className="grid gap-2">
      <div className="flex h-6 items-center justify-between gap-2">
        <span className="text-sm font-semibold text-fg">What's new</span>
        {any ? (
          <Button size="sm" variant="ghost" onClick={() => useNewsStore.getState().clear()}>
            Mark all seen
          </Button>
        ) : null}
      </div>
      {any ? (
        SOURCES.map((s) => <Place key={s.kind} source={s} />)
      ) : (
        <p className="text-sm text-faint">
          Nothing new. What an agent makes or changes shows up here.
        </p>
      )}
    </div>
  );
}

function Place({ source }: { source: Source }) {
  const fresh = useNewsStore((s) => s.fresh[source.kind]);
  const things = source.useThings() ?? [];
  const rows = things.filter((t) => fresh?.[t.id] && !(t.under && fresh[t.under]));
  return <PlaceRows source={source} rows={rows.map((thing) => ({ thing, more: 0 }))} />;
}

/** One row of a list: a thing, and how many more share its file (a config file's other knobs). */
interface ThingRow {
  thing: Thing;
  more: number;
}

/** A place's heading and its things: a row opens the place, where the thing carries its dot. */
function PlaceRows({ source, rows }: { source: Source; rows: ThingRow[] }) {
  const fresh = useNewsStore((s) => s.fresh[source.kind]);
  if (rows.length === 0) return null;
  return (
    <section className="grid gap-0.5">
      <h3 className="text-2xs font-semibold tracking-wider text-faint uppercase">{source.place}</h3>
      {rows.map(({ thing: t, more }) => {
        const change = fresh?.[t.id];
        return (
          <PopoverClose key={t.id} asChild>
            <button
              type="button"
              onClick={() => source.open(t.id)}
              className="-mx-1.5 flex h-7 items-center gap-2 rounded-[var(--radius-control)] px-1.5 text-left text-sm text-muted hover:bg-surface-3 hover:text-fg"
            >
              {change ? <NewMark label={LABEL[change]} /> : null}
              <span className="min-w-0 flex-1 truncate">
                {t.name}
                {more > 0 ? <span className="text-faint"> and {more} more</span> : null}
              </span>
              {change ? <span className="shrink-0 text-xs text-faint">{LABEL[change]}</span> : null}
            </button>
          </PopoverClose>
        );
      })}
    </section>
  );
}

/** What an agent made, place by place: the things its session wrote (`SessionRecord.touched`). */
export function useMade(files: readonly string[]): { source: Source; rows: ThingRow[] }[] {
  // biome-ignore lint/correctness/useHookAtTopLevel: SOURCES is a fixed list, so the order holds
  const all = SOURCES.map((s) => s.useThings());
  return SOURCES.map((source, i) => ({ source, rows: madeIn(all[i] ?? [], files) })).filter(
    (p) => p.rows.length > 0,
  );
}

/**
 * The dock's Made panel: what this agent made or changed, as cards under the place each lives in.
 * A card opens that place.
 */
export function MadeList({ made }: { made: ReturnType<typeof useMade> }) {
  const fresh = useNewsStore((s) => s.fresh);
  return (
    <div className="grid gap-3">
      <span className="text-sm font-semibold text-fg">Made by this agent</span>
      {made.length === 0 ? (
        <p className="text-sm text-faint">
          Nothing yet. The scenarios, actions, configs and other things this agent makes or changes
          show up here.
        </p>
      ) : null}
      {made.map(({ source, rows }) => (
        <section key={source.kind} className="grid gap-1.5">
          <h3 className="flex items-center gap-1.5 text-2xs font-semibold tracking-wider text-faint uppercase">
            <source.icon aria-hidden className="size-3" />
            {source.place}
            <span className="font-medium tabular-nums">{rows.length}</span>
          </h3>
          <div className="grid grid-cols-2 gap-2">
            {rows.map(({ thing: t, more }) => {
              const change = fresh[source.kind]?.[t.id];
              return (
                <PopoverClose key={t.id} asChild>
                  <button
                    type="button"
                    onClick={() => source.open(t.id)}
                    className="group flex min-w-0 flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left transition-colors duration-[var(--dur-fast)] hover:border-line-2 hover:bg-surface-3"
                  >
                    <span className="dot-grid relative grid aspect-[16/10] w-full place-items-center overflow-hidden border-b border-line bg-bg">
                      {t.picture ? (
                        <img
                          src={t.picture}
                          alt=""
                          draggable={false}
                          className="absolute inset-0 size-full object-contain"
                        />
                      ) : (
                        <source.icon
                          aria-hidden
                          className="size-6 text-faint group-hover:text-accent"
                        />
                      )}
                      {change ? (
                        <Badge tone="warn" className="absolute top-1.5 right-1.5">
                          {LABEL[change]}
                        </Badge>
                      ) : null}
                    </span>
                    <span className="grid gap-0.5 px-2 py-1.5">
                      <span className="truncate text-sm font-medium text-fg">{t.name}</span>
                      {more > 0 ? (
                        <span className="truncate text-xs text-faint">and {more} more</span>
                      ) : null}
                    </span>
                  </button>
                </PopoverClose>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}
