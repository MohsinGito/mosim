import { useEffect, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useContent, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { runJob } from "@/dock/ask";
import type { SeenItem } from "@/generated/SeenItem";
import type { SeenSection } from "@/generated/SeenSection";
import type { Skin } from "@/generated/Skin";
import type { SkinChange } from "@/generated/SkinChange";
import { Badge, Button, Menu, type Option, Segmented, Skeleton } from "@/kit";
import {
  ArrowUpRight,
  Camera,
  ChevronDown,
  ChevronRight,
  FileText,
  Folder,
  Gamepad2,
  Gauge,
  Grid3x3,
  type IconType,
  ImageIcon,
  Layers,
  Music,
  RefreshCw,
  Smartphone,
  Sparkles,
  Wand2,
  Zap,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn, plural } from "@/lib/utils";
import { type AreaId, useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { CHANGE_OPTIONS, GROUP_OPENS, READY_TASK, SECTION_INFO, SECTION_LABEL } from "./model";

const SECTION_ICON: Record<string, IconType> = {
  screens: Smartphone,
  popups: Layers,
  hud: Gauge,
  pieces: Gamepad2,
  world: Grid3x3,
  effects: Zap,
  words: FileText,
  sounds: Music,
  unsorted: Folder,
};

/** Each section's picture shape: screens stand tall, the world lies wide. */
const SECTION_ASPECT: Record<string, string> = {
  screens: "aspect-[9/16]",
  popups: "aspect-[3/4]",
  world: "aspect-[16/10]",
};

/** Starts the agent that sets the game up in Mosim and sorts what the player sees. */
export function getReady(sorted: boolean) {
  void runJob({
    section: "game",
    job: "ready",
    title: sorted ? "Sort the game again" : "Get the game ready",
    task: READY_TASK,
  });
}

/** What the player sees, refreshed when the game's content changes. */
export function useSeen() {
  const projectId = useProjectId();
  const content = useContent();
  const seen = useRpc("skin.seen", projectId ? { project: projectId } : null);
  const { refetch } = seen;
  // Content changed (the agent sorted the game, art was added): the tiles did too.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the content list is the trigger
  useEffect(() => void refetch(), [content, refetch]);
  return seen;
}

/** The first picture of the game a player would meet: a screen, else the world, else anything. */
export function heroImage(sections: SeenSection[]): string | undefined {
  const shot = sections.find((s) => s.id === "screens")?.items.find((i) => i.shots[0])?.shots[0];
  if (shot) return shot;
  for (const id of ["screens", "world", "pieces"]) {
    const img = sections.find((s) => s.id === id)?.items.find((i) => i.images[0])?.images[0];
    if (img) return img;
  }
  return sections.flatMap((s) => s.items).find((i) => i.images[0])?.images[0];
}

/** The game's palette, as the words section shows it. */
export function paletteOf(sections: SeenSection[]): string[] {
  return sections.flatMap((s) => s.items).find((i) => i.colors.length > 0)?.colors ?? [];
}

/**
 * The sections a game has, in tab order. Only sections with something in them: an empty one
 * gets no tab.
 */
export function filledSections(sections: SeenSection[]): SeenSection[] {
  return Object.keys(SECTION_INFO)
    .map((id) => sections.find((s) => s.id === id))
    .filter((s): s is SeenSection => !!s && s.items.length > 0);
}

/** The section icon, for the side list. */
export function sectionIcon(id: string): IconType {
  return SECTION_ICON[id] ?? Folder;
}

/**
 * What the player sees, at a glance (doc 28): one small card per section with a peek at its
 * first pictures. A card opens that section, like its row in the side list.
 */
export function SeenOverview({ skin, onOpen }: { skin?: Skin; onOpen: (id: string) => void }) {
  const seen = useSeen();
  if (seen.error) {
    return <p className="text-sm text-bad">Couldn't read the game: {seen.error.message}</p>;
  }
  if (!seen.data) return <Skeleton lines={6} />;
  const { sections, sorted } = seen.data;
  const filled = filledSections(sections);
  const unsorted = sections.find((s) => s.id === "unsorted")?.items.length ?? 0;
  const total = filled.reduce((n, s) => n + s.items.length, 0);
  return (
    <div className="grid gap-4">
      {!sorted ? <ReadyCard sorted={false} unsorted={unsorted} /> : null}
      {skin ? <ChangeSummary skin={skin} items={filled.flatMap((s) => s.items)} /> : null}
      {filled.length === 0 ? (
        <p className="py-6 text-center text-sm text-faint">
          Nothing here yet. Get the game ready to sort what the player sees.
        </p>
      ) : (
        <div className="grid gap-2.5">
          {skin ? null : (
            <header className="flex items-baseline gap-2">
              <h3 className="text-sm font-semibold text-fg">What the player sees</h3>
              <span className="text-xs text-faint tabular-nums">
                {total} in {plural(filled.length, "section")}
              </span>
            </header>
          )}
          <div className="grid grid-cols-[repeat(auto-fill,minmax(14rem,1fr))] gap-3">
            {filled.map((s) => (
              <Peek key={s.id} section={s} onOpen={() => onOpen(s.id)} />
            ))}
          </div>
        </div>
      )}
      {sorted && unsorted > 0 ? <ReadyCard sorted unsorted={unsorted} /> : null}
      {sorted && unsorted === 0 && !skin ? (
        <div>
          <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => getReady(true)}>
            Sort the game again
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** One section's full page: every tile, and (with a skin) what the skin does to each. */
export function SeenSectionPage({ id, skin }: { id: string; skin?: Skin }) {
  const seen = useSeen();
  const view: SectionShow = useApp((s) => s.route.params.view) === "shots" ? "shots" : "images";
  const setParams = useApp((s) => s.setParams);
  const setView = (v: SectionShow) => setParams({ view: v === "images" ? undefined : v });
  if (seen.error) {
    return <p className="text-sm text-bad">Couldn't read the game: {seen.error.message}</p>;
  }
  if (!seen.data) return <Skeleton lines={6} />;
  const section = seen.data.sections.find((s) => s.id === id);
  if (!section || section.items.length === 0) {
    return <p className="py-6 text-center text-sm text-faint">Nothing in this section any more.</p>;
  }
  return (
    <div className="grid gap-4">
      {skin ? <ChangeSummary skin={skin} items={section.items} /> : null}
      <SectionView key={section.id} section={section} skin={skin} view={view} onView={setView} />
      {id === "unsorted" ? <ReadyCard sorted unsorted={section.items.length} /> : null}
    </div>
  );
}

/** A section's card on the overview: name, count and its first few pictures or names. */
function Peek({ section, onOpen }: { section: SeenSection; onOpen: () => void }) {
  const projectId = useProjectId();
  const Icon = sectionIcon(section.id);
  // Art first; a section with none (screens) peeks at its shots.
  const pic = (i: SeenItem) => i.images[0] ?? i.shots[0];
  const pics = section.items.filter((i) => pic(i));
  const shown = pics.slice(0, pics.length > 4 ? 3 : 4);
  const left = section.items.length - shown.length;
  const photo = section.id === "screens" || section.id === "world";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="grid content-start gap-2.5 rounded-[var(--radius-card)] border border-line bg-surface p-3 text-left hover:border-line-2 hover:bg-surface-2"
    >
      <span className="flex items-center gap-2">
        <Icon className="size-4 text-muted" />
        <span className="text-sm font-semibold text-fg">
          {SECTION_LABEL[section.id] ?? section.label}
        </span>
        <span className="text-xs text-faint tabular-nums">{section.items.length}</span>
        <ChevronRight className="ml-auto size-3.5 text-faint" />
      </span>
      {shown.length > 0 && projectId ? (
        <span className="grid grid-cols-4 gap-1.5">
          {shown.map((item) => (
            <span
              key={item.id}
              className={cn(
                "aspect-square overflow-hidden rounded-[var(--radius-small)] border border-line",
                photo ? "bg-bg-2" : "checker",
              )}
            >
              <img
                src={fileUrl(projectId, pic(item) ?? "")}
                alt=""
                loading="lazy"
                className={cn("size-full", photo ? "object-cover" : "object-contain p-1")}
              />
            </span>
          ))}
          {left > 0 && pics.length > 4 ? (
            <span className="grid aspect-square place-items-center rounded-[var(--radius-small)] border border-line bg-bg-2 text-2xs text-faint tabular-nums">
              +{left}
            </span>
          ) : null}
        </span>
      ) : (
        <span className="truncate text-xs text-muted">
          {section.items
            .slice(0, 3)
            .map((i) => i.name)
            .join(" · ")}
          {section.items.length > 3 ? "…" : ""}
        </span>
      )}
    </button>
  );
}

/** One quiet row: what isn't sorted yet, and the agent that sorts it. */
function ReadyCard({ sorted, unsorted }: { sorted: boolean; unsorted: number }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[var(--radius-card)] border border-dashed border-line-2 px-4 py-3">
      <Wand2 className="size-4 shrink-0 text-faint" />
      <div className="grid min-w-0 flex-1 gap-0.5">
        <span className="text-sm font-medium text-fg">
          {sorted
            ? `${plural(unsorted, "thing")} not sorted yet`
            : "Mosim hasn't sorted this game yet"}
        </span>
        <span className="text-xs text-faint">
          One agent sorts everything the player sees so it lands in the right place here. Nothing in
          the game changes.
        </span>
      </div>
      <Button
        variant={sorted ? "default" : "primary"}
        icon={Sparkles}
        onClick={() => getReady(sorted)}
      >
        Get the game ready
      </Button>
    </div>
  );
}

/** How many things the skin restyles, keeps and replaces. */
function ChangeSummary({ skin, items }: { skin: Skin; items: SeenItem[] }) {
  const count = (c: SkinChange) =>
    items.filter((i) => (skin.changes[i.id] ?? "restyle") === c).length;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge tone="accent">Restyle {count("restyle")}</Badge>
      <Badge>Keep {count("keep")}</Badge>
      <Badge tone="info">Replace {count("replace")}</Badge>
      <span className="text-xs text-faint">
        Restyle keeps the shape and place and changes the look.
      </span>
    </div>
  );
}

/** A section page shows its art, or shots of it in the running game. */
type SectionShow = "images" | "shots";

const SHOW_OPTIONS = [
  {
    value: "images",
    label: (
      <span className="flex items-center gap-1.5">
        <ImageIcon className="size-3.5" /> Art
      </span>
    ),
  },
  {
    value: "shots",
    label: (
      <span className="flex items-center gap-1.5">
        <Camera className="size-3.5" /> Shots
      </span>
    ),
  },
] as const satisfies readonly Option<SectionShow>[];

function SectionView({
  section,
  skin,
  view,
  onView,
}: {
  section: SeenSection;
  skin?: Skin | undefined;
  view: SectionShow;
  onView: (view: SectionShow) => void;
}) {
  const projectId = useProjectId();
  const groups = [...new Set(section.items.map((i) => i.group).filter(Boolean))];
  // The groups picked to show; none picked shows all.
  const [picked, setPicked] = useState<string[]>([]);
  const inGroup = picked.length
    ? section.items.filter((i) => picked.includes(i.group))
    : section.items;
  // A captured moment with no art of its own (a Scenario) shows under Shots only.
  const art = inGroup.filter((i) => i.images.length > 0 || i.shots.length === 0);
  const toggle = (g: string) =>
    setPicked((p) => (p.includes(g) ? p.filter((x) => x !== g) : [...p, g]));
  const setAll = async (change: SkinChange) => {
    if (!projectId || !skin) return;
    try {
      await rpc("skin.change", {
        project: projectId,
        id: skin.id,
        items: inGroup.map((i) => i.id),
        change,
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <section className="grid gap-2.5">
      <header className="flex min-h-7 flex-wrap items-center gap-2.5">
        <h3 className="text-sm font-semibold text-fg">
          {SECTION_LABEL[section.id] ?? section.label}
        </h3>
        <span className="text-xs text-faint tabular-nums">{section.items.length}</span>
        <Segmented size="sm" label="Show" value={view} onChange={onView} options={SHOW_OPTIONS} />
        {groups.length > 1 ? (
          <Menu
            align="start"
            trigger={
              <Button size="sm" variant="ghost">
                {picked.length === 0
                  ? "All"
                  : picked.length === 1
                    ? picked[0]
                    : `${picked.length} groups`}
                <ChevronDown />
              </Button>
            }
            items={[
              { label: "All", checked: picked.length === 0, onSelect: () => setPicked([]) },
              "separator",
              ...groups.map((g) => ({
                label: g,
                checked: picked.includes(g),
                onSelect: () => toggle(g),
              })),
            ]}
          />
        ) : null}
        <span className="truncate text-xs text-faint">{SECTION_INFO[section.id]}</span>
        <div className="ml-auto flex items-center gap-2">
          {view === "images" && skin?.status === "draft" && inGroup.length > 0 ? (
            <span className="flex items-center gap-0.5 text-2xs text-faint">
              All:
              {CHANGE_OPTIONS.map((o) => (
                <Button
                  key={o.value}
                  size="sm"
                  variant="ghost"
                  onClick={() => void setAll(o.value)}
                >
                  {o.label}
                </Button>
              ))}
            </span>
          ) : null}
        </div>
      </header>
      {inGroup.length === 0 ? (
        <p className="py-6 text-center text-sm text-faint">
          Nothing here yet. Get the game ready to sort what the player sees.
        </p>
      ) : view === "shots" ? (
        <Shots items={inGroup} skin={skin} />
      ) : art.length === 0 ? (
        <p className="py-6 text-center text-sm text-faint">
          No art here, only moments captured in the game. See Shots.
        </p>
      ) : (
        // The art, under the game's own groups (Enemies, Cards) when it has them.
        byGroup(art).map(([group, items]) => (
          <div key={group} className="grid gap-2">
            {group ? <h4 className="text-xs font-semibold text-muted">{group}</h4> : null}
            <div
              className={cn(
                "grid gap-3",
                section.id === "world"
                  ? "grid-cols-[repeat(auto-fill,minmax(12rem,1fr))]"
                  : "grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))]",
              )}
            >
              {items.map((item) => (
                <Tile key={item.id} item={item} skin={skin} />
              ))}
            </div>
          </div>
        ))
      )}
    </section>
  );
}

/** Items by their group, in the order the groups first appear; one unnamed group when none. */
function byGroup(items: SeenItem[]): [string, SeenItem[]][] {
  const out = new Map<string, SeenItem[]>();
  for (const item of items) out.set(item.group, [...(out.get(item.group) ?? []), item]);
  return out.size > 1 ? [...out] : [["", items]];
}

/**
 * What each thing looks like in the running game: its Scenario and screen shots, and (in a
 * skin) the Before shot taken when the skin started.
 */
function Shots({ items, skin }: { items: SeenItem[]; skin?: Skin | undefined }) {
  const projectId = useProjectId();
  const before = new Map(
    (skin?.before?.shots ?? []).flatMap((s) => (s.file ? [[s.ref, s.file] as const] : [])),
  );
  const shots = items.flatMap((item) => {
    const files = [...item.shots];
    const old = item.shot ? before.get(item.shot) : undefined;
    if (old && !files.includes(old)) files.push(old);
    return files.map((file, i) => ({
      key: `${item.id}:${file}`,
      file,
      name: item.name,
      note: file === old ? "Before" : i === 0 ? item.group : "",
    }));
  });
  if (shots.length === 0 || !projectId) {
    return (
      <p className="py-6 text-center text-sm text-faint">
        No shots yet. They show up here once a screen or Scenario has been captured in Play.
      </p>
    );
  }
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3">
      {shots.map((s) => (
        <div key={s.key} className="grid content-start gap-1.5">
          <span className="grid aspect-[3/4] place-items-center overflow-hidden rounded-[var(--radius-control)] border border-line bg-bg-2 hover:border-line-2">
            <img
              src={fileUrl(projectId, s.file)}
              alt=""
              loading="lazy"
              className="size-full object-contain"
            />
          </span>
          <span className="grid min-w-0">
            <span className="truncate text-xs font-medium text-fg">{s.name}</span>
            {s.note ? <span className="truncate text-2xs text-faint">{s.note}</span> : null}
          </span>
        </div>
      ))}
    </div>
  );
}

/** One kind of thing: its picture, name and size, and (with a skin) what happens to it. */
function Tile({ item, skin }: { item: SeenItem; skin?: Skin | undefined }) {
  const projectId = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const opens = item.opens ? GROUP_OPENS[item.opens] : undefined;
  const change: SkinChange = skin?.changes[item.id] ?? "restyle";
  const open = () => {
    if (!opens) return;
    if (opens.bottom) usePlay.getState().setBottom(opens.bottom as never);
    navigate(opens.area as AreaId);
  };
  const choose = async (next: SkinChange) => {
    if (!projectId || !skin) return;
    try {
      await rpc("skin.change", { project: projectId, id: skin.id, items: [item.id], change: next });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const Icon = SECTION_ICON[item.section] ?? Folder;
  const img = item.images[0];
  const photo = item.section === "screens" || item.section === "world";
  return (
    <div
      className={cn(
        "group/tile grid content-start gap-1.5",
        change === "keep" && skin && "opacity-60",
      )}
    >
      <button
        type="button"
        onClick={open}
        disabled={!opens}
        title={opens ? `Open in ${opens.label}` : undefined}
        className={cn(
          "relative grid place-items-center overflow-hidden rounded-[var(--radius-control)] border border-line transition-colors enabled:cursor-pointer enabled:hover:border-line-2",
          SECTION_ASPECT[item.section] ?? "aspect-square",
          img && !photo ? "checker" : "bg-bg-2",
        )}
      >
        {img && projectId ? (
          <img
            src={fileUrl(projectId, img)}
            alt=""
            loading="lazy"
            className={cn("size-full", photo ? "object-cover" : "object-contain p-2")}
          />
        ) : item.colors.length > 0 ? (
          <div className="flex size-full">
            {item.colors.map((c) => (
              <span key={c} title={c} className="flex-1" style={{ background: c }} />
            ))}
          </div>
        ) : (
          <Icon className="size-7 text-line-2" />
        )}
        {item.count > 1 ? (
          <span className="absolute right-1.5 bottom-1.5 rounded-full bg-chrome/80 px-1.5 text-2xs font-semibold text-fg tabular-nums backdrop-blur-sm">
            {item.count}
          </span>
        ) : null}
        {opens ? (
          <span className="absolute top-1.5 right-1.5 flex items-center gap-1 rounded-[var(--radius-small)] bg-surface/90 px-1.5 py-0.5 text-2xs text-muted opacity-0 transition-opacity group-hover/tile:opacity-100">
            {opens.label} <ArrowUpRight className="size-3" />
          </span>
        ) : null}
      </button>
      <div className="grid min-w-0">
        <span className="truncate text-xs font-medium text-fg" title={item.name}>
          {item.name}
        </span>
        <span className="truncate text-2xs text-faint">
          {item.group || (SECTION_LABEL[item.section] ?? item.section)}
        </span>
      </div>
      {skin ? (
        skin.status === "draft" ? (
          <Segmented
            size="sm"
            label="What the skin does"
            value={change}
            onChange={(v) => void choose(v)}
            options={CHANGE_OPTIONS}
          />
        ) : (
          <span className="text-2xs text-muted">
            {CHANGE_OPTIONS.find((o) => o.value === change)?.label}
          </span>
        )
      ) : null}
    </div>
  );
}
