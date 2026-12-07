import type { JsonObject } from "@mosim/runtime";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useAnim, useCharacters, useItems, useProject, useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import type { CharacterEntry } from "@/generated/CharacterEntry";
import type { ReferenceRig } from "@/generated/ReferenceRig";
import {
  AreaBar,
  AreaHeader,
  Badge,
  Button,
  ContextMenu,
  confirmDelete,
  Dialog,
  EmptyState,
  Field,
  IconButton,
  Input,
  type MenuItem,
  Meta,
  NumberField,
  Row,
  SearchInput,
  Section,
  Segmented,
  Select,
  Skeleton,
  Slider,
  Switch,
  Textarea,
  TileZoom,
  VirtualList,
} from "@/kit";
import {
  Box,
  Clapperboard,
  ExternalLink,
  FlipHorizontal,
  Layers,
  Pause,
  Play,
  Plus,
  Trash2,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { cn, plural } from "@/lib/utils";
import { NewDot, useNewIds } from "@/news";
import { useApp } from "@/stores/app";
import { fileItems } from "../shared/AssetMenu";
import { MadeInCode } from "../shared/MadeInCode";
import { OpenTabs } from "../shared/OpenTabs";
import {
  MadeFor,
  RequestsLabel,
  RequestsOnly,
  TaskAsksStrip,
  useAskBack,
  useOpenRequest,
} from "../shared/TaskAsks";
import { Usages } from "../shared/Usages";
import { DeleteDialog } from "./DeleteDialog";
import { DEMOS, DemoShowcase, DemosGallery } from "./demos/Demos";
import { ImportedRigDetail } from "./imported/ImportedRigDetail";
import {
  type Clip,
  type ClipEvent,
  clipLength,
  clipsOf,
  GROUPS,
  type Group,
  groupOf,
  withClip,
} from "./model";
import { RigDetail } from "./RigDetail";
import { ReferenceThumb } from "./reference/ReferenceThumb";
import { ReferenceView } from "./reference/ReferenceView";
import { useLibrary } from "./rig/assets";
import { Sheet2D } from "./Sheet2D";
import { tabKey, useAnimTabs } from "./tabs";
import { RigThumb } from "./thumb";
import { type LightPreset, Viewer3D } from "./Viewer3D";

const BACKGROUNDS = ["", "#1b1d22", "#7c8696", "#f2efe8", "#2e5c3a"];

/** Route segment for reference rigs (`#/characters/_ref/<source>/<rig>`); never a character id. */
const REF = "_ref";

function RigSummary({ id }: { id: string }) {
  const anim = useAnim(id);
  if (!anim) return <>…</>;
  const body = anim.body as { pieces?: unknown[] } | null;
  return (
    <>
      {plural(body?.pieces?.length ?? 0, "piece")} · {plural(anim.moves.length, "move")}
      {anim.moves.length ? ` · ${anim.moves.map((m) => m.name).join(", ")}` : ""}
    </>
  );
}

/** The URL of a character's source file (2D in the images folder, 3D in the models folder). */
function useSourceUrl(entry: CharacterEntry | undefined): string | null {
  const projectId = useProjectId();
  const project = useProject();
  const data = entry?.data as JsonObject | null | undefined;
  const source = typeof data?.source === "string" ? data.source : null;
  if (!projectId || !project || !source) return null;
  const dir = data?.dim === "3d" ? project.config.assets.models : project.config.assets.images;
  return fileUrl(projectId, `${dir}/${source}`);
}

/** A list page tab: every group, then study rigs and demos. */
type Shelf = Group | "all" | "reference" | "demos";

/** The list tab last shown, so coming back from a character returns to it (not All). */
let lastShelf: Exclude<Shelf, "demos"> = "all";

/** Tiles per row of the list pages for the bar's tile size (260 gives the demos gallery's 4). */
function colsFor(tile: number): number {
  return Math.max(2, Math.floor(1104 / tile));
}

/** A bar tab's label with its count. */
function tabCount(label: string, n: number | undefined) {
  return (
    <>
      {label}
      {n ? <span className="text-faint tabular-nums">{n}</span> : null}
    </>
  );
}

/**
 * Everything that moves: rigs (doc 19), 2D sheets and 3D models with their clips (doc 08), grouped
 * by `use` (characters, props, UI, FX). The list has a tab per group, the reference rigs
 * and the demos.
 */
export default function CharactersArea() {
  const characters = useCharacters();
  const path = useApp((s) => s.route.path);
  const params = useApp((s) => s.route.params);
  const navigate = useApp((s) => s.navigate);
  const id = path[0];
  const current = characters?.find((c) => c.id === id);
  const [creating, setCreating] = useState<Group | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const projectId = useProjectId();
  const references = useRpc("anim.references", projectId ? { project: projectId } : null);
  const reference =
    id === REF
      ? references.data?.find((r) => r.source === path[1] && r.name === path[2])
      : undefined;
  const inDemos = id === DEMOS;
  const demoId = inDemos ? path[1] : undefined;
  const refs = references.data ?? [];
  const onList = id === undefined || (inDemos && !demoId);
  const [query, setQuery] = useState("");
  const [tile, setTile] = useState(260);
  const tabParam = params.tab;
  const request = useOpenRequest("characters", "figure");
  const onlyRequests = id === undefined && tabParam === "requests";
  const shelf: Shelf = inDemos
    ? "demos"
    : tabParam === "reference" && (refs.length || references.isPending)
      ? "reference"
      : GROUPS.some((g) => g.id === tabParam)
        ? (tabParam as Group)
        : "all";
  // New starts in the open group (a character from All, Reference and Demos).
  const newGroup: Group = GROUPS.some((g) => g.id === shelf) ? (shelf as Group) : "character";
  const counts = new Map<Group, number>();
  for (const c of characters ?? []) {
    const g = groupOf(c.data as JsonObject | null);
    counts.set(g, (counts.get(g) ?? 0) + 1);
  }
  if (id === undefined) lastShelf = shelf === "demos" ? "all" : shelf;
  // A reference rig always belongs to the Reference tab; a character to the tab it was opened from.
  const backTo: Exclude<Shelf, "demos"> = reference ? "reference" : lastShelf;
  const toList = (to: Exclude<Shelf, "demos">) =>
    navigate("characters", [], to === "all" ? {} : { tab: to });
  const askBack = useAskBack();
  // A rig brings its own bar (Back, the picker, its tabs, transport), in place of both of these.
  const rig = (current?.data as JsonObject | null | undefined)?.dim === "rig";
  // Up from a character, reference rig or demo to the list it was opened from.
  const leave = () => (inDemos ? navigate("characters", [DEMOS]) : toList(backTo));
  const openKey = tabKey(path, REF, DEMOS);
  const tabs = useAnimTabs((s) => (projectId ? s.open[projectId] : undefined)) ?? [];
  // What's opened gets its tab, which remembers the view it's on.
  const pathKey = path.join("/");
  useEffect(() => {
    if (projectId && openKey)
      useAnimTabs.getState().add(projectId, { key: openKey, path: pathKey.split("/") });
  }, [projectId, openKey, pathKey]);
  // A deleted character's tab goes with it.
  useEffect(() => {
    if (!projectId || !characters) return;
    for (const t of useAnimTabs.getState().open[projectId] ?? []) {
      if (
        !t.key.startsWith(`${REF}/`) &&
        !t.key.startsWith(`${DEMOS}/`) &&
        !characters.some((c) => c.id === t.key)
      )
        useAnimTabs.getState().remove(projectId, t.key);
    }
  }, [projectId, characters]);
  const tabLabel = (key: string) => {
    if (key.startsWith(`${REF}/`)) return key.split("/").slice(1).join(" / ");
    if (key.startsWith(`${DEMOS}/`)) return key.slice(DEMOS.length + 1);
    const c = characters?.find((e) => e.id === key);
    const name = (c?.data as JsonObject | null | undefined)?.name;
    return typeof name === "string" && name ? name : key;
  };
  const closeTab = (key: string) => {
    if (!projectId) return;
    const i = tabs.findIndex((t) => t.key === key);
    useAnimTabs.getState().remove(projectId, key);
    if (key !== openKey) return;
    const next = tabs[i + 1] ?? tabs[i - 1];
    if (next && next.key !== key) navigate("characters", next.path);
    else toList(lastShelf);
  };

  return (
    <>
      <AreaHeader
        tabs={
          <OpenTabs
            label="Open animations"
            home={openKey === undefined}
            onHome={() => toList(lastShelf)}
            tabs={tabs.map((t) => ({
              key: t.key,
              label: tabLabel(t.key),
              title: t.key,
              icon: t.key.startsWith(`${REF}/`)
                ? Box
                : t.key.startsWith(`${DEMOS}/`)
                  ? Play
                  : Clapperboard,
              on: t.key === openKey,
              onClick: () => navigate("characters", t.path),
              onClose: () => closeTab(t.key),
            }))}
          />
        }
        actions={
          reference ? (
            <Badge tone="warn">study only</Badge>
          ) : current && !rig ? (
            <span className="flex items-center gap-2">
              <GroupSelect entry={current} />
              <IconButton
                size="sm"
                icon={Trash2}
                label={`Delete ${current.id}`}
                onClick={() => setDeleting(current.id)}
              />
            </span>
          ) : undefined
        }
      />
      {rig ? null : (
        <AreaBar
          onBack={askBack ?? (onList ? undefined : leave)}
          search={
            <SearchInput
              value={query}
              onChange={(q) => {
                setQuery(q);
                if (!onList) leave();
              }}
              placeholder={
                onlyRequests
                  ? "Find requests"
                  : inDemos
                    ? "Find demos"
                    : shelf === "reference"
                      ? "Find rigs"
                      : "Find by name or id"
              }
              className="w-56"
            />
          }
          tabs={
            <Segmented<Shelf | "requests">
              size="sm"
              label="Show"
              value={onlyRequests ? "requests" : current || reference ? backTo : shelf}
              onChange={(t) =>
                t === "demos"
                  ? navigate("characters", [DEMOS])
                  : navigate("characters", [], t === "all" ? {} : { tab: t })
              }
              options={[
                { value: "all", label: tabCount("All", characters?.length) },
                ...GROUPS.map((g) => ({
                  value: g.id,
                  label: tabCount(g.label, counts.get(g.id)),
                })),
                ...(refs.length
                  ? [{ value: "reference" as const, label: tabCount("Reference", refs.length) }]
                  : []),
                { value: "demos", label: "Demos" },
                { value: "requests", label: <RequestsLabel area="characters" /> },
              ]}
            />
          }
          zoom={
            !onList || request || onlyRequests || inDemos ? null : (
              <TileZoom value={tile} onChange={setTile} />
            )
          }
          actions={
            <Button size="sm" variant="primary" icon={Plus} onClick={() => setCreating(newGroup)}>
              New animation
            </Button>
          }
        />
      )}
      {rig ? null : (
        <MadeInCode
          code="outside.characters"
          noun="animated characters"
          ask={(at) =>
            `Move the animation clips made in code (${at}) into Mosim characters in .mosim/characters/<id>/ (sprite sheets and glTF with mosim-characters, rigs with mosim-animation) and play them through their nodes.`
          }
        />
      )}
      {request ? (
        request
      ) : onlyRequests ? (
        <RequestsOnly area="characters" art="figure" query={query} />
      ) : inDemos ? (
        demoId ? (
          <DemoShowcase key={demoId} id={demoId} />
        ) : (
          <DemosGallery query={query} />
        )
      ) : !characters ? (
        <Skeleton lines={6} className="p-8" />
      ) : reference ? (
        <ReferenceView reference={reference} />
      ) : current ? (
        <>
          <TaskAsksStrip area="characters" mention={`character:${current.id}`} />
          {(current.data as JsonObject | null)?.dim === "rig" ? (
            <RigDetail key={current.id} entry={current} />
          ) : (current.data as JsonObject | null)?.dim === "rig-import" ? (
            <ImportedRigDetail key={current.id} entry={current} />
          ) : (
            <CharacterDetail key={current.id} entry={current} />
          )}
        </>
      ) : (
        <Library
          key={shelf}
          shelf={shelf === "demos" ? "all" : shelf}
          query={query}
          cols={colsFor(tile)}
          characters={characters}
          references={refs}
          onNew={setCreating}
          onDelete={setDeleting}
        />
      )}
      <NewCharacterDialog
        open={creating !== null}
        group={creating ?? "character"}
        onClose={() => setCreating(null)}
        onCreated={(cid) => {
          setCreating(null);
          navigate("characters", cid.split("/"));
        }}
      />
      {deleting ? (
        <DeleteDialog
          id={deleting}
          open
          onClose={() => setDeleting(null)}
          onDelete={async () => {
            if (!projectId) return;
            await rpc("character.delete", { project: projectId, id: deleting });
            if (id === deleting) toList(lastShelf);
          }}
        />
      ) : null}
    </>
  );
}

type LibraryRow =
  | { kind: "heading"; group: (typeof GROUPS)[number]; count: number }
  | { kind: "tiles"; key: string; items: CharacterEntry[] }
  | { kind: "refs"; key: string; items: ReferenceRig[] }
  | { kind: "none" };

/** One list tab: its tiles (in sections on All). */
function Library({
  shelf,
  query,
  cols,
  characters,
  references,
  onNew,
  onDelete,
}: {
  shelf: Exclude<Shelf, "demos">;
  /** The bar's search. */
  query: string;
  /** Tiles per row, from the bar's zoom. */
  cols: number;
  characters: CharacterEntry[];
  references: ReferenceRig[];
  onNew: (group: Group) => void;
  onDelete: (id: string) => void;
}) {
  const navigate = useApp((s) => s.navigate);
  const group = GROUPS.find((g) => g.id === shelf);
  const q = query.trim().toLowerCase();
  const newIds = useNewIds("character");
  const rows = useMemo<LibraryRow[]>(() => {
    const out: LibraryRow[] = [];
    const matches = (text: string) => !q || text.toLowerCase().includes(q);
    const chunk = (items: CharacterEntry[], key: string) => {
      for (let i = 0; i < items.length; i += cols)
        out.push({ kind: "tiles", key: `${key}:${i}`, items: items.slice(i, i + cols) });
    };
    if (shelf === "reference") {
      const shown = references.filter((r) => matches(`${r.source} ${r.name}`));
      for (let i = 0; i < shown.length; i += cols)
        out.push({ kind: "refs", key: `refs:${i}`, items: shown.slice(i, i + cols) });
    } else {
      const shown = characters.filter((c) =>
        matches(`${c.id} ${String((c.data as JsonObject | null)?.name ?? "")}`),
      );
      for (const g of GROUPS) {
        if (group && g.id !== group.id) continue;
        // What's new this visit comes first in its group.
        const items = shown
          .filter((c) => groupOf(c.data as JsonObject | null) === g.id)
          .sort((a, b) => Number(newIds.has(b.id)) - Number(newIds.has(a.id)));
        if (!items.length) continue;
        if (!group) out.push({ kind: "heading", group: g, count: items.length });
        chunk(items, g.id);
      }
    }
    if (out.length === 0) out.push({ kind: "none" });
    return out;
  }, [shelf, group, characters, references, q, cols, newIds]);
  return (
    <VirtualList
      items={rows}
      rowHeight={260}
      className="pt-3"
      remember={`characters:${shelf}:${q}`}
      // Only the rows on screen and two either side are mounted: tiles off screen drop their
      // previews, so thousands of entries cost what one screen does.
      overscan={2}
      getKey={(row) =>
        row.kind === "tiles" || row.kind === "refs"
          ? row.key
          : row.kind === "heading"
            ? `heading:${row.group.id}`
            : row.kind
      }
      render={(row) => (
        <div className="mx-auto max-w-6xl px-6 pb-4">
          {row.kind === "heading" ? (
            <div className="flex items-center gap-2 border-b border-line pt-3 pb-2">
              <h2 className="text-sm font-semibold text-fg">{row.group.label}</h2>
              <span className="text-sm text-faint">{row.count}</span>
              <span className="truncate text-xs text-muted">{row.group.about}</span>
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto"
                onClick={() => navigate("characters", [], { tab: row.group.id })}
              >
                See all
              </Button>
            </div>
          ) : row.kind === "tiles" ? (
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
              {row.items.map((c) => (
                <CharacterCard
                  key={c.id}
                  entry={c}
                  onOpen={() => navigate("characters", [c.id])}
                  onDelete={() => onDelete(c.id)}
                />
              ))}
            </div>
          ) : row.kind === "refs" ? (
            <div className="grid gap-3" style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
              {row.items.map((r) => (
                <ReferenceTile key={`${r.source}/${r.name}`} rig={r} />
              ))}
            </div>
          ) : q ? (
            <EmptyState art="figure" title="Nothing matches" compact>
              Nothing here is called "{query}". Clear the filter or try part of an id.
            </EmptyState>
          ) : group ? (
            <EmptyState
              art="figure"
              title={`No ${group.label.toLowerCase()} yet`}
              action={
                <span className="flex gap-2">
                  <Button variant="primary" icon={Plus} onClick={() => onNew(group.id)}>
                    New {GROUP_NOUN[group.id]}
                  </Button>
                  <Button icon={Clapperboard} onClick={() => navigate("characters", [DEMOS])}>
                    See the demos
                  </Button>
                </span>
              }
            >
              Rig one from layered parts, or add a sprite sheet or a 3D model. Or move something you
              have here from its page (the group menu at the top).
            </EmptyState>
          ) : (
            <EmptyState
              art="figure"
              title="Nothing animated yet"
              action={
                <span className="flex gap-2">
                  <Button variant="primary" icon={Plus} onClick={() => onNew("character")}>
                    New
                  </Button>
                  <Button icon={Clapperboard} onClick={() => navigate("characters", [DEMOS])}>
                    See the demos
                  </Button>
                </span>
              }
            >
              Rig a character, prop or UI piece from layered parts, or add a sprite sheet or a 3D
              model. Or watch a demo to see what Mosim's animation can do.
            </EmptyState>
          )}
        </div>
      )}
    />
  );
}

/** The singular for "New …" buttons. */
const GROUP_NOUN: Record<Group, string> = {
  character: "character",
  prop: "prop",
  ui: "UI piece",
  fx: "effect",
};

/** A reference rig: study only, opens the reference player. */
function ReferenceTile({ rig }: { rig: ReferenceRig }) {
  const navigate = useApp((s) => s.navigate);
  return (
    <button
      type="button"
      onClick={() => navigate("characters", [REF, rig.source, rig.name])}
      {...dragRef(`file:${rig.json.slice(0, rig.json.lastIndexOf("/"))}`, rig.name)}
      className="grid min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface text-left hover:border-accent"
    >
      <span className="relative grid h-44 place-items-center overflow-hidden border-b border-line bg-bg-2 dot-grid">
        <ReferenceThumb rig={rig} />
        <span className="absolute top-2 left-2">
          <Badge tone="warn">study only</Badge>
        </span>
      </span>
      <span className="grid gap-0.5 p-3">
        <span className="truncate font-mono text-sm text-fg">{rig.name}</span>
        <span className="truncate text-xs text-muted">
          {rig.source} · Spine · {Math.round(rig.bytes / 1_000_000)} MB
        </span>
      </span>
    </button>
  );
}

/** Moves a character to another group (its `use`). */
function GroupSelect({ entry }: { entry: CharacterEntry }) {
  const projectId = useProjectId();
  const data = entry.data as JsonObject | null;
  if (!data) return null;
  return (
    <Select
      size="sm"
      label="Group"
      value={groupOf(data)}
      options={GROUPS.map((g) => ({ value: g.id, label: g.label, hint: g.about }))}
      onChange={async (use) => {
        if (!projectId) return;
        try {
          await rpc("character.save", { project: projectId, id: entry.id, data: { ...data, use } });
        } catch (e) {
          toast.error((e as Error).message);
        }
      }}
    />
  );
}

function CharacterCard({
  entry,
  onOpen,
  onDelete,
}: {
  entry: CharacterEntry;
  onOpen: () => void;
  onDelete: () => void;
}) {
  const data = (entry.data ?? {}) as JsonObject;
  const url = useSourceUrl(entry);
  const clips = clipsOf(data);
  const idle = clips.find((c) => c.name === "idle") ?? clips[0];
  const [t, setT] = useState(0);
  const is3d = data.dim === "3d";
  const isRig = data.dim === "rig";
  const isImportedRig = data.dim === "rig-import";
  const projectId = useProjectId();
  const frame = data.frame as { w: number; h: number } | undefined;
  const root = useProject()?.root;
  const menu: (MenuItem | "separator")[] = [
    { label: "Open", icon: ExternalLink, onSelect: onOpen },
    "separator",
    ...fileItems(root, entry.path.slice(0, entry.path.lastIndexOf("/"))),
    "separator",
    { label: "Delete", icon: Trash2, danger: true, onSelect: onDelete },
  ];
  return (
    <ContextMenu items={menu}>
      <div className="group relative grid min-w-0 overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface hover:border-accent">
        <button
          type="button"
          onClick={onOpen}
          {...dragRef(`character:${entry.id}`, String(data.name ?? entry.id))}
          className="relative grid h-44 place-items-center overflow-hidden border-b border-line bg-bg-2 dot-grid"
        >
          {isRig ? (
            <RigThumb id={entry.id} />
          ) : isImportedRig && projectId ? (
            <img
              src={fileUrl(projectId, `.mosim/characters/${entry.id}/thumb.png`)}
              alt=""
              loading="lazy"
              className="h-full w-full object-contain p-3"
            />
          ) : url && is3d ? (
            <Viewer3D
              url={url}
              clip={idle?.from ?? idle?.name}
              mini
              ground={false}
              className="h-full w-full"
            />
          ) : url && frame && idle ? (
            <Sheet2D
              src={url}
              frame={frame}
              clip={idle}
              fps={Number(data.fps) || 12}
              t={t}
              playing
              onTick={(dt) => setT((x) => x + dt)}
              className="h-32"
            />
          ) : (
            <Box className="size-7 text-faint" strokeWidth={1.4} />
          )}
          <span className="absolute top-2 left-2 flex gap-1">
            <Badge tone={is3d ? "info" : isRig || isImportedRig ? "accent" : "iris"}>
              {is3d ? "3D" : isRig || isImportedRig ? "Rig" : "2D"}
            </Badge>
            {data.demo ? <Badge tone="iris">Demo</Badge> : null}
            {entry.registered ? (
              entry.gameCopy === "edited" ? (
                <Badge tone="warn">changed in game</Badge>
              ) : entry.gameCopy === "behind" ? (
                <Badge tone="info">updating game</Badge>
              ) : (
                <Badge tone="ok">in game</Badge>
              )
            ) : null}
          </span>
          {entry.error ? (
            <span className="absolute bottom-2 left-2">
              <Badge tone="bad">invalid</Badge>
            </span>
          ) : null}
        </button>
        <span className="absolute top-1.5 right-1.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <IconButton size="sm" icon={Trash2} label={`Delete ${entry.id}`} onClick={onDelete} />
        </span>
        <button type="button" onClick={onOpen} className="grid min-w-0 gap-0.5 p-3 text-left">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="truncate text-sm font-medium text-fg">
              {String(data.name ?? entry.id)}
            </span>
            <NewDot kind="character" id={entry.id} />
          </span>
          <span className="truncate text-xs text-muted">
            {isRig ? (
              <RigSummary id={entry.id} />
            ) : isImportedRig ? (
              <>Demo copy · dress it, retime moves, tune hair and cloth</>
            ) : (
              <>
                {plural(clips.length, "clip")}
                {clips.length > 0 ? ` · ${clips.map((c) => c.name).join(", ")}` : ""}
              </>
            )}
          </span>
        </button>
        <MadeFor refName={`character:${entry.id}`} className="-mt-2 px-3 pb-2" />
      </div>
    </ContextMenu>
  );
}

function CharacterDetail({ entry }: { entry: CharacterEntry }) {
  const projectId = useProjectId();
  const select = useApp((s) => s.select);
  const url = useSourceUrl(entry);
  const data = (entry.data ?? {}) as JsonObject;
  const is3d = data.dim === "3d";
  const clips = clipsOf(data);
  const [clipIndex, setClipIndex] = useState(0);
  const clip = clips[clipIndex];
  const [playing, setPlaying] = useState(true);
  const [t, setT] = useState(0);
  const [rate, setRate] = useState("1");
  const [flip, setFlip] = useState(false);
  const [onion, setOnion] = useState(false);
  const [bg, setBg] = useState("");
  const [preset, setPreset] = useState<LightPreset>("studio");
  const [ground, setGround] = useState(true);
  const [fileClips, setFileClips] = useState<{ names: string[]; durations: number[] }>({
    names: [],
    durations: [],
  });
  const [loadError, setLoadError] = useState<string | null>(null);
  const fps = Number(data.fps) || 12;
  const frame = (data.frame as { w: number; h: number } | undefined) ?? { w: 64, h: 64 };

  useEffect(() => {
    select({
      ref: `character:${entry.id}`,
      label: String(data.name ?? entry.id),
      ...(clip ? { detail: `clip ${clip.name}` } : {}),
    });
  }, [entry.id, data.name, clip, select]);

  const save = async (next: JsonObject) => {
    if (!projectId) return;
    try {
      await rpc("character.save", { project: projectId, id: entry.id, data: next });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const saveClip = (next: Clip | null) => void save(withClip(data, clipIndex, next));

  const length = clip
    ? is3d
      ? (fileClips.durations[fileClips.names.indexOf(clip.from ?? clip.name)] ?? 1)
      : clipLength(clip, fps)
    : 1;
  const shownT = clip && clip.loop !== false ? t % Math.max(0.001, length) : Math.min(t, length);

  return (
    <div className="flex min-h-0 flex-1">
      <nav className="flex w-56 shrink-0 flex-col border-r border-line">
        <p className="px-3 pt-3 pb-1 text-2xs font-semibold tracking-wide text-faint uppercase">
          Clips
        </p>
        <div className="min-h-0 flex-1 overflow-auto px-2">
          {clips.map((c, i) => (
            <Row
              // biome-ignore lint/suspicious/noArrayIndexKey: clip names may repeat while editing
              key={`${c.name}-${i}`}
              selected={i === clipIndex}
              onClick={() => {
                setClipIndex(i);
                setT(0);
              }}
            >
              <span className="truncate font-mono text-sm">{c.name}</span>
              <span className="ml-auto text-2xs text-faint">
                {c.loop === false ? "once" : "loop"}
                {c.events?.length ? ` · ${c.events.length}◆` : ""}
              </span>
            </Row>
          ))}
          {is3d
            ? fileClips.names
                .filter((n) => !clips.some((c) => (c.from ?? c.name) === n))
                .map((n) => (
                  <Row
                    key={`file-${n}`}
                    onClick={() => {
                      void save(withClip(data, clips.length, { name: n, loop: true, speed: 1 }));
                      setClipIndex(clips.length);
                    }}
                    title="In the file but not listed: click to add it"
                  >
                    <span className="truncate font-mono text-sm text-faint">{n}</span>
                    <Plus className="ml-auto size-3.5 text-faint" />
                  </Row>
                ))
            : null}
          {clips.length === 0 && !is3d ? (
            <p className="px-2 py-2 text-xs text-faint">
              No clips. Add one, or ask the dock to cut the sheet into clips.
            </p>
          ) : null}
        </div>
        {!is3d ? (
          <div className="border-t border-line p-2">
            <Button
              size="sm"
              variant="ghost"
              icon={Plus}
              className="w-full"
              onClick={() => {
                void save(
                  withClip(data, clips.length, {
                    name: `clip-${clips.length + 1}`,
                    frames: [0, 0],
                    loop: true,
                    speed: 1,
                  }),
                );
                setClipIndex(clips.length);
              }}
            >
              Add clip
            </Button>
          </div>
        ) : null}
      </nav>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
          <IconButton
            icon={playing ? Pause : Play}
            label={playing ? "Pause" : "Play"}
            shortcut="Space"
            onClick={() => setPlaying((p) => !p)}
          />
          <Slider
            label="Scrub"
            className="w-48"
            value={shownT}
            min={0}
            max={Math.max(0.01, length)}
            step={0.01}
            onChange={(v) => {
              setPlaying(false);
              setT(v);
            }}
          />
          <span className="w-20 font-mono text-2xs text-faint">
            {shownT.toFixed(2)} / {length.toFixed(2)}s
          </span>
          <Segmented
            size="sm"
            label="Speed"
            value={rate}
            onChange={setRate}
            options={["0.25", "0.5", "1", "2"].map((r) => ({ value: r, label: `${r}×` }))}
          />
          {!is3d ? (
            <>
              <IconButton
                icon={FlipHorizontal}
                label="Flip"
                active={flip}
                onClick={() => setFlip((f) => !f)}
              />
              <IconButton
                icon={Layers}
                label="Onion skin"
                active={onion}
                onClick={() => setOnion((o) => !o)}
              />
            </>
          ) : (
            <>
              <Select
                size="sm"
                label="Lights"
                value={preset}
                onChange={setPreset}
                options={[
                  { value: "studio", label: "Studio" },
                  { value: "warm", label: "Warm" },
                  { value: "night", label: "Night" },
                ]}
              />
              <span className="flex items-center gap-1.5 text-xs text-muted">
                <Switch label="Ground" checked={ground} onChange={setGround} />
                Ground
              </span>
            </>
          )}
          <div
            className="ml-auto flex items-center gap-1"
            role="radiogroup"
            aria-label="Background"
          >
            {BACKGROUNDS.map((c) => (
              // biome-ignore lint/a11y/useSemanticElements: colour swatches, not form radios
              <button
                key={c || "none"}
                type="button"
                role="radio"
                aria-checked={bg === c}
                aria-label={c ? `Background ${c}` : "No background"}
                onClick={() => setBg(c)}
                className={cn(
                  "size-4 rounded-full border border-line-2",
                  !c && "checker",
                  bg === c && "outline-2 outline-offset-1 outline-accent",
                )}
                style={c ? { background: c } : undefined}
              />
            ))}
          </div>
        </div>
        <div
          className={cn("relative grid min-h-0 flex-1 place-items-center", !bg && "dot-grid bg-bg")}
          style={bg ? { background: bg } : undefined}
        >
          {!url ? (
            <EmptyState art="figure" title="No source file" compact>
              Set its sheet or model.
            </EmptyState>
          ) : is3d ? (
            <Viewer3D
              url={url}
              clip={clip ? (clip.from ?? clip.name) : undefined}
              playing={playing}
              speed={Number(rate) * (clip?.speed ?? 1)}
              loop={clip?.loop !== false}
              scale={Number(data.scale) || 1}
              forward={String(data.forward ?? "+z")}
              preset={preset}
              ground={ground}
              {...(bg ? { background: bg } : {})}
              onClips={(names, durations) => setFileClips({ names, durations })}
              onTime={setT}
              onError={setLoadError}
              className="absolute inset-0"
            />
          ) : (
            <Sheet2D
              src={url}
              frame={frame}
              clip={clip}
              fps={fps}
              t={t}
              playing={playing}
              onTick={(dt) => setT((x) => x + dt * Number(rate))}
              flip={flip}
              onion={onion}
              className="max-h-[70%] w-[min(60%,420px)]"
            />
          )}
          {loadError ? (
            <p className="absolute bottom-3 left-3 font-mono text-xs text-bad">{loadError}</p>
          ) : null}
        </div>
      </div>

      <aside className="flex w-[330px] shrink-0 flex-col overflow-auto border-l border-line bg-surface">
        <div className="grid gap-6 p-4">
          {clip ? (
            <ClipEditor
              key={`${clipIndex}-${clip.name}`}
              characterId={entry.id}
              clip={clip}
              is3d={is3d}
              fps={fps}
              time={shownT}
              onSave={saveClip}
            />
          ) : null}
          <Section title="Character">
            <div className="grid gap-2">
              <Meta label="Type">{is3d ? "3D · glTF" : "2D · sprite sheet"}</Meta>
              <Meta label="Source">
                <span className="font-mono text-xs">{String(data.source ?? "–")}</span>
              </Meta>
              {is3d ? (
                <div className="grid grid-cols-2 gap-2">
                  <NumberField
                    label="Scale"
                    value={Number(data.scale) || 1}
                    min={0.001}
                    step={0.01}
                    onCommit={(v) => void save({ ...data, scale: v })}
                  />
                  <Select
                    size="sm"
                    label="Faces"
                    value={String(data.forward ?? "+z")}
                    onChange={(v) => void save({ ...data, forward: v })}
                    options={["+z", "-z", "+x", "-x"].map((v) => ({
                      value: v,
                      label: `faces ${v}`,
                    }))}
                  />
                </div>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  <NumberField
                    label="FPS"
                    value={fps}
                    min={1}
                    onCommit={(v) => void save({ ...data, fps: v })}
                  />
                  <NumberField
                    label="W"
                    value={frame.w}
                    min={1}
                    onCommit={(v) => void save({ ...data, frame: { ...frame, w: v } })}
                  />
                  <NumberField
                    label="H"
                    value={frame.h}
                    min={1}
                    onCommit={(v) => void save({ ...data, frame: { ...frame, h: v } })}
                  />
                </div>
              )}
              {entry.error ? <p className="font-mono text-xs text-bad">{entry.error}</p> : null}
            </div>
          </Section>
          <Section title="In game">
            <div className="grid gap-2">
              <span className="flex items-center gap-2 text-sm text-fg">
                <Switch
                  label={entry.registered ? "Used in game" : "Use in game"}
                  checked={entry.registered}
                  onChange={async (on: boolean) => {
                    if (!projectId) return;
                    try {
                      await rpc(on ? "character.register" : "character.unregister", {
                        project: projectId,
                        id: entry.id,
                      });
                      toast.success(
                        on ? `${entry.id} is in the game` : `${entry.id} left the game`,
                      );
                    } catch (e) {
                      toast.error((e as Error).message);
                    }
                  }}
                />
                Use in game
              </span>
              <p className="text-xs text-muted">
                {entry.registered ? (
                  <>
                    Actors use it as a <code className="font-mono">{is3d ? "mesh" : "sprite"}</code>{" "}
                    node with{" "}
                    <code className="font-mono">
                      "character": "{entry.id}", "clip": "{clip?.name ?? "idle"}"
                    </code>
                    .
                  </>
                ) : (
                  "Registers it so actors can reference it. Edits here keep the game's copy in step."
                )}
              </p>
            </div>
          </Section>
          <Section title="Used by">
            <Usages refName={`character:${entry.id}`} empty="No actor uses it yet." />
          </Section>
          <Section title="Notes">
            <Textarea
              rows={3}
              defaultValue={String(data.notes ?? "")}
              placeholder="How it was made, what to keep…"
              onBlur={(e) => {
                if (e.target.value !== String(data.notes ?? ""))
                  void save({ ...data, notes: e.target.value });
              }}
            />
          </Section>
          <p className="font-mono text-2xs text-faint">{entry.path}</p>
        </div>
      </aside>
    </div>
  );
}

function ClipEditor({
  characterId,
  clip,
  is3d,
  fps,
  time,
  onSave,
}: {
  characterId: string;
  clip: Clip;
  is3d: boolean;
  fps: number;
  time: number;
  onSave: (clip: Clip | null) => void;
}) {
  const projectId = useProjectId();
  const moments = useItems("moment");
  const uses = useRpc(
    "index.uses",
    projectId ? { project: projectId, ref: `character:${characterId}` } : null,
  );
  const [name, setName] = useState(clip.name);
  const [moment, setMoment] = useState("");
  const usedIn = (uses.data ?? []).filter((u) => u.snippet?.includes(clip.name)).length;
  const events = clip.events ?? [];
  const at = is3d
    ? Math.round(time * 100) / 100
    : (clip.frames?.[0] ?? 0) + Math.floor(time * fps * (clip.speed ?? 1));
  const momentIds = useMemo(() => (moments ?? []).map((m) => m.id).sort(), [moments]);

  return (
    <Section title={`Clip · ${clip.name}`}>
      <div className="grid gap-3">
        <Field
          label="Name"
          hint={
            usedIn > 0
              ? `Code mentions "${clip.name}" in ${plural(usedIn, "place")}; renaming breaks it.`
              : undefined
          }
        >
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => {
              const n = name.trim();
              if (n && n !== clip.name)
                onSave({ ...clip, name: n, ...(is3d && !clip.from ? { from: clip.name } : {}) });
            }}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            className="font-mono"
          />
        </Field>
        <div className="grid grid-cols-2 items-end gap-2">
          <NumberField
            label="Speed"
            value={clip.speed ?? 1}
            min={0.05}
            step={0.05}
            suffix="×"
            onCommit={(v) => onSave({ ...clip, speed: v })}
          />
          <span className="flex h-7 items-center gap-1.5 text-sm text-muted">
            <Switch
              label="Loop"
              checked={clip.loop !== false}
              onChange={(loop: boolean) => onSave({ ...clip, loop })}
            />
            Loop
          </span>
        </div>
        {!is3d ? (
          <div className="grid grid-cols-2 gap-2">
            <NumberField
              label="From frame"
              value={clip.frames?.[0] ?? 0}
              min={0}
              onCommit={(v) => onSave({ ...clip, frames: [v, Math.max(v, clip.frames?.[1] ?? v)] })}
            />
            <NumberField
              label="To frame"
              value={clip.frames?.[1] ?? 0}
              min={0}
              onCommit={(v) => onSave({ ...clip, frames: [Math.min(v, clip.frames?.[0] ?? v), v] })}
            />
          </div>
        ) : null}
        <div className="grid gap-1.5">
          <span className="text-xs font-medium text-muted">
            Events · {is3d ? "time" : "frame"} → moment
          </span>
          {events.length === 0 ? (
            <p className="text-xs text-faint">
              None. Footsteps and hits are events: they play a moment's feel and sound.
            </p>
          ) : (
            <ul className="grid gap-1">
              {events.map((e, i) => (
                <li
                  // biome-ignore lint/suspicious/noArrayIndexKey: events are ordered and may repeat
                  key={i}
                  className="flex items-center gap-2 rounded-[var(--radius-control)] bg-bg-2 px-2 py-1"
                >
                  <Badge mono>{is3d ? `${e.time ?? 0}s` : `#${e.frame ?? 0}`}</Badge>
                  <span className="truncate font-mono text-xs text-fg">{e.moment}</span>
                  {!momentIds.includes(e.moment) ? <Badge tone="warn">no feel</Badge> : null}
                  <IconButton
                    icon={Trash2}
                    size="sm"
                    label="Remove event"
                    className="ml-auto"
                    onClick={async () => {
                      if (
                        !(await confirmDelete({
                          title: `Remove event ${e.moment}?`,
                          action: "Remove",
                        }))
                      )
                        return;
                      onSave({ ...clip, events: events.filter((_, j) => j !== i) });
                    }}
                  />
                </li>
              ))}
            </ul>
          )}
          <div className="flex items-center gap-1.5">
            <Input
              value={moment}
              list={`moments-${characterId}`}
              placeholder={`moment at ${is3d ? `${at}s` : `frame ${at}`}`}
              onChange={(e) => setMoment(e.target.value)}
              className="font-mono"
            />
            <datalist id={`moments-${characterId}`}>
              {momentIds.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
            <Button
              size="sm"
              icon={Plus}
              disabled={!moment.trim()}
              onClick={() => {
                const ev: ClipEvent = is3d
                  ? { time: at, moment: moment.trim() }
                  : { frame: at, moment: moment.trim() };
                onSave({
                  ...clip,
                  events: [...events, ev].sort(
                    (a, b) => (a.frame ?? a.time ?? 0) - (b.frame ?? b.time ?? 0),
                  ),
                });
                setMoment("");
              }}
            >
              Add
            </Button>
          </div>
          <p className="text-2xs text-faint">Pause and scrub to the frame, then add.</p>
        </div>
        <div>
          <Button
            size="sm"
            variant="ghost"
            icon={Trash2}
            onClick={async () => {
              if (!(await confirmDelete({ title: "Remove this clip?", action: "Remove" }))) return;
              onSave(null);
            }}
          >
            Remove clip
          </Button>
        </div>
      </div>
    </Section>
  );
}

function NewCharacterDialog({
  open,
  group: initialGroup,
  onClose,
  onCreated,
}: {
  open: boolean;
  /** The group it starts in (the tab it was opened from). */
  group: Group;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const projectId = useProjectId();
  const project = useProject();
  const assets = useRpc("index.assets", open && projectId ? { project: projectId } : null);
  const [id, setId] = useState("");
  const [dim, setDim] = useState<"2d" | "3d" | "rig">("rig");
  const [template, setTemplate] = useState("humanoid");
  const [group, setGroup] = useState<Group>("character");
  const library = useLibrary();
  const [source, setSource] = useState("");
  const [busy, setBusy] = useState(false);
  const dir = dim === "3d" ? project?.config.assets.models : project?.config.assets.images;
  const options = (assets.data ?? [])
    .filter((a) => (dim === "3d" ? /\.(glb|gltf)$/i.test(a.path) : /\.(png|webp)$/i.test(a.path)))
    .filter((a) => dir && a.path.startsWith(`${dir}/`))
    .map((a) => a.path.slice((dir?.length ?? 0) + 1));
  useEffect(() => {
    if (open) {
      setId("");
      setSource("");
      setGroup(initialGroup);
      setTemplate(GROUPS.find((g) => g.id === initialGroup)?.template ?? "humanoid");
    }
  }, [open, initialGroup]);
  const create = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      if (dim === "rig") {
        await rpc("anim.create", { project: projectId, id: id.trim(), template, use: group });
        onCreated(`${id.trim()}/body`);
        return;
      }
      const entry = await rpc("character.create", {
        project: projectId,
        id: id.trim(),
        dim,
        source: source.trim(),
      });
      if (group !== "character") {
        const data = { ...(entry.data as JsonObject), use: group };
        await rpc("character.save", { project: projectId, id: entry.id, data });
      }
      onCreated(id.trim());
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex items-center gap-2">
          <Plus className="size-4 text-accent" /> New
        </span>
      }
      description="What is it for? A rig is posed from layered parts; sheets and models play their own clips."
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!id.trim() || (dim !== "rig" && !source.trim())}
            onClick={create}
          >
            Create
          </Button>
        </>
      }
    >
      <div className="grid gap-3 p-4">
        <div className="grid grid-cols-5 gap-1.5" role="radiogroup" aria-label="Group">
          {GROUPS.map((g) => (
            // biome-ignore lint/a11y/useSemanticElements: styled radio buttons, like the templates
            <button
              key={g.id}
              type="button"
              role="radio"
              aria-checked={group === g.id}
              onClick={() => {
                setGroup(g.id);
                setTemplate(g.template);
              }}
              title={g.about}
              className={cn(
                "rounded-[var(--radius-control)] border px-2 py-1.5 text-left text-sm",
                group === g.id
                  ? "border-accent bg-accent/10 text-fg"
                  : "border-line text-muted hover:border-line-2",
              )}
            >
              {g.label}
            </button>
          ))}
        </div>
        <Segmented
          label="Type"
          value={dim}
          onChange={(d) => {
            setDim(d);
            setSource("");
          }}
          options={[
            { value: "rig", label: "Rig · layered parts" },
            { value: "2d", label: "2D · sprite sheet" },
            { value: "3d", label: "3D · glTF" },
          ]}
        />
        {dim === "rig" ? (
          <div className="grid grid-cols-3 gap-1.5">
            {(library?.templates ?? []).map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setTemplate(t.id)}
                title={t.about}
                className={cn(
                  "rounded-[var(--radius-control)] border px-2 py-1.5 text-left text-sm",
                  template === t.id
                    ? "border-accent bg-accent/10 text-fg"
                    : "border-line text-muted hover:border-line-2",
                )}
              >
                {t.name}
              </button>
            ))}
          </div>
        ) : null}
        <Field label="Id">
          <Input
            value={id}
            onChange={(e) => setId(e.target.value.toLowerCase())}
            placeholder="wren"
            autoFocus
          />
        </Field>
        {dim === "rig" ? null : (
          <Field label={`Source (in ${dir ?? "the asset folder"})`}>
            <Input
              value={source}
              list="character-sources"
              onChange={(e) => setSource(e.target.value)}
              placeholder={dim === "3d" ? "hero.glb" : "chars/hero.png"}
              className="font-mono"
            />
            <datalist id="character-sources">
              {options.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
          </Field>
        )}
      </div>
    </Dialog>
  );
}
