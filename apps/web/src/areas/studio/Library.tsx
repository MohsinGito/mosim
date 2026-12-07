import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import {
  usePlayables,
  useProject,
  useProjectId,
  useSessions,
  useStudio,
  useStudioEdits,
} from "@/data/project";
import { showInDock } from "@/dock/ask";
import type { StudioFormat } from "@/generated/StudioFormat";
import type { StudioMedia } from "@/generated/StudioMedia";
import {
  AreaBar,
  Button,
  confirmDelete,
  Dialog,
  EmptyState,
  IconButton,
  Input,
  Menu,
  type MenuItem,
  SearchInput,
  Segmented,
  Skeleton,
} from "@/kit";
import {
  Clapperboard,
  CopyIcon,
  Film,
  FolderOpen,
  HandIcon,
  ImageIcon,
  MoreHorizontal,
  Music,
  Pencil,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
} from "@/kit/icons";
import { coreUrls, fileUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { NewDot, NewMark, useHasNew } from "@/news";
import { useApp } from "@/stores/app";
import { cardArt, makeWithAgent, openInStudio, useStudioFormats } from "./formats";
import { clock, type OpenFile, openKind, useLastPage, useStudioTabs } from "./items";
import { MakeBox } from "./MakeBox";
import { useQuickEditIds } from "./quick/QuickVideo";
import {
  type FileFilter,
  filesOf,
  pendingMakes,
  projectsOf,
  shownWork,
  versionFiles,
  type WorkFilter,
  type WorkItem,
  workItems,
  workRef,
} from "./work";

/** A Studio file's URL, fresh after it changes. */
export function mediaUrl(project: string, m: Pick<StudioMedia, "path" | "modified">): string {
  const url = fileUrl(project, m.path);
  return `${url}${url.includes("?") ? "&" : "?"}t=${m.modified}`;
}

/** Streams a file into Studio's imports (`PUT /studio-import/<project>`); answers its path. */
export function importFile(
  project: string,
  file: Blob,
  name = (file as File).name ?? "import",
): Promise<string> {
  const query = new URLSearchParams({ name });
  if (coreUrls.token) query.set("token", coreUrls.token);
  return fetch(`${coreUrls.http}/studio-import/${encodeURIComponent(project)}?${query}`, {
    method: "PUT",
    headers: { "Content-Type": "application/octet-stream" },
    body: file,
  }).then(async (r) => {
    if (!r.ok) throw new Error((await r.text()) || `Import failed (${r.status})`);
    return (await r.json()) as string;
  });
}

/**
 * Studio's home (plan `studio-content`, Phase 5): pick a format and make it; below, your work
 * (anything made or worked on in Studio) in one grid. Asking an agent happens in the terminal.
 */
/** Studio's three pages: start something, what you're making, and what it's made from. */
type Page = "make" | "projects" | "files";

const PAGES: { value: Page; label: string }[] = [
  { value: "make", label: "Make" },
  { value: "projects", label: "Projects" },
  { value: "files", label: "Files" },
];

const PROJECT_FILTERS: { value: WorkFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "video", label: "Videos" },
  { value: "picture", label: "Pictures" },
  { value: "playable", label: "Playables" },
  { value: "sound", label: "Sound" },
];

const FILE_FILTERS: { value: FileFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "video", label: "Videos" },
  { value: "picture", label: "Images" },
  { value: "sound", label: "Sound" },
];

/**
 * Studio's home: Make (every way to start something), Projects (what you're making) and Files
 * (recordings, screenshots, imports and exports). Asking an agent happens in the terminal.
 */
export function Library({ onOpen }: { onOpen: (m: StudioMedia) => void }) {
  const projectId = useProjectId();
  const studio = useStudio();
  const edits = useStudioEdits();
  const playables = usePlayables();
  const sessions = useSessions();
  const formats = useStudioFormats();
  const project = useProject();
  const navigate = useApp((s) => s.navigate);
  const [page, setPage] = useState<Page>("make");
  const [kind, setKind] = useState<WorkFilter>("all");
  const [from, setFrom] = useState<FileFilter>("all");
  const [query, setQuery] = useState("");
  const [renaming, setRenaming] = useState<WorkItem | null>(null);
  const [versionsOf, setVersionsOf] = useState<WorkItem | null>(null);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  const last = useLastPage((s) => (projectId ? s.last[projectId] : undefined));
  const quickEdits = useQuickEditIds(projectId);
  // A video's unsaved quick changes belong to that video, not to a work of their own.
  const items = useMemo(
    () =>
      workItems(studio ?? [], edits ?? [], playables ?? [], sessions, last).filter(
        (i) => !(i.edit && quickEdits.has(i.edit.id)),
      ),
    [studio, edits, playables, sessions, last, quickEdits],
  );
  const files = page === "files";
  const newWork = useHasNew("edit", "playable");
  const shown = shownWork(files ? filesOf(items) : projectsOf(items), files ? from : kind, query);
  const pending = page === "projects" ? pendingMakes(items, sessions) : [];

  const importAll = async (list: File[]) => {
    if (!projectId || list.length === 0) return;
    const id = toast.loading(
      list.length === 1 ? `Importing ${list[0]?.name}…` : `Importing ${list.length} files…`,
    );
    let done = 0;
    for (const f of list) {
      try {
        await importFile(projectId, f);
        done++;
      } catch (e) {
        toast.error(`${f.name}: ${(e as Error).message}`);
      }
    }
    toast.dismiss(id);
    if (done) {
      toast.success(done === 1 ? "Imported" : `Imported ${done} files`);
      setPage("files");
    }
  };

  const open = (file: OpenFile) => projectId && openInStudio(projectId, file);

  const make = async (f: StudioFormat) => {
    if (!projectId) return;
    await makeWithAgent(projectId, f);
  };

  const remove = async (i: WorkItem) => {
    if (!projectId) return;
    /** A design's work: every picture in it, and what they exported, go together. */
    const work = i.lib?.set.kind === "design" ? i.lib.set : undefined;
    const yes = await confirmDelete({
      title: `Delete ${i.name}?`,
      description: i.edit
        ? "The edit is deleted. The videos in it stay in Studio."
        : i.playable
          ? "The playable and its files are deleted. The game isn't touched."
          : work
            ? "All its pictures and the files exported from them are deleted."
            : "The file is deleted from Studio.",
    });
    if (!yes) return;
    try {
      if (i.edit) await rpc("studio.editDelete", { project: projectId, id: i.edit.id });
      else if (i.playable) await rpc("playable.delete", { project: projectId, id: i.playable.id });
      else if (work) await rpc("studio.deleteWork", { project: projectId, id: work.id });
      else if (i.lib)
        await rpc("studio.delete", {
          project: projectId,
          id: i.lib.set.id,
          paths: [i.lib.media.path],
        });
      const tabs = useStudioTabs.getState();
      for (const m of work ? work.media : []) tabs.remove(projectId, m.path);
      tabs.remove(projectId, i.open.path);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  /** A blank picture or video, opened in its editor. */
  const makeEmpty = async (what: "picture" | "video") => {
    if (!projectId) return;
    try {
      if (what === "picture") {
        const p = await rpc("picture.create", { project: projectId });
        open({ kind: "picture", path: p.image });
      } else {
        const e = await rpc("studio.editCreate", { project: projectId, name: "Video", media: [] });
        open({ kind: "edit", path: e.id });
      }
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const reveal =
    project && window.mosim
      ? (path: string) => void window.mosim?.reveal(`${project.root}/${path}`)
      : undefined;

  const menu = (i: WorkItem): MenuItem[] => [
    { label: "Open", icon: Pencil, onSelect: () => open(i.open) },
    ...(i.count && i.media && !i.raw
      ? [{ label: "All versions", icon: CopyIcon, onSelect: () => setVersionsOf(i) }]
      : []),
    ...(i.making && projectId
      ? [
          {
            label: "Show the agent",
            icon: Sparkles,
            onSelect: () => i.making && showInDock(projectId, `session:${i.making.id}`, i.making),
          },
        ]
      : []),
    ...(i.media ? [{ label: "Rename", icon: Pencil, onSelect: () => setRenaming(i) }] : []),
    ...(reveal
      ? [
          {
            label: "Show in folder",
            icon: FolderOpen,
            onSelect: () => reveal(i.media ? i.media.path : i.folder),
          },
        ]
      : []),
    { label: "Delete", icon: Trash2, danger: true, onSelect: () => void remove(i) },
  ];

  return (
    <>
      <AreaBar
        tabs={
          <Segmented
            size="sm"
            label="Show"
            value={page}
            onChange={setPage}
            options={PAGES.map((p) =>
              p.value === "projects" && newWork
                ? {
                    ...p,
                    label: (
                      <>
                        {p.label} <NewMark />
                      </>
                    ),
                  }
                : p,
            )}
          />
        }
        search={
          page === "make" ? undefined : (
            <SearchInput
              value={query}
              onChange={setQuery}
              placeholder="Find by name"
              className="w-56"
            />
          )
        }
        actions={
          <span className="flex items-center gap-2">
            <Button size="sm" variant="ghost" icon={Upload} onClick={() => picker.current?.click()}>
              Import
            </Button>
            <Button size="sm" variant="ghost" icon={Clapperboard} onClick={() => navigate("play")}>
              Record
            </Button>
            <input
              ref={picker}
              type="file"
              multiple
              hidden
              accept="image/*,video/*,audio/*"
              onChange={(e) => {
                void importAll([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
          </span>
        }
      />

      {/* biome-ignore lint/a11y/noStaticElementInteractions: files can be dropped anywhere on the home */}
      <div
        className={cn("min-h-0 flex-1 overflow-auto bg-bg-2", dragging && "bg-selected")}
        onDragOver={(e) => {
          if (!e.dataTransfer.types.includes("Files")) return;
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(e) => {
          if (e.currentTarget === e.target) setDragging(false);
        }}
        onDrop={(e) => {
          if (!e.dataTransfer.files.length) return;
          e.preventDefault();
          setDragging(false);
          void importAll([...e.dataTransfer.files]);
        }}
      >
        <div className="mx-auto grid max-w-[1260px] gap-8 px-7 pt-8 pb-16">
          {page === "make" ? (
            <section className="grid gap-5">
              <h2 className="font-semibold text-fg text-lg tracking-tight">
                What do you want to make?
              </h2>
              <MakeBox />
              {makeGroups(formats).map((g) => (
                <div key={g.label} className="grid gap-2.5">
                  <h3 className="font-medium text-2xs text-faint uppercase tracking-wider">
                    {g.label}
                  </h3>
                  <div
                    className={cn(
                      "grid gap-3",
                      g.big
                        ? "grid-cols-[repeat(auto-fill,minmax(260px,1fr))]"
                        : "grid-cols-[repeat(auto-fill,minmax(180px,1fr))]",
                    )}
                  >
                    {g.formats.map((f) => (
                      <MakeCard key={f.id} format={f} big={g.big} onClick={() => void make(f)} />
                    ))}
                  </div>
                </div>
              ))}
              <div className="grid gap-2.5">
                <h3 className="font-medium text-2xs text-faint uppercase tracking-wider">
                  Start empty
                </h3>
                <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-3">
                  <BlankCard
                    icon={ImageIcon}
                    label="Blank picture"
                    onClick={() => void makeEmpty("picture")}
                  />
                  <BlankCard
                    icon={Film}
                    label="Blank video"
                    onClick={() => void makeEmpty("video")}
                  />
                </div>
              </div>
            </section>
          ) : (
            <section className="grid gap-4">
              <div className="flex items-center gap-2.5">
                <h2 className="font-semibold text-fg text-lg tracking-tight">
                  {files ? "Files" : "Projects"}
                </h2>
                <span className="flex-1" />
                {files ? (
                  <Segmented
                    size="sm"
                    label="Kind of file"
                    value={from}
                    onChange={setFrom}
                    options={FILE_FILTERS}
                  />
                ) : (
                  <Segmented
                    size="sm"
                    label="Kind of project"
                    value={kind}
                    onChange={setKind}
                    options={PROJECT_FILTERS}
                  />
                )}
              </div>
              {!studio ? (
                <Skeleton lines={4} />
              ) : shown.length === 0 && pending.length === 0 ? (
                query ? (
                  <p className="text-faint text-sm">Nothing matches. Clear the search.</p>
                ) : files ? (
                  <EmptyState art="film" title="No files yet">
                    Record in Play or import a file. What you export shows up here too.
                  </EmptyState>
                ) : (
                  <EmptyState
                    art="film"
                    title="No projects yet"
                    action={<Button onClick={() => setPage("make")}>Make something</Button>}
                  >
                    Make something, or change a recording or picture, and it shows up here.
                  </EmptyState>
                )
              ) : (
                <div className="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4">
                  {pending.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => projectId && showInDock(projectId, `session:${s.id}`, s)}
                      className="grid gap-1.5 text-left"
                    >
                      <div className="grid h-52 place-items-center rounded-[var(--radius-card)] border border-line bg-surface">
                        <Making />
                      </div>
                      <span className="truncate font-medium text-fg text-sm">{s.title}</span>
                      <span className="-mt-1 text-2xs text-faint">Agent working</span>
                    </button>
                  ))}
                  {shown.map((i) => (
                    <WorkCard
                      key={i.key}
                      item={i}
                      onOpen={() =>
                        i.media && i.media.kind !== "image" ? onOpen(i.media) : open(i.open)
                      }
                      menu={menu(i)}
                    />
                  ))}
                </div>
              )}
            </section>
          )}
        </div>
      </div>
      <RenameDialog item={renaming} onClose={() => setRenaming(null)} />
      <VersionsDialog item={versionsOf} onClose={() => setVersionsOf(null)} />
    </>
  );
}

/** The Make cards in groups by where the thing goes; ads first and bigger. */
const GROUPS: { label: string; ids: string[]; big?: boolean }[] = [
  { label: "Ads", ids: ["video-ad", "image-ad", "playable-ad"], big: true },
  { label: "Store page", ids: ["store-screenshots", "store-video", "key-art", "icon"] },
  {
    label: "Social & launch",
    ids: ["trailer", "social-clip", "social-post", "event-art", "sound"],
  },
];

function makeGroups(formats: StudioFormat[]) {
  const known = new Set(GROUPS.flatMap((g) => g.ids));
  const groups = GROUPS.map((g) => ({
    label: g.label,
    big: g.big ?? false,
    formats: g.ids.flatMap((id) => formats.filter((f) => f.id === id)),
  }));
  groups.push({ label: "More", big: false, formats: formats.filter((f) => !known.has(f.id)) });
  return groups.filter((g) => g.formats.length > 0);
}

/** A format: its illustrated picture filling the card, the name and one line on top. */
function MakeCard({
  format: f,
  big,
  onClick,
}: {
  format: StudioFormat;
  big: boolean;
  onClick: () => void;
}) {
  const art = cardArt(f.id);
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "group relative isolate overflow-hidden rounded-[var(--radius-sheet)] bg-surface text-left ring-1 ring-line",
        "transition-[transform,box-shadow] duration-[var(--dur-panel)] ease-[var(--ease-out)]",
        "hover:-translate-y-0.5 hover:shadow-[var(--shadow)] hover:ring-line-2 focus-visible:ring-2 focus-visible:ring-iris",
        big ? "aspect-[16/9]" : "aspect-[4/3]",
      )}
    >
      {art ? (
        <img
          src={art}
          alt=""
          className="-z-10 absolute inset-0 size-full object-cover transition-transform duration-[var(--dur-panel)] ease-[var(--ease-out)] group-hover:scale-[1.05]"
        />
      ) : null}
      <div className="-z-10 absolute inset-x-0 bottom-0 h-3/5 bg-gradient-to-t from-chrome/95 via-chrome/60 to-transparent" />
      <div className="absolute inset-x-0 bottom-0 grid gap-0.5 p-3">
        <span className={cn("truncate font-semibold text-fg", big ? "text-base" : "text-sm")}>
          {f.name}
        </span>
        <span className="truncate text-muted text-xs">{f.summary}</span>
      </div>
    </button>
  );
}

/** "Start empty": a blank picture or video, as a card beside the formats. */
function BlankCard({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof ImageIcon;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "grid aspect-[4/3] place-content-center justify-items-center gap-2 rounded-[var(--radius-sheet)] bg-surface text-muted ring-1 ring-line",
        "transition-[transform,box-shadow] duration-[var(--dur-panel)] ease-[var(--ease-out)]",
        "hover:-translate-y-0.5 hover:text-fg hover:shadow-[var(--shadow)] hover:ring-line-2 focus-visible:ring-2 focus-visible:ring-iris",
      )}
    >
      <Icon aria-hidden className="size-7" />
      <span className="font-semibold text-sm">{label}</span>
    </button>
  );
}

/** The "Making…" cover: an agent is on it (no made-up progress). */
function Making() {
  return (
    <div className="grid w-full justify-items-center gap-2 px-6">
      <span className="inline-flex items-center gap-1 text-fg text-xs">
        <Sparkles aria-hidden className="size-3 text-iris" />
        Making…
      </span>
      <div className="h-[3px] w-3/4 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full w-1/3 animate-pulse rounded-full bg-iris" />
      </div>
    </div>
  );
}

/** One item at its real shape: picture, length, Making…, its name and what it is. */
function WorkCard({
  item: i,
  onOpen,
  menu,
}: {
  item: WorkItem;
  onOpen: () => void;
  menu: MenuItem[];
}) {
  const projectId = useProjectId();
  const [hover, setHover] = useState(false);
  const ratio = i.width && i.height ? i.width / i.height : 16 / 9;
  const length = i.media?.durationMs ?? (i.edit ? i.edit.duration / 1000 : undefined);
  const cover = (playing: boolean) => {
    if (!projectId) return null;
    if (i.media?.kind === "image")
      return (
        <img
          src={mediaUrl(projectId, i.media)}
          alt=""
          loading="lazy"
          decoding="async"
          className="size-full object-cover"
        />
      );
    if (i.media?.kind === "video")
      return <Preview src={mediaUrl(projectId, i.media)} playing={playing} />;
    if (i.edit?.cover) return <Preview src={fileUrl(projectId, i.edit.cover)} playing={playing} />;
    if (i.playable) {
      const pic = i.playable.doc.steps.find((s) => s.picture)?.picture;
      const src = pic ? fileUrl(projectId, pic) : cardArt("playable-ad");
      return src ? <img src={src} alt="" className="size-full object-cover" /> : null;
    }
    return (
      <div className="grid size-full place-items-center">
        {i.kind === "sound" ? (
          <Music aria-hidden className="size-8 text-faint" />
        ) : i.kind === "playable" ? (
          <HandIcon aria-hidden className="size-8 text-faint" />
        ) : (
          <Scissors aria-hidden className="size-8 text-faint" />
        )}
      </div>
    );
  };
  const art = cover(hover);
  return (
    <div
      {...dragRef(workRef(i), i.name)}
      className="group grid gap-1.5 [contain-intrinsic-size:auto_240px] [content-visibility:auto]"
      onPointerEnter={() => setHover(true)}
      onPointerLeave={() => setHover(false)}
    >
      <div className="relative grid h-52 place-items-center rounded-[var(--radius-card)] border border-line bg-surface p-3 group-hover:border-line-2">
        <button
          type="button"
          aria-label={`Open ${i.name}`}
          onClick={onOpen}
          style={{ aspectRatio: String(ratio) }}
          className={cn(
            "relative max-h-full max-w-full overflow-hidden rounded-[var(--radius-control)] bg-surface-2",
            ratio >= 1 ? "w-full" : "h-full",
          )}
        >
          {art}
          {i.making ? (
            <div className="absolute inset-0 grid place-items-center bg-scrim">
              <Making />
            </div>
          ) : null}
        </button>
        {length ? (
          <span className="pointer-events-none absolute right-2 bottom-2 rounded-[var(--radius-small)] bg-scrim px-1.5 py-px font-mono text-2xs text-fg tabular-nums">
            {clock(length)}
          </span>
        ) : null}
        <div className="absolute bottom-2 left-2 flex gap-1 opacity-0 transition-opacity duration-[var(--dur-fast)] group-focus-within:opacity-100 group-hover:opacity-100">
          <Menu
            trigger={<IconButton icon={MoreHorizontal} label="More" size="sm" />}
            items={menu}
          />
        </div>
      </div>
      <span className="flex min-w-0 items-center gap-1.5">
        <span className="truncate font-medium text-fg text-sm" title={i.media?.path ?? i.name}>
          {i.name}
        </span>
        {i.edit ? <NewDot kind="edit" id={i.edit.id} /> : null}
        {i.playable ? <NewDot kind="playable" id={i.playable.id} /> : null}
      </span>
      <span className="-mt-1 truncate text-2xs text-faint">
        {i.making ? "Agent working" : i.tag}
      </span>
    </div>
  );
}

/** A video's first frame, loaded once it's on screen; plays muted while hovered. */
export function Preview({ src, playing }: { src: string; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    const io = new IntersectionObserver((e) => {
      if (e.some((x) => x.isIntersecting)) {
        setSeen(true);
        io.disconnect();
      }
    });
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  useEffect(() => {
    const el = ref.current;
    if (!el || !seen) return;
    if (playing) void el.play().catch(() => {});
    else {
      el.pause();
      el.currentTime = 0.05;
    }
  }, [playing, seen]);
  return (
    <video
      ref={ref}
      src={seen ? `${src}#t=0.05` : undefined}
      preload={seen ? "metadata" : "none"}
      muted
      loop
      playsInline
      className="size-full object-cover"
    />
  );
}

/** Every exported size of every version of a design, side by side. */
function VersionsDialog({ item, onClose }: { item: WorkItem | null; onClose: () => void }) {
  const projectId = useProjectId();
  const studio = useStudio();
  const files = item?.media ? versionFiles(studio ?? [], item.media.path) : [];
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(o) => !o && onClose()}
      title={item ? `${item.name}: every version` : "Every version"}
      description={
        files.length
          ? `${files.length} exported file${files.length === 1 ? "" : "s"}, in Studio's Exports.`
          : undefined
      }
      className="max-w-4xl"
      footer={
        <>
          {item ? (
            <Button
              variant="ghost"
              onClick={() => projectId && item && openInStudio(projectId, item.open)}
            >
              Open the design
            </Button>
          ) : null}
          <Button variant="primary" onClick={onClose}>
            Done
          </Button>
        </>
      }
    >
      {files.length === 0 ? (
        <p className="text-muted text-sm">
          Not exported yet. Open the design and press Export to make every size of every version.
        </p>
      ) : (
        <div
          className="grid max-h-[60vh] grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3 overflow-auto"
          data-scroll
        >
          {files.map((m) => (
            <figure key={m.path} className="grid gap-1">
              <div className="grid h-36 place-items-center rounded-[var(--radius-control)] bg-surface-2 p-2">
                {projectId ? (
                  <img
                    src={mediaUrl(projectId, m)}
                    alt=""
                    loading="lazy"
                    className="max-h-full max-w-full object-contain"
                  />
                ) : null}
              </div>
              <figcaption className="truncate font-mono text-2xs text-muted" title={m.path}>
                {m.path.split("/").pop()}
              </figcaption>
              <span className="-mt-1 text-2xs text-faint tabular-nums">
                {m.width && m.height ? `${m.width}×${m.height}` : "size not measured"}
              </span>
            </figure>
          ))}
        </div>
      )}
    </Dialog>
  );
}

function RenameDialog({ item, onClose }: { item: WorkItem | null; onClose: () => void }) {
  const projectId = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const route = useApp((s) => s.route);
  const [name, setName] = useState("");
  useEffect(() => {
    if (item) setName(item.name.replace(/ · /g, " "));
  }, [item]);
  const save = async () => {
    const m = item?.media;
    if (!projectId || !m || !name.trim()) return;
    try {
      const to = await rpc("studio.rename", { project: projectId, path: m.path, name });
      useStudioTabs.getState().replace(projectId, m.path, to);
      if (route.area === "studio" && route.path[1] === m.path)
        navigate("studio", [openKind(m), to]);
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <Dialog
      open={item !== null}
      onOpenChange={(o) => !o && onClose()}
      title="Rename"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()}>
            Rename
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} aria-label="Name" />
      </form>
    </Dialog>
  );
}
