import { type ReactNode, useEffect, useState } from "react";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useContent, useProject, useProjectId, useSkins } from "@/data/project";
import { useRpc } from "@/data/queries";
import { runJob } from "@/dock/ask";
import type { Hardcoded } from "@/generated/Hardcoded";
import type { SeenSection } from "@/generated/SeenSection";
import type { SkinGroup } from "@/generated/SkinGroup";
import { AreaHeader, Badge, Button, Dialog, Resizable, Skeleton, type Tone } from "@/kit";
import {
  AlertTriangle,
  ChevronRight,
  FolderOpen,
  GlobeIcon,
  type IconType,
  ImageIcon,
  LayoutGrid,
  LayoutTemplate,
  MessageSquare,
  Music,
  Palette,
  Plus,
  RefreshCw,
  SlidersIcon,
  Smartphone,
  Users,
  Wand2,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn, plural } from "@/lib/utils";
import { NewDot } from "@/news";
import { type AreaId, useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { OpenTabs } from "../shared/OpenTabs";
import {
  FIX_ALL_TASK,
  fixTask,
  GROUP_OPENS,
  hardcodedSummary,
  SECTION_LABEL,
  STEP_ORDER,
  STEPS,
  type StepId,
} from "./model";
import {
  filledSections,
  heroImage,
  paletteOf,
  SeenOverview,
  SeenSectionPage,
  sectionIcon,
  useSeen,
} from "./Seen";
import { decidedShare, NewSkinStart, SkinPage, STATUS_TONE, StepNav, skinPicture } from "./Skin";

/** The route id of the game as it is today (a skin id never starts with `_`). */
const TODAY = "_today";

/** Reskin's open tabs, per project: the game today or a skin, opened from the home's cards. */
const useReskinTabs = create<{
  open: Record<string, string[]>;
  add: (project: string, key: string) => void;
  remove: (project: string, key: string) => void;
}>()(
  persist(
    (set) => ({
      open: {},
      add: (project, key) =>
        set((s) =>
          s.open[project]?.includes(key)
            ? s
            : { open: { ...s.open, [project]: [...(s.open[project] ?? []), key] } },
        ),
      remove: (project, key) =>
        set((s) => ({
          open: { ...s.open, [project]: (s.open[project] ?? []).filter((k) => k !== key) },
        })),
    }),
    { name: "mosim.reskin.tabs" },
  ),
);

/**
 * Reskin (doc 28): a home of big cards (the game today and each skin), each opening in its own tab
 * beside the home, like Studio and Animation.
 */
export default function ReskinArea() {
  const skins = useSkins();
  const project = useProject();
  const projectId = useProjectId();
  const seen = useSeen();
  const path = useApp((s) => s.route.path);
  const params = useApp((s) => s.route.params);
  const navigate = useApp((s) => s.navigate);
  const tabs = useReskinTabs((s) => (projectId ? s.open[projectId] : undefined)) ?? [];
  // A new skin starts from one input in the middle of the page.
  const creating = params.new === "1";
  const startNew = () => navigate("reskin", [], { new: "1" });
  const today = !creating && path[0] === TODAY;
  const current = creating ? undefined : skins?.find((s) => s.id === path[0]);
  const openKey = today ? TODAY : current?.id;
  const step =
    current && (STEP_ORDER as string[]).includes(path[1] ?? "") ? (path[1] as StepId) : undefined;
  const gameName = `${project?.config.name || "Your game"} today`;

  // What's opened gets its tab.
  useEffect(() => {
    if (projectId && openKey) useReskinTabs.getState().add(projectId, openKey);
  }, [projectId, openKey]);
  // A deleted skin's tab goes with it.
  useEffect(() => {
    if (!projectId || !skins) return;
    for (const k of useReskinTabs.getState().open[projectId] ?? [])
      if (k !== TODAY && !skins.some((s) => s.id === k))
        useReskinTabs.getState().remove(projectId, k);
  }, [projectId, skins]);
  const closeTab = (key: string) => {
    if (!projectId) return;
    const i = tabs.indexOf(key);
    useReskinTabs.getState().remove(projectId, key);
    if (key !== openKey) return;
    const next = tabs[i + 1] ?? tabs[i - 1];
    navigate("reskin", next && next !== key ? [next] : []);
  };

  const reveal =
    project && window.mosim
      ? () =>
          void window.mosim?.reveal(
            `${project.root}/.mosim/skins${current ? `/${current.id}` : ""}`,
          )
      : undefined;
  const hero = seen.data ? heroImage(seen.data.sections) : undefined;
  const filled = seen.data ? filledSections(seen.data.sections) : [];
  // The open section; one with nothing in it (or gone) falls back to the overview.
  const section = filled.find((s) => s.id === params.section)?.id;
  const base = today ? [TODAY] : current ? [current.id, ...(step ? [step] : [])] : [];
  // Images or Shots stays as it was when moving between sections.
  const openSection = (id?: string) =>
    navigate(
      "reskin",
      base,
      id ? { section: id, ...(params.view ? { view: params.view } : {}) } : {},
    );
  const url = (file: string | undefined) =>
    file && projectId ? fileUrl(projectId, file) : undefined;

  return (
    <>
      <AreaHeader
        tabs={
          <OpenTabs
            label="Open skins"
            home={!openKey}
            onHome={() => navigate("reskin", [])}
            tabs={tabs.map((k) => ({
              key: k,
              label: k === TODAY ? gameName : (skins?.find((s) => s.id === k)?.title ?? k),
              icon: k === TODAY ? LayoutGrid : Palette,
              on: k === openKey,
              onClick: () => navigate("reskin", [k]),
              onClose: () => closeTab(k),
            }))}
          />
        }
        actions={
          <>
            {reveal && skins && skins.length > 0 ? (
              <Button size="sm" variant="ghost" icon={FolderOpen} onClick={reveal}>
                Open folder
              </Button>
            ) : null}
            <Button size="sm" variant="primary" icon={Plus} onClick={startNew}>
              New skin
            </Button>
          </>
        }
      />
      {creating ? (
        <section className="@container relative min-h-0 flex-1 overflow-auto">
          <NewSkinStart onCreated={(id) => navigate("reskin", [id, "style"])} />
        </section>
      ) : !openKey ? (
        <div className="min-h-0 flex-1 overflow-auto">
          <div className="mx-auto grid max-w-6xl gap-3 px-6 py-5">
            <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
              <SkinCard
                pic={url(hero)}
                fallback={LayoutGrid}
                title={gameName}
                meta="What the player sees"
                onOpen={() => navigate("reskin", [TODAY])}
              />
              {!skins ? (
                <Skeleton lines={4} className="p-3" />
              ) : (
                skins.map((s) => (
                  <SkinCard
                    key={s.id}
                    pic={url(skinPicture(s))}
                    fallback={Palette}
                    title={s.title}
                    status={STEPS.find((x) => x.id === s.status)?.label ?? s.status}
                    tone={STATUS_TONE[s.status]}
                    meta={s.target === "copy" ? "On a copy of the game" : "On this game"}
                    progress={s.status === "draft" ? decidedShare(s) : undefined}
                    onOpen={() => navigate("reskin", [s.id])}
                    news={<NewDot kind="skin" id={s.id} />}
                  />
                ))
              )}
              <button
                type="button"
                onClick={startNew}
                className="grid min-h-60 place-items-center content-center gap-2 rounded-[var(--radius-card)] border border-dashed border-line-2 text-sm text-faint hover:border-accent hover:text-fg"
              >
                <Plus className="size-5" />
                {skins && skins.length === 0 ? "Start your first skin" : "New skin"}
              </button>
            </div>
            <p className="text-xs text-muted">
              How a reskin works: say what you want, pick a style on the whole game, then part by
              part pick one or two things. When you finish, the agent plans the release.
            </p>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1">
          {filled.length > 0 || current ? (
            <Resizable
              as="nav"
              id="reskin.nav"
              edge="right"
              size={232}
              min={180}
              max={360}
              aria-label={today ? "Sections" : "Steps"}
              className="flex min-h-0 flex-col border-r border-line"
            >
              <div className="grid min-h-0 flex-1 content-start gap-0.5 overflow-auto p-2">
                <NavRow
                  selected={!section && !step}
                  title="Overview"
                  onOpen={() => navigate("reskin", [openKey])}
                />
                {current ? <StepNav skin={current} open={step} /> : null}
                {filled.length > 0 ? (
                  <>
                    <div className="px-2 pt-4 pb-1 text-2xs font-semibold tracking-wide text-faint uppercase">
                      In the game
                    </div>
                    <SubNav sections={filled} open={section} onOpen={openSection} />
                  </>
                ) : null}
              </div>
            </Resizable>
          ) : null}
          <section className="@container relative min-h-0 min-w-0 flex-1 overflow-auto">
            {current ? (
              <SkinPage
                key={current.id}
                skin={current}
                step={step}
                section={section}
                onOpen={openSection}
              />
            ) : today ? (
              <Inventory section={section} onOpen={openSection} />
            ) : (
              <Skeleton lines={6} className="p-6" />
            )}
          </section>
        </div>
      )}
    </>
  );
}

/** One big card on the home: a picture, its name and where it stands. */
function SkinCard({
  pic,
  fallback: Fallback,
  title,
  meta,
  status,
  tone,
  progress,
  news,
  onOpen,
}: {
  pic: string | undefined;
  fallback: IconType;
  title: string;
  meta: string;
  status?: string;
  tone?: Tone;
  /** 0–1: how far the skin is decided. */
  progress?: number | undefined;
  /** A dot when it's new. */
  news?: ReactNode;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left hover:border-accent"
    >
      <span className="relative grid h-44 place-items-center overflow-hidden border-b border-line bg-bg-2">
        {pic ? (
          <img src={pic} alt="" loading="lazy" className="size-full object-cover" />
        ) : (
          <Fallback className="size-7 text-faint" />
        )}
        {status ? (
          <span className="absolute top-2 left-2">
            <Badge tone={tone ?? "neutral"}>{status}</Badge>
          </span>
        ) : null}
      </span>
      <span className="grid min-w-0 gap-0.5 p-3">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-medium text-fg">{title}</span>
          {news}
        </span>
        <span className="truncate text-xs text-muted">{meta}</span>
        {progress !== undefined ? (
          <span className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-surface-3">
            <span
              className="block h-full bg-iris"
              style={{ width: `${Math.round(progress * 100)}%` }}
            />
          </span>
        ) : null}
      </span>
    </button>
  );
}

/** Each section that has something in it. */
function SubNav({
  sections,
  open,
  onOpen,
}: {
  sections: SeenSection[];
  open: string | undefined;
  onOpen: (id?: string) => void;
}) {
  return (
    <div className="grid gap-px">
      {sections.map((s) => {
        const Icon = sectionIcon(s.id);
        return (
          <button
            key={s.id}
            type="button"
            aria-current={open === s.id || undefined}
            onClick={() => onOpen(s.id)}
            className={navRow(open === s.id)}
          >
            <Icon className="size-3.5 shrink-0" />
            <span className="truncate">{SECTION_LABEL[s.id] ?? s.label}</span>
            <span className="ml-auto text-2xs text-faint tabular-nums">{s.items.length}</span>
          </button>
        );
      })}
    </div>
  );
}

const navRow = (on: boolean) =>
  cn(
    "flex h-7 items-center gap-2 rounded-[var(--radius-control)] px-2 text-left text-sm text-muted hover:bg-surface hover:text-fg",
    on && "bg-selected text-fg hover:bg-selected-2",
  );

function NavRow({
  title,
  selected,
  onOpen,
}: {
  title: string;
  selected: boolean;
  onOpen: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={selected || undefined}
      onClick={onOpen}
      className={navRow(selected)}
    >
      <LayoutGrid className="size-3.5 shrink-0" />
      <span className="truncate">{title}</span>
    </button>
  );
}

// ---------------------------------------------------------------------------------------------
// What's in the game

const GROUP_ICON: Record<string, IconType> = {
  art: ImageIcon,
  characters: Users,
  kit: LayoutTemplate,
  words: MessageSquare,
  sounds: Music,
  story: GlobeIcon,
  pace: SlidersIcon,
  screens: Smartphone,
};

function Inventory({
  section,
  onOpen,
}: {
  section: string | undefined;
  onOpen: (id?: string) => void;
}) {
  const projectId = useProjectId();
  const content = useContent();
  const seen = useSeen();
  const inventory = useRpc("skin.inventory", projectId ? { project: projectId } : null);
  const { refetch } = inventory;
  // Content or code changed: the counts did too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the content list is the trigger
  useEffect(() => void refetch(), [content, refetch]);
  const data = inventory.data;
  if (inventory.error) {
    return (
      <p className="p-6 text-sm text-bad">Couldn't read the game: {inventory.error.message}</p>
    );
  }
  if (section) {
    return (
      <div className="px-6 py-5">
        <SeenSectionPage id={section} />
      </div>
    );
  }
  if (!data) return <Skeleton lines={8} className="p-6" />;
  return (
    <div className="grid gap-6 px-6 py-5">
      <GameLook
        groups={data.groups}
        hardcoded={data.hardcoded}
        sections={seen.data?.sections ?? []}
      />
      <SeenOverview onOpen={onOpen} />
    </div>
  );
}

/** The game's look today: a real screen, the counts, colours, and what a reskin would miss. */
function GameLook({
  groups,
  hardcoded,
  sections,
}: {
  groups: SkinGroup[];
  hardcoded: Hardcoded[];
  sections: SeenSection[];
}) {
  const projectId = useProjectId();
  const project = useProject();
  const navigate = useApp((s) => s.navigate);
  const hero = heroImage(sections);
  const palette = paletteOf(sections);
  const open = (id: string) => {
    const opens = GROUP_OPENS[id];
    if (!opens) return;
    if (opens.bottom) usePlay.getState().setBottom(opens.bottom as never);
    navigate(opens.area as AreaId);
  };
  return (
    <section className="grid items-start gap-6 @3xl:grid-cols-[minmax(220px,300px)_minmax(0,1fr)]">
      <div className="grid place-items-center rounded-[var(--radius-card)] bg-bg-2 p-4">
        {hero && projectId ? (
          <img
            src={fileUrl(projectId, hero)}
            alt=""
            className="max-h-64 w-full rounded-[var(--radius-control)] object-contain shadow-raised"
          />
        ) : (
          <div className="grid aspect-video w-full place-items-center text-line-2">
            <ImageIcon className="size-8" />
          </div>
        )}
      </div>
      <div className="grid min-w-0 gap-4">
        <div className="grid gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-md font-semibold text-fg">
              {project?.config.name || "Your game"}'s look today
            </h2>
            <Badge tone="ok">
              <RefreshCw className="size-3" /> Up to date
            </Badge>
            <span className="flex-1" />
            <MissPill list={hardcoded} />
          </div>
          <p className="text-sm text-muted">
            Everything the player sees, hears and reads. Mosim keeps this from the game's own files,
            so it's always free and current.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-[var(--radius-card)] border border-line bg-line @4xl:grid-cols-4">
          {groups.map((g) => {
            const Icon = GROUP_ICON[g.id] ?? LayoutGrid;
            const [first = "", ...more] = g.summary.split(" · ");
            const n = first.match(/^[\d,.]+/)?.[0];
            return (
              <button
                key={g.id}
                type="button"
                onClick={() => open(g.id)}
                disabled={!GROUP_OPENS[g.id]}
                className="grid gap-0.5 bg-surface px-3 py-2.5 text-left enabled:hover:bg-surface-2"
              >
                <span className="flex items-baseline gap-1.5 truncate">
                  {g.summary ? (
                    <span className="text-lg font-semibold text-fg tabular-nums">{n ?? first}</span>
                  ) : (
                    <span className="py-1 text-sm text-faint">Not measured</span>
                  )}
                  {more.length > 0 ? (
                    <span className="truncate text-xs text-faint">· {more.join(" · ")}</span>
                  ) : null}
                </span>
                <span className="flex items-center gap-1.5 text-2xs text-faint">
                  <Icon className="size-3" /> {g.label}
                </span>
              </button>
            );
          })}
        </div>
        {palette.length > 0 ? (
          <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
            {palette.length > 0 ? (
              <div className="grid gap-1.5">
                <span className="text-2xs font-semibold tracking-wide text-faint uppercase">
                  Colours
                </span>
                <div className="flex gap-1.5">
                  {palette.map((c) => (
                    <span
                      key={c}
                      title={c}
                      className="size-6 rounded-[var(--radius-control)] border border-line-2"
                      style={{ background: c }}
                    />
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}

/** A small pill by the title: spots a reskin would miss. Opens the list with Fix all. */
function MissPill({ list }: { list: Hardcoded[] }) {
  const [open, setOpen] = useState(false);
  if (list.length === 0) return null;
  const title = `${plural(list.length, "spot")} a reskin would miss`;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={`${hardcodedSummary(list)} written in code`}
        className="inline-flex h-6 items-center gap-1.5 rounded-full bg-[color-mix(in_srgb,var(--warn)_10%,transparent)] px-2.5 text-xs font-medium text-warn hover:bg-[color-mix(in_srgb,var(--warn)_16%,transparent)]"
      >
        <AlertTriangle className="size-3" />
        {title}
        <ChevronRight className="size-3" />
      </button>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        className="w-[min(720px,92vw)]"
        title={title}
        description={`${hardcodedSummary(list)} are written straight in code, so a new look can't reach them. Cheap to fix while the game is small.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              Close
            </Button>
            <Button
              variant="primary"
              icon={Wand2}
              onClick={() => {
                setOpen(false);
                void runJob({
                  section: "ui",
                  job: "tweak",
                  title: "Move colours and words out of code",
                  task: FIX_ALL_TASK,
                });
              }}
            >
              Fix all
            </Button>
          </>
        }
      >
        <HardcodedList list={list} />
      </Dialog>
    </>
  );
}

/** Colours and words written in code: a reskin of the kit and layouts won't reach them. */
function HardcodedList({ list }: { list: Hardcoded[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, 12);
  return (
    <div className="grid min-h-0 overflow-auto">
      <div className="grid divide-y divide-line">
        {shown.map((h) => (
          <div
            key={`${h.path}:${h.line}:${h.text}`}
            className="group/row flex h-9 items-center gap-3 px-4 hover:bg-surface-2"
          >
            {h.kind === "colour" ? (
              <span
                aria-hidden
                className="size-4 shrink-0 rounded-[var(--radius-small)] border border-line-2"
                style={{ background: h.text.replace(/^0x/i, "#") }}
              />
            ) : (
              <span className="grid size-4 shrink-0 place-items-center rounded-[var(--radius-small)] bg-surface-3 text-[9px] font-semibold text-muted">
                Aa
              </span>
            )}
            <span className="min-w-0 flex-1 truncate text-sm text-fg" title={h.snippet}>
              {h.kind === "colour" ? <span className="font-mono">{h.text}</span> : `"${h.text}"`}
            </span>
            <span className="shrink-0 truncate font-mono text-2xs text-faint">
              {h.path}:{h.line}
            </span>
            <Button
              size="sm"
              variant="ghost"
              icon={Wand2}
              className="opacity-60 group-hover/row:opacity-100"
              onClick={() =>
                void runJob({
                  section: "ui",
                  job: "tweak",
                  title: `Move ${h.kind === "colour" ? h.text : `"${h.text}"`} out of code`,
                  task: fixTask(h),
                  attachments: [h.path],
                })
              }
            >
              Fix it
            </Button>
          </div>
        ))}
      </div>
      {list.length > shown.length ? (
        <div className="border-t border-line px-2 py-1.5">
          <Button size="sm" variant="ghost" onClick={() => setAll(true)}>
            Show all {list.length}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// A new skin
