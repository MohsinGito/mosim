import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { useArt, useStudio } from "@/data/project";
import type { EditClip } from "@/generated/EditClip";
import type { EditOp } from "@/generated/EditOp";
import { IconButton, Resizable, SearchInput, Segmented } from "@/kit";
import {
  Check,
  ImageIcon,
  Layers,
  Music,
  Palette,
  Plus,
  ScissorsIcon,
  Star,
  TypeIcon,
  Upload,
  Zap,
} from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { ago, cn } from "@/lib/utils";
import { useGameImages } from "../../art/images";
import { type EffectDef, all as effectList, GROUPS, MAX_EFFECTS } from "../engine/effects";
import { allClips, TRANSITIONS } from "../engine/ops";
import { clipAt } from "../engine/time";
import { clock, displayName, type LibraryItem, libraryItems } from "../items";
import { importFile, mediaUrl, Preview } from "../Library";
import {
  adjustOps,
  find,
  freshIds,
  LOOKS,
  lookAt,
  lookFilter,
  lookOps,
  lookPreset,
  nearestCut,
  TEXT_STYLES,
  transitionOp,
} from "./actions";
import { DRAG_TYPE, type DragItem, type ShelfKind, useEditor } from "./context";
import { addEffectOps, pickCube } from "./Effects";
import { useClipStill } from "./still";
import { TRANSITION_NAMES } from "./TimelineCanvas";

/*
 * The editor's left side (plan `studio-video`, Phase 4): a quiet column of kinds and the shelf of
 * the picked one. Drag anything onto the timeline, or press Add to put it at the playhead.
 */

const KINDS: { id: ShelfKind; label: string; icon: typeof ImageIcon }[] = [
  { id: "clips", label: "Clips and pictures", icon: ImageIcon },
  { id: "music", label: "Music and sound", icon: Music },
  { id: "text", label: "Text", icon: TypeIcon },
  { id: "transitions", label: "Transitions", icon: ScissorsIcon },
  { id: "effects", label: "Effects", icon: Zap },
  { id: "art", label: "Stickers and game art", icon: Star },
  { id: "looks", label: "Looks", icon: Palette },
];

const dragStart = (item: DragItem) => (e: React.DragEvent) => {
  e.dataTransfer.setData(DRAG_TYPE, JSON.stringify(item));
  e.dataTransfer.effectAllowed = "copy";
};

export function Shelf() {
  const [kind, setKind] = useState<ShelfKind>("clips");
  const current = KINDS.find((k) => k.id === kind) ?? (KINDS[0] as (typeof KINDS)[number]);
  return (
    <>
      <nav
        aria-label="Add to the edit"
        className="flex w-[52px] shrink-0 flex-col items-center gap-1 border-line border-r bg-bg-2 py-2.5"
      >
        {KINDS.map((k) => (
          <span key={k.id} className="contents">
            {k.id === "looks" ? <span aria-hidden className="my-1 h-px w-5 bg-line" /> : null}
            <IconButton
              icon={k.icon}
              label={k.label}
              tooltipSide="right"
              active={kind === k.id}
              onClick={() => setKind(k.id)}
              className="size-9"
            />
          </span>
        ))}
      </nav>
      <Resizable
        id="studio.video.shelf"
        edge="right"
        size={240}
        min={180}
        max={480}
        as="aside"
        className="flex flex-col border-line border-r bg-bg"
      >
        {kind === "clips" ? (
          <FilesShelf title={current.label} />
        ) : kind === "music" ? (
          <MusicShelf title={current.label} />
        ) : kind === "text" ? (
          <TextShelf title={current.label} />
        ) : kind === "transitions" ? (
          <TransitionShelf title={current.label} />
        ) : kind === "effects" ? (
          <EffectShelf title={current.label} />
        ) : kind === "art" ? (
          <ArtShelf title={current.label} />
        ) : (
          <LookShelf title={current.label} />
        )}
      </Resizable>
    </>
  );
}

function ShelfHead({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="flex h-10 shrink-0 items-center gap-2 px-3">
      <h3 className="font-semibold text-fg text-sm">{title}</h3>
      <span className="grow" />
      {children}
    </div>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="px-3 pb-2 text-2xs text-faint leading-4">{children}</p>;
}

/** Imports files the user picks or drops into Studio. */
function useImport() {
  const { project } = useEditor();
  const input = useRef<HTMLInputElement>(null);
  const run = async (files: File[]) => {
    for (const f of files) {
      try {
        await importFile(project, f);
        toast.success(`${f.name} is in Studio`);
      } catch (e) {
        toast.error((e as Error).message);
      }
    }
  };
  const picker = (
    <input
      ref={input}
      type="file"
      multiple
      accept="image/*,video/*,audio/*,.m4a,.mov"
      className="hidden"
      onChange={(e) => {
        void run([...(e.target.files ?? [])]);
        e.target.value = "";
      }}
    />
  );
  return { picker, open: () => input.current?.click(), run };
}

function useUsedPaths(): Set<string> {
  const { doc } = useEditor();
  return useMemo(
    () => new Set(allClips(doc).flatMap((c) => (c.source.kind === "media" ? [c.source.path] : []))),
    [doc],
  );
}

function FilesShelf({ title }: { title: string }) {
  const studio = useStudio();
  const [tab, setTab] = useState<"video" | "image">("video");
  const [query, setQuery] = useState("");
  const imp = useImport();
  const used = useUsedPaths();
  const items = useMemo(() => {
    const q = query.trim().toLowerCase();
    return libraryItems(studio ?? []).filter(
      (i) => i.media.kind === tab && (!q || `${i.name} ${i.media.path}`.toLowerCase().includes(q)),
    );
  }, [studio, tab, query]);
  return (
    <>
      <ShelfHead title={title}>
        <IconButton icon={Upload} label="Import" size="sm" onClick={imp.open} />
        {imp.picker}
      </ShelfHead>
      <div className="grid gap-2 px-3 pb-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Search" />
        <Segmented
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: "video", label: "Videos" },
            { value: "image", label: "Pictures" },
          ]}
          className="self-start"
        />
      </div>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target for files */}
      <div
        className="min-h-0 flex-1 overflow-y-auto"
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes("Files")) e.preventDefault();
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          void imp.run([...e.dataTransfer.files]);
        }}
      >
        <div className="grid grid-cols-2 gap-2.5 px-3 pb-3">
          {items.map((i) => (
            <FileCard key={i.media.path} item={i} used={used.has(i.media.path)} />
          ))}
        </div>
        <div className="mx-3 mb-3 flex items-center gap-2.5 rounded-[var(--radius-card)] border border-line-2 border-dashed p-3 text-muted text-xs">
          <Upload aria-hidden className="size-4 shrink-0 text-faint" />
          {items.length
            ? "Drop files here, or record more in Play."
            : `No ${tab === "video" ? "videos" : "pictures"} yet. Drop files here, or record in Play.`}
        </div>
      </div>
    </>
  );
}

function FileCard({ item: i, used }: { item: LibraryItem; used: boolean }) {
  const ed = useEditor();
  const [hover, setHover] = useState(false);
  const m = i.media;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: dragged onto the timeline; Add is the button
    <div
      draggable
      onDragStart={dragStart({ kind: "file", path: m.path })}
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
      className="group grid cursor-grab gap-1 active:cursor-grabbing"
    >
      <div className="relative aspect-[16/10] overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface-2 group-hover:border-line-2">
        {m.kind === "image" ? (
          <img
            src={mediaUrl(ed.project, m)}
            alt=""
            loading="lazy"
            draggable={false}
            className="size-full object-cover"
          />
        ) : (
          <Preview src={mediaUrl(ed.project, m)} playing={hover} />
        )}
        {used ? (
          <span
            title="In this edit"
            className="absolute bottom-1 left-1 grid size-4 place-items-center rounded-full bg-accent text-accent-fg"
          >
            <Check aria-hidden className="size-2.5" />
          </span>
        ) : null}
        {m.durationMs ? (
          <span className="absolute right-1 bottom-1 rounded-[var(--radius-small)] bg-scrim px-1 font-mono text-[9.5px] text-fg">
            {clock(m.durationMs)}
          </span>
        ) : null}
        <button
          type="button"
          onClick={() => void ed.addFile(m.path)}
          className="absolute top-1 right-1 hidden h-5 items-center gap-0.5 rounded-full bg-fg px-2 font-semibold text-[10.5px] text-bg group-hover:inline-flex group-focus-within:inline-flex"
        >
          <Plus aria-hidden className="size-3" />
          Add
        </button>
      </div>
      <span className="truncate text-fg text-xs" title={m.path}>
        {i.name}
      </span>
      <span className="-mt-1 truncate text-2xs text-faint">{ago(m.modified)}</span>
    </div>
  );
}

function MusicShelf({ title }: { title: string }) {
  const studio = useStudio();
  const ed = useEditor();
  const imp = useImport();
  const used = useUsedPaths();
  const [query, setQuery] = useState("");
  const items = libraryItems(studio ?? []).filter(
    (i) =>
      i.media.kind === "audio" && (!query || i.name.toLowerCase().includes(query.toLowerCase())),
  );
  return (
    <>
      <ShelfHead title={title}>
        <IconButton icon={Upload} label="Import music" size="sm" onClick={imp.open} />
        {imp.picker}
      </ShelfHead>
      <div className="px-3 pb-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Search" />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {items.map((i) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: dragged onto the timeline; Add is the button
          <div
            key={i.media.path}
            draggable
            onDragStart={dragStart({ kind: "file", path: i.media.path })}
            className="group flex h-10 cursor-grab items-center gap-2 rounded-[var(--radius-control)] px-1.5 hover:bg-surface-2"
          >
            <span className="grid size-7 shrink-0 place-items-center rounded-[var(--radius-control)] bg-surface-2 text-faint">
              <Music aria-hidden className="size-3.5" />
            </span>
            <span className="grid min-w-0 flex-1">
              <span className="truncate text-fg text-xs">{i.name}</span>
              <span className="text-2xs text-faint tabular-nums">
                {i.media.durationMs ? clock(i.media.durationMs) : "length not measured"}
                {used.has(i.media.path) ? " · in this edit" : ""}
              </span>
            </span>
            <IconButton
              icon={Plus}
              size="sm"
              label={`Add ${i.name}`}
              className="opacity-0 group-hover:opacity-100 focus:opacity-100"
              onClick={() => void ed.addFile(i.media.path)}
            />
          </div>
        ))}
        {!items.length ? (
          <p className="px-1.5 py-2 text-faint text-xs">
            No music or sounds in Studio yet. Import an M4A or MP4 file.
          </p>
        ) : null}
      </div>
    </>
  );
}

function TextShelf({ title }: { title: string }) {
  const ed = useEditor();
  return (
    <>
      <ShelfHead title={title} />
      <Hint>Click to add at the playhead, or drag onto the timeline.</Hint>
      <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto px-3 pb-3">
        {TEXT_STYLES.map((s) => (
          <button
            key={s.id}
            type="button"
            draggable
            onDragStart={dragStart({ kind: "text", style: s.id })}
            onClick={() => ed.addText(s.id)}
            className="grid gap-1 text-left"
          >
            <span className="grid aspect-[16/10] place-items-center overflow-hidden rounded-[var(--radius-card)] border border-line bg-stage px-1 hover:border-line-2">
              <span
                className="max-w-full truncate leading-none"
                style={{
                  color: s.color,
                  fontWeight: s.bold ? 700 : 400,
                  fontSize: Math.max(9, s.size * 150),
                }}
              >
                {s.text}
              </span>
            </span>
            <span className="text-fg text-xs">{s.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}

/** The video clips an action from the shelf works on: the picked ones, else the one under the playhead. */
function useTargets(): EditClip[] {
  const { doc, selected, engine, kindOf } = useEditor();
  const picked = [...selected].filter((id) => kindOf(id) === "video");
  if (picked.length) return picked.flatMap((id) => find(doc, id)?.clip ?? []);
  const t = engine?.time ?? 0;
  const main = doc.tracks.find((tr) => tr.kind === "video");
  const c = main ? clipAt(main.clips, t) : undefined;
  return c ? [c] : [];
}

function TransitionShelf({ title }: { title: string }) {
  const ed = useEditor();
  const { doc, engine, selected } = ed;
  const pick = (kind: (typeof TRANSITIONS)[number] | null) => {
    const sel = [...selected][0];
    const where = sel ? find(doc, sel) : undefined;
    const track = where && doc.tracks[where.track]?.kind === "video" ? where.track : undefined;
    const cut = nearestCut(doc, engine?.time ?? 0, track) ?? nearestCut(doc, engine?.time ?? 0);
    if (!cut) {
      toast("Put two clips side by side first: transitions go where one ends and the next starts.");
      return;
    }
    ed.apply(transitionOp(doc, cut.clip, kind));
    engine?.seek(Math.max(0, cut.t - 600_000));
  };
  const BLURB: Record<(typeof TRANSITIONS)[number], string> = {
    dissolve: "One picture melts into the next",
    black: "Fades out to black, then in",
    slide: "The next clip pushes in from the side",
    zoom: "The next clip grows in",
  };
  return (
    <>
      <ShelfHead title={title} />
      <Hint>Goes on the cut nearest the playhead. Or click a circle between two clips.</Hint>
      <div className="grid min-h-0 flex-1 auto-rows-min gap-1.5 overflow-y-auto px-3 pb-3">
        {TRANSITIONS.map((k) => (
          <button
            key={k}
            type="button"
            onClick={() => pick(k)}
            className="flex items-center gap-2.5 rounded-[var(--radius-card)] border border-line p-2 text-left hover:border-line-2 hover:bg-surface"
          >
            <span
              aria-hidden
              className={cn("h-8 w-12 shrink-0 rounded-[var(--radius-small)]", TRANSITION_ART[k])}
            />
            <span className="grid min-w-0">
              <span className="text-fg text-xs">{TRANSITION_NAMES[k]}</span>
              <span className="truncate text-2xs text-faint">{BLURB[k]}</span>
            </span>
          </button>
        ))}
        <button
          type="button"
          onClick={() => pick(null)}
          className="h-8 rounded-[var(--radius-control)] text-muted text-xs hover:bg-surface-2 hover:text-fg"
        >
          Remove the transition there
        </button>
      </div>
    </>
  );
}

/** Little pictures of each transition, from token colors. */
const TRANSITION_ART: Record<(typeof TRANSITIONS)[number], string> = {
  dissolve: "bg-gradient-to-r from-iris to-ok",
  black: "bg-gradient-to-r from-iris via-bg to-ok",
  slide: "bg-[linear-gradient(90deg,var(--iris)_50%,var(--ok)_50%)]",
  zoom: "bg-[radial-gradient(circle,var(--ok)_35%,var(--iris)_36%)]",
};

function EffectShelf({ title }: { title: string }) {
  const ed = useEditor();
  const targets = useTargets();
  const toggle = async (def: EffectDef) => {
    if (!targets.length) {
      toast("Pick a video clip or picture first.");
      return;
    }
    const all = targets.every((c) => c.effects.some((e) => e.kind === def.id));
    const file = !all && def.lut ? await pickCube(ed.project) : undefined;
    if (def.lut && !all && !file) return;
    const ops: EditOp[] = [];
    for (const c of targets) {
      const has = c.effects.find((e) => e.kind === def.id);
      if (all && has) ops.push({ op: "removeEffect", clip: c.id, effect: has.id });
      else if (!has && c.effects.length < MAX_EFFECTS)
        ops.push(...addEffectOps(c, def, file ?? undefined));
    }
    ed.apply(ops);
  };
  return (
    <>
      <ShelfHead title={title} />
      <Hint>
        {targets.length
          ? `On ${targets.length === 1 ? "the picked clip" : `${targets.length} clips`}. Click again to take it off; tune it in Look.`
          : "Pick a clip on the timeline first."}
      </Hint>
      <div className="grid min-h-0 flex-1 auto-rows-min gap-1.5 overflow-y-auto px-3 pb-3">
        {ed.pro ? (
          <button
            type="button"
            title="A layer whose look and effects change everything under it"
            onClick={() => {
              const [id] = freshIds(ed.doc, 1, "adj");
              if (!id) return;
              ed.apply(adjustOps(ed.doc, id, ed.engine?.time ?? 0));
              ed.select(new Set([id]));
              ed.setFacet("look");
            }}
            className="flex items-center gap-2.5 rounded-[var(--radius-card)] border border-line border-dashed p-2 text-left hover:border-line-2 hover:bg-surface"
          >
            <span className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-small)] bg-surface-2 text-faint">
              <Layers aria-hidden className="size-3.5" />
            </span>
            <span className="grid min-w-0 flex-1">
              <span className="text-fg text-xs">Adjustment layer</span>
              <span className="truncate text-2xs text-faint">
                Its look and effects change everything under it
              </span>
            </span>
          </button>
        ) : null}
        {GROUPS.map((g) => (
          <div key={g.id} className="grid gap-1.5">
            <span className="pt-1.5 font-medium text-2xs text-faint">{g.name}</span>
            {effectList()
              .filter((f) => f.group === g.id)
              .map((f) => {
                const on =
                  targets.length > 0 &&
                  targets.every((c) => c.effects.some((e) => e.kind === f.id));
                return (
                  <button
                    key={f.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => void toggle(f)}
                    className={cn(
                      "flex items-center gap-2.5 rounded-[var(--radius-card)] border p-2 text-left hover:bg-surface",
                      on ? "border-accent/40 bg-selected" : "border-line hover:border-line-2",
                    )}
                  >
                    <span className="grid size-8 shrink-0 place-items-center rounded-[var(--radius-small)] bg-surface-2 text-faint">
                      <Zap aria-hidden className="size-3.5" />
                    </span>
                    <span className="grid min-w-0 flex-1">
                      <span className="text-fg text-xs">{f.name}</span>
                      <span className="truncate text-2xs text-faint">{f.blurb}</span>
                    </span>
                    {on ? <Check aria-hidden className="size-3.5 text-accent" /> : null}
                  </button>
                );
              })}
          </div>
        ))}
      </div>
    </>
  );
}

function ArtShelf({ title }: { title: string }) {
  const ed = useEditor();
  const images = useGameImages(useArt());
  const [query, setQuery] = useState("");
  const shown = (images ?? []).filter(
    (i) => !query || i.rel.toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <>
      <ShelfHead title={title} />
      <div className="px-3 pb-2">
        <SearchInput value={query} onChange={setQuery} placeholder="Search the game's pictures" />
      </div>
      <Hint>They go on a layer above your video, smaller, so you can place them.</Hint>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="grid grid-cols-3 gap-2 px-3 pb-3">
          {shown.map((i) => (
            <button
              key={i.path}
              type="button"
              draggable
              onDragStart={dragStart({ kind: "file", path: i.path, game: true })}
              onClick={() => void ed.addFile(i.path, { game: true })}
              title={`Add ${i.rel}`}
              className="grid aspect-square place-items-center overflow-hidden rounded-[var(--radius-card)] border border-line bg-surface-2 p-1 hover:border-line-2"
            >
              <img
                src={fileUrl(ed.project, i.path)}
                alt={i.rel}
                loading="lazy"
                draggable={false}
                className="max-h-full max-w-full object-contain"
              />
            </button>
          ))}
        </div>
        {images && !shown.length ? (
          <p className="px-3 text-faint text-xs">No game pictures found.</p>
        ) : null}
      </div>
    </>
  );
}

function LookShelf({ title }: { title: string }) {
  const ed = useEditor();
  const targets = useTargets();
  const still = useClipStill(ed.engine, targets[0]);
  const current = targets[0] ? lookPreset(targets[0].look)?.preset.id : undefined;
  return (
    <>
      <ShelfHead title={title} />
      <Hint>
        {targets.length
          ? `For ${targets.length === 1 ? (targets[0]?.source.kind === "media" ? displayName(targets[0].source.path) : "this clip") : `${targets.length} clips`}.`
          : "Pick a clip on the timeline first."}
      </Hint>
      <div className="grid min-h-0 flex-1 auto-rows-min grid-cols-2 gap-2 overflow-y-auto px-3 pb-3">
        {LOOKS.map((p) => (
          <button
            key={p.id}
            type="button"
            disabled={!targets.length}
            onClick={() => ed.apply(targets.flatMap((c) => lookOps(c, lookAt(p, 1))))}
            className="grid gap-1 text-left disabled:opacity-50"
          >
            <span
              className={cn(
                "aspect-[16/10] overflow-hidden rounded-[var(--radius-card)] border-2 bg-surface-2",
                current === p.id ? "border-accent" : "border-transparent",
              )}
            >
              {still ? (
                <img
                  src={still}
                  alt=""
                  className="size-full object-cover"
                  style={{ filter: lookFilter(p.look) }}
                />
              ) : null}
            </span>
            <span className="text-fg text-xs">{p.name}</span>
          </button>
        ))}
      </div>
    </>
  );
}
