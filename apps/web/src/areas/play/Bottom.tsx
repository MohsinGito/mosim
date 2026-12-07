import type { LintIssue } from "@mosim/runtime";
import { fontStack } from "@mosim/runtime";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { dragRef, setRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useChecks, useContent, useKit, useProject, useThumbs } from "@/data/project";
import { useDock } from "@/dock/store";
import type { Device } from "@/generated/Device";
import type { ItemSummary } from "@/generated/ItemSummary";
import type { LinkLog } from "@/generated/LinkLog";
import type { Scenario } from "@/generated/Scenario";
import {
  Badge,
  Button,
  Dot,
  EmptyState,
  IconButton,
  SearchInput,
  Segmented,
  type Tone,
  VirtualList,
} from "@/kit";
import {
  AlertTriangle,
  Box,
  CircleX,
  Clapperboard,
  LayoutTemplate,
  Palette,
  Play,
  Puzzle,
  Sparkles,
  Trash2,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { FolderPath, FolderTile } from "../shared/FolderTiles";
import { folderExists, openFolder, relativeDirs } from "../shared/folders";
import { type KitStart, SliceShelf, useKitSlices } from "../ui/KitView";
import { type TileData, TileImage, useTileData } from "../ui/Tiles";
import { DevServer } from "./DevServer";
import type { Session } from "./link";
import { useScenariosState } from "./ScenarioTiles";

export type ContentTab = "scenes" | "actors" | "screens" | "kits";
type Tab = ContentTab;

export const KINDS: Record<Tab, string[]> = {
  scenes: ["scene"],
  actors: ["actor"],
  screens: ["ui"],
  kits: ["component"],
};

/**
 * Whether Play lists an item: a scene only when it is a file Scene view can open (a content
 * scene, or a game's `<id>.scene.ts`, doc 29), not every scene key the game's code starts.
 */
export function inPlay(i: { kind: string; path: string }): boolean {
  return i.kind !== "scene" || /\.scene\.(json|ts|tsx|js|mjs)$/.test(i.path);
}

export function isContentTab(t: string): t is ContentTab {
  return t in KINDS;
}

/** The game's Scenarios (doc 29); where each shows comes from its folder (`scenarioKind`). */
export function useScenarios(): Scenario[] {
  return useScenariosState()?.scenarios ?? [];
}

/**
 * The content browser's tabs, with counts, for the bottom panel's tab row. Files only: Scenarios
 * (the game played to a moment) are in the Game view's list.
 */
export function useContentTabs(): { value: ContentTab; label: string; count: number }[] {
  const items = useContent() ?? [];
  // Colours, text styles, fonts and slices count as the kit's own parts.
  const kit = useKit() as Record<string, unknown> | undefined;
  const parts = KIT_TILES.filter((t) => t.has(kit)).length + (useKitSlices().length > 0 ? 1 : 0);
  const count = (t: Tab) =>
    items.filter((i) => KINDS[t].includes(i.kind) && inPlay(i)).length + (t === "kits" ? parts : 0);
  return [
    { value: "scenes", label: "Scenes", count: count("scenes") },
    { value: "actors", label: "Actors", count: count("actors") },
    { value: "screens", label: "Screens", count: count("screens") },
    { value: "kits", label: "Kits", count: count("kits") },
  ];
}

/** The kit's own tiles in Kits: what each opens and whether the game has any. */
const KIT_TILES: {
  tab: "colours" | "text" | "fonts";
  label: string;
  has: (kit: Record<string, unknown> | undefined) => boolean;
}[] = [
  { tab: "colours", label: "Colors", has: (k) => Object.keys(Object(k?.color)).length > 0 },
  { tab: "text", label: "Text styles", has: (k) => Object.keys(Object(k?.text)).length > 0 },
  { tab: "fonts", label: "Fonts", has: (k) => Object.keys(Object(k?.font)).length > 0 },
];

/** A tab's count, or nothing when zero. */
export function countBadge(n: number | undefined, tone: Tone = "neutral"): ReactNode {
  return n ? <Badge tone={tone}>{n}</Badge> : undefined;
}

/**
 * Content browser (doc 05): double-click opens in Scene view (a kit piece opens the kit's
 * tokens and slices); drag an actor or kit piece onto the canvas.
 */
export function ContentBrowser({
  tab,
  query,
  current,
  onOpen,
  onOpenKit,
}: {
  tab: ContentTab;
  query: string;
  /** The ref open in the Scene view: its tile shows selected. */
  current?: string | undefined;
  onOpen: (ref: string) => void;
  onOpenKit: (start?: KitStart) => void;
}) {
  return (
    <ItemBrowser tab={tab} query={query} current={current} onOpen={onOpen} onOpenKit={onOpenKit} />
  );
}

function ItemBrowser({
  tab,
  query,
  current,
  onOpen,
  onOpenKit,
}: {
  tab: ContentTab;
  query: string;
  current?: string | undefined;
  onOpen: (ref: string) => void;
  onOpenKit: (start?: KitStart) => void;
}) {
  const content = useContent();
  const project = useProject();
  // The tile clicked last (one click selects, a double-click opens); else the open item.
  const [picked, setPicked] = useState<string | null>(null);
  const chosen = picked ?? current;
  const setDragging = usePlay((s) => s.setDragging);
  // Every item of the tab, and the folder each sits in below the folder they all share.
  const all = useMemo(
    () => (content ?? []).filter((i) => KINDS[tab].includes(i.kind) && inPlay(i)),
    [content, tab],
  );
  const dirs = useMemo(() => relativeDirs(all, (i) => i.path), [all]);
  const dirOf = (i: ItemSummary) => dirs.get(i) ?? [];
  // A screen file that names its Scenario (`see`) shows a play mark.
  const allScenarios = useScenarios();
  // The open folder, per tab. A search looks in every folder. Kits › Slices is the kit's own.
  const wanted = usePlay((s) => s.folders[tab]) ?? [];
  const slices = useKitSlices();
  const inSlices = tab === "kits" && wanted[0] === SLICES && slices.length > 0;
  const at = inSlices || folderExists(all, dirOf, wanted) ? wanted : [];
  const go = (next: string[]) => usePlay.getState().setFolder(tab, next);
  const atKey = at.join("/");
  const view = useMemo(() => {
    const q = query.toLowerCase();
    if (q) return { folders: [], items: all.filter((i) => i.id.includes(q)) };
    const here = atKey ? atKey.split("/") : [];
    const files = openFolder(all, (i) => dirs.get(i) ?? [], here);
    const counts = new Map(files.folders.map((f) => [f.name, f.count]));
    return {
      folders: [...counts]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      items: files.items,
    };
  }, [all, dirs, query, atKey]);
  const list = view.items;
  const top = at.length === 0 && !query;
  const device = project?.devices[0];
  // Scenes and actors: real renders of their stage modes, made in the background.
  const thumbs = useThumbs();
  const stageKind = tab === "scenes" ? "scene" : tab === "actors" ? "actor" : null;
  // `fit` is the tiles' state name (thumbs.rs `STAGE_STATE`): actors cut out and cropped.
  const stageKey = (id: string) =>
    stageKind && device ? `${stageKind}~${id}@cut.${device.id}` : "";
  // Only tiles scrolled into view (once seen, they stay asked for) are drawn.
  const grid = useRef<HTMLDivElement>(null);
  const seen = useSeen(grid, list);
  const missing = stageKind
    ? list
        .filter((i) => seen.has(i.ref) && thumbs && !thumbs.shots[stageKey(i.id)])
        .map((i) => `${stageKind}~${i.id}`)
    : [];
  const missingKey = missing.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per missing set
  useEffect(() => {
    if (!project || !device || !thumbs?.live || thumbs.rendering || !missingKey) return;
    void rpc("ui.thumbs.render", {
      project: project.id,
      layouts: missingKey.split(","),
      devices: [device.id],
    }).catch(() => {});
  }, [missingKey, thumbs?.live, thumbs?.rendering, project?.id, device?.id]);
  // Screens: their first state's render, else a preview from the same layout engine.
  const screens = useMemo(() => (tab === "screens" ? list : []), [tab, list]);
  const tiles = useTileData(screens);
  const lint = useChecks()?.layouts;
  const errors = (id: string) =>
    lint?.find((l) => l.id === id)?.issues.filter((i) => i.severity === "error").length ?? 0;
  const draggable = tab === "actors" || tab === "kits";
  const Icon = { scenes: Clapperboard, actors: Box, screens: LayoutTemplate, kits: Puzzle }[tab];
  // Kits lead with the kit's own parts: colours, text styles, fonts, then the Slices folder.
  const kit = useKit() as Record<string, unknown> | undefined;
  const kitTiles = tab === "kits" && top ? KIT_TILES.filter((t) => t.has(kit)) : [];
  const slicesTile = tab === "kits" && top && slices.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {query ? null : (
        <FolderPath
          root={{ scenes: "Scenes", actors: "Actors", screens: "Screens", kits: "Kits" }[tab]}
          at={at}
          onGo={go}
        />
      )}
      <div ref={grid} className="min-h-0 flex-1 overflow-auto p-3">
        {inSlices && !query ? (
          <SliceShelf
            at={at.slice(1)}
            onGo={(next) => go([SLICES, ...next])}
            onOpen={(slice) => onOpenKit({ slice })}
          />
        ) : list.length === 0 &&
          view.folders.length === 0 &&
          kitTiles.length === 0 &&
          !slicesTile ? (
          <EmptyState compact art="compass" title={`No ${tab} yet`}>
            Ask the dock to make one.
          </EmptyState>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(var(--tile,132px),1fr))] gap-3">
            {view.folders.map((f) => (
              <FolderTile key={f.name} folder={f} large onOpen={() => go([...at, f.name])} />
            ))}
            {slicesTile ? (
              <FolderTile
                folder={{ name: SLICES, count: slices.length }}
                large
                onOpen={() => go([SLICES])}
              />
            ) : null}
            {kitTiles.map((t) => (
              <KitTile key={t.tab} tab={t.tab} label={t.label} kit={kit} onOpen={onOpenKit} />
            ))}
            {list.map((i) => (
              <button
                key={i.ref}
                type="button"
                data-tile={i.ref}
                draggable
                onDragStart={(e) => {
                  setRef(e.dataTransfer, i.ref, i.title ?? i.id);
                  if (!draggable) return;
                  const actor = tab === "kits" ? `kit/${i.id}` : i.id;
                  e.dataTransfer.setData("application/x-mosim-actor", actor);
                  setDragging(actor);
                }}
                onDragEnd={() => {
                  if (draggable) setDragging(null);
                }}
                onClick={() => setPicked(i.ref)}
                onDoubleClick={() => (tab === "kits" ? onOpenKit() : onOpen(i.ref))}
                title={`${i.ref}${i.see ? ` · Scenario ${i.see}` : ""} · ${i.uses} uses${draggable ? " · drag onto the canvas" : ""} · double-click to open`}
                aria-pressed={chosen === i.ref}
                className={cn(
                  "group flex w-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left transition-colors hover:border-line-2 hover:bg-surface-2 focus-visible:outline-1 focus-visible:outline-accent",
                  chosen === i.ref &&
                    "border-accent/60 bg-selected outline-1 outline-accent hover:border-accent/60 hover:bg-selected-2",
                )}
              >
                <div className="dot-grid relative aspect-[4/3] w-full overflow-hidden border-b border-line bg-bg">
                  <TileMedia item={i} device={device} tiles={tiles} icon={Icon} />
                  {tab === "screens" && errors(i.id) > 0 ? (
                    <Badge tone="bad" className="absolute top-1.5 right-1.5">
                      {errors(i.id)}
                    </Badge>
                  ) : null}
                  {tab === "screens" && i.see && allScenarios.some((s) => s.id === i.see) ? (
                    <span
                      title={`Screen file and Scenario "${i.see}" (See it in the game)`}
                      className="absolute bottom-1.5 left-1.5 grid size-5 place-items-center rounded-full border border-line-2 bg-surface/90 text-muted"
                    >
                      <Play className="size-3" aria-label="Has a Scenario" />
                    </span>
                  ) : null}
                </div>
                <div className="relative z-10 flex min-w-0 items-center gap-1.5 bg-inherit px-2.5 py-2">
                  <Icon className="size-3.5 shrink-0 text-faint" />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-xs text-muted group-hover:text-fg",
                      chosen === i.ref && "text-fg",
                    )}
                  >
                    {i.title ?? i.id}
                  </span>
                  {i.uses > 0 ? (
                    <span className="shrink-0 text-2xs text-faint tabular-nums">{i.uses}×</span>
                  ) : null}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Kits › Slices: the kit's slices, in their folders. */
const SLICES = "Slices";

/** One of the kit's parts as a tile (a colour row, sample text); double-click opens it. */
function KitTile({
  tab,
  label,
  kit,
  onOpen,
}: {
  tab: "colours" | "text" | "fonts";
  label: string;
  kit: Record<string, unknown> | undefined;
  onOpen: (start?: KitStart) => void;
}) {
  const colors = Object.values(Object(kit?.color) as Record<string, unknown>)
    .filter((c): c is string => typeof c === "string" && /^#([0-9a-f]{3,8})$/i.test(c))
    .slice(0, 12);
  const font = Object.values(Object(kit?.font) as Record<string, unknown>).find(
    (f): f is string => typeof f === "string",
  );
  return (
    <button
      type="button"
      onDoubleClick={() => onOpen({ tab })}
      onKeyDown={(e) => {
        if (e.key === "Enter") onOpen({ tab });
      }}
      title={`${label} · double-click to open`}
      className="group flex w-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left transition-colors hover:border-line-2 hover:bg-surface-2 focus-visible:outline-1 focus-visible:outline-accent"
    >
      <div className="grid aspect-[4/3] w-full place-items-center border-b border-line bg-bg p-3">
        {tab === "colours" ? (
          <div className="grid grid-cols-4 gap-1.5">
            {colors.map((c) => (
              <span
                key={c}
                className="size-5 rounded-full border border-line-2"
                style={{ background: c }}
              />
            ))}
          </div>
        ) : (
          <span
            className="text-3xl text-muted"
            style={tab === "fonts" ? { fontFamily: fontStack(font, "var(--font-ui)") } : undefined}
          >
            Aa
          </span>
        )}
      </div>
      <div className="flex min-w-0 items-center gap-1.5 px-2.5 py-2">
        <Palette className="size-3.5 shrink-0 text-faint" />
        <span className="min-w-0 flex-1 truncate text-xs text-muted group-hover:text-fg">
          {label}
        </span>
      </div>
    </button>
  );
}

/** The refs of `data-tile` children of `root` that have come into view (with a row of lead). */
function useSeen(root: RefObject<HTMLElement | null>, list: readonly ItemSummary[]) {
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    const el = root.current;
    if (!el || list.length === 0) return;
    const io = new IntersectionObserver(
      (entries) => {
        const shown = entries
          .filter((e) => e.isIntersecting)
          .map((e) => (e.target as HTMLElement).dataset.tile)
          .filter((r): r is string => !!r);
        if (shown.length === 0) return;
        setSeen((prev) => (shown.every((r) => prev.has(r)) ? prev : new Set([...prev, ...shown])));
      },
      { root: el, rootMargin: "200px 0px" },
    );
    for (const t of el.querySelectorAll<HTMLElement>("[data-tile]")) io.observe(t);
    return () => io.disconnect();
  }, [root, list]);
  return seen;
}

const KIND_ICON: Record<string, typeof Box> = {
  scene: Clapperboard,
  actor: Box,
  ui: LayoutTemplate,
  component: Puzzle,
};

/**
 * A content tile's picture: a screen's render (else its schematic preview), a scene's or actor's
 * stage render, else the kind's icon.
 */
function TileMedia({
  item,
  device,
  tiles,
  icon: Icon,
}: {
  item: ItemSummary;
  device: Device | undefined;
  tiles: TileData;
  icon: typeof Box;
}) {
  const project = useProject();
  const thumbs = useThumbs();
  const stage =
    (item.kind === "scene" || item.kind === "actor") && device
      ? `${item.kind}~${item.id}@cut.${device.id}`
      : null;
  const at = stage ? thumbs?.shots[stage] : undefined;
  return (
    <div className="absolute inset-0 grid place-items-center overflow-hidden">
      {item.kind === "ui" && device ? (
        <TileImage
          id={item.id}
          state={item.states[0] ?? "default"}
          device={device}
          data={tiles}
          height={60}
          fill
        />
      ) : stage && project && thumbs && at !== undefined ? (
        <img
          src={`${fileUrl(project.id, `${thumbs.dir}/${stage}.png`)}${fileUrl(project.id, "x").includes("?") ? "&" : "?"}t=${at}`}
          alt={item.id}
          className="absolute inset-0 size-full object-contain p-2"
          draggable={false}
        />
      ) : (
        <Icon className="size-7 text-faint" />
      )}
    </div>
  );
}

/** Content items as the Content panel's tiles; a click opens one (`ui:shop`, `actor:hero`). */
export function RefTiles({ refs, onOpen }: { refs: string[]; onOpen: (ref: string) => void }) {
  const content = useContent();
  const project = useProject();
  const device = project?.devices[0];
  const items = useMemo(() => (content ?? []).filter((i) => refs.includes(i.ref)), [content, refs]);
  const screens = useMemo(() => items.filter((i) => i.kind === "ui"), [items]);
  const tiles = useTileData(screens);
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2">
      {items.map((i) => {
        const Icon = KIND_ICON[i.kind] ?? Box;
        return (
          <button
            key={i.ref}
            type="button"
            {...dragRef(i.ref, i.title ?? i.id)}
            onClick={() => onOpen(i.ref)}
            title={`Open ${i.title ?? i.id}`}
            className="group flex w-full flex-col overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left transition-colors hover:border-line-2 hover:bg-surface-3 focus-visible:outline-1 focus-visible:outline-accent"
          >
            <div className="dot-grid relative aspect-[4/3] w-full overflow-hidden border-b border-line bg-bg">
              <TileMedia item={i} device={device} tiles={tiles} icon={Icon} />
            </div>
            <div className="relative z-10 flex min-w-0 items-center gap-1.5 bg-inherit px-2 py-1.5">
              <Icon className="size-3.5 shrink-0 text-faint" />
              <span className="min-w-0 flex-1 truncate text-xs text-muted group-hover:text-fg">
                {i.title ?? i.id}
              </span>
            </div>
          </button>
        );
      })}
    </div>
  );
}

type Level = "all" | "error" | "warn" | "info";

/** One console row: a line, and how many times it repeated in a row. */
interface Folded {
  log: LinkLog;
  times: number;
}

/** Repeats in a row fold into one line with a count (×3). */
function fold(logs: readonly LinkLog[]): Folded[] {
  const out: Folded[] = [];
  for (const l of logs) {
    const last = out.at(-1);
    if (last && last.log.level === l.level && last.log.message === l.message) {
      last.times += 1;
      last.log = l;
    } else out.push({ log: l, times: 1 });
  }
  return out;
}

/** The game's file and line a log came from: the first stack frame in the game's own code. */
export function sourceOf(stack: string | undefined): string | undefined {
  if (!stack) return undefined;
  for (const m of stack.matchAll(
    /(?:https?:\/\/[^/\s]+)?\/((?:src|game|scenes)\/[^\s?):]+)(?:\?[^\s:)]*)?:(\d+)/g,
  )) {
    if (!m[1]?.includes("node_modules")) return `${m[1]}:${m[2]}`;
  }
  return undefined;
}

/** "02:13.774": minutes, seconds and ms of a log time. */
function clock(at: number): string {
  const d = new Date(at);
  const p = (n: number, w = 2) => String(n).padStart(w, "0");
  return `${p(d.getMinutes())}:${p(d.getSeconds())}.${p(d.getMilliseconds(), 3)}`;
}

/**
 * Game console (doc 05, doc 28 R2): a level filter, a text filter, repeats folded (×3), where
 * each line came from, and "Explain & fix" on errors (the dock's normal job, with the stack).
 */
export function Console({
  session,
  onClear,
}: {
  session: Session | undefined;
  onClear: () => void;
}) {
  const setDraft = useDock((s) => s.setDraft);
  const toggleDock = useApp((s) => s.toggleDock);
  const [level, setLevel] = useState<Level>("all");
  const [query, setQuery] = useState("");
  const all = session?.logs ?? [];
  const count = (l: Level) =>
    all.filter((x) => (l === "info" ? x.level === "info" || x.level === "log" : x.level === l))
      .length;
  const rows = useMemo(
    () =>
      fold(
        all.filter(
          (l) =>
            (level === "all" ||
              (level === "info" ? l.level === "info" || l.level === "log" : l.level === level)) &&
            (!query || l.message.toLowerCase().includes(query.toLowerCase())),
        ),
      ),
    [all, level, query],
  );
  if (!session) {
    return (
      <EmptyState compact art="compass" title="No game connected">
        <span className="grid justify-items-center gap-2">
          Press Play to see the game's console.
          <DevServer />
        </span>
      </EmptyState>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-line px-3 py-1">
        <Segmented
          size="sm"
          label="Level"
          value={level}
          onChange={setLevel}
          options={[
            { value: "all", label: "All" },
            {
              value: "error",
              label: (
                <>
                  <Dot tone="bad" /> {count("error")}
                </>
              ),
              hint: "Errors",
            },
            {
              value: "warn",
              label: (
                <>
                  <Dot tone="warn" /> {count("warn")}
                </>
              ),
              hint: "Warnings",
            },
            { value: "info", label: "Info" },
          ]}
        />
        <SearchInput
          value={query}
          onChange={setQuery}
          placeholder="Filter"
          className="ml-auto w-44"
        />
        <IconButton size="sm" icon={Trash2} label="Clear" onClick={onClear} />
      </div>
      {rows.length === 0 ? (
        <p className="px-3 py-2 text-xs text-faint">Nothing logged yet.</p>
      ) : (
        <VirtualList
          className="min-h-0 flex-1"
          items={rows}
          rowHeight={24}
          followEnd
          getKey={(r, i) => `${r.log.at}-${i}`}
          render={({ log: l, times }) => {
            const from = sourceOf(l.stack);
            return (
              <div
                className={cn(
                  "grid h-6 grid-cols-[70px_16px_minmax(0,1fr)_auto] items-center gap-2 border-b border-line px-3 font-mono text-2xs text-muted",
                  l.level === "error" && "bg-bad/6 text-fg",
                  l.level === "warn" && "bg-warn/5",
                )}
                title={l.stack ?? l.message}
              >
                <span className="text-faint">{clock(l.at)}</span>
                <span>
                  {l.level === "error" ? (
                    <CircleX className="size-3 text-bad" />
                  ) : l.level === "warn" ? (
                    <AlertTriangle className="size-3 text-warn" />
                  ) : null}
                </span>
                <span className="flex min-w-0 items-center gap-2">
                  <span className="selectable truncate">{l.message}</span>
                  {times > 1 ? <Badge className="h-4">×{times}</Badge> : null}
                  {l.level === "error" ? (
                    <Button
                      size="sm"
                      variant="iris"
                      icon={Sparkles}
                      className="h-[18px] shrink-0 px-1.5 font-sans"
                      onClick={() => {
                        setDraft(
                          `Explain and fix this error from the game${times > 1 ? ` (it happened ${times} times in a row)` : ""}:\n${l.message}${l.stack ? `\n${l.stack}` : ""}`,
                        );
                        toggleDock(true);
                      }}
                    >
                      Explain & fix
                    </Button>
                  ) : null}
                </span>
                <span className="selectable truncate text-faint" title={from}>
                  {from ?? ""}
                </span>
              </div>
            );
          }}
        />
      )}
    </div>
  );
}

/** Lint from the runtime's layout engine for what's open, plus a jump to the node. */
export function LintList({
  issues,
  onSelect,
}: {
  issues: LintIssue[];
  onSelect: (node: string) => void;
}) {
  if (issues.length === 0)
    return <p className="px-3 py-2 text-xs text-faint">No layout problems in this view.</p>;
  return (
    <div className="min-h-0 flex-1 overflow-auto">
      {issues.map((i) => (
        <button
          key={`${i.node}-${i.code}`}
          type="button"
          onClick={() => onSelect(i.node)}
          className="flex w-full items-center gap-2 border-b border-line px-3 py-1 text-left text-xs hover:bg-surface-2"
        >
          <Badge tone={i.severity === "error" ? "bad" : "warn"}>{i.code}</Badge>
          <span className="truncate font-mono text-2xs text-muted">
            {i.node.replace(/^ui:/, "")}
          </span>
          <span className="truncate text-fg">{i.message}</span>
        </button>
      ))}
    </div>
  );
}
