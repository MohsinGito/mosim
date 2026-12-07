import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { usePlayables, useProject, useProjectId, useStudio, useStudioEdits } from "@/data/project";
import { runJob } from "@/dock/ask";
import type { StudioMedia } from "@/generated/StudioMedia";
import type { StudioProject } from "@/generated/StudioProject";
import { AreaHeader, Button, EmptyState, Skeleton } from "@/kit";
import { Clapperboard, FolderOpen, HandIcon, ImageIcon, Music, Scissors } from "@/kit/icons";
import { fileUrl } from "@/lib/core";
import { ago } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { ArtEditor } from "../art/ArtEditor";
import { plainArt } from "../art/images";
import { OpenTabs } from "../shared/OpenTabs";
import { clock, displayName, type OpenFile, openKind, sizeLabel, useStudioTabs } from "./items";
import { Library, mediaUrl } from "./Library";
import { bytes } from "./model";
import { PageTabs } from "./PageTabs";
import { QuickPicture } from "./quick/QuickPicture";
import { QuickVideo } from "./quick/QuickVideo";

/*
 * Studio (plans `studio-video`, `studio-content`): a home with every picture, video, sound, video
 * edit and playable ad, with what you open as tabs beside it. Recordings and imports open in quick
 * editors (a few big tools, like a phone's); work made in Studio opens with every tool: pictures in
 * the picture editor, edits in the video editor (its own code chunk). Sounds open in a player. Routes: `studio` (library),
 * `studio/<picture|video|sound>/<path>`, `studio/edit/<id>`, `studio/playable/<id>`.
 */

const KINDS = ["picture", "video", "sound", "edit", "playable"] as const;
const VideoEditor = lazy(() => import("./editor/VideoEditor"));
const PlayableEditor = lazy(() => import("./playable/PlayableEditor"));

export default function StudioArea() {
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const projectId = useProjectId();
  const studio = useStudio();
  const edits = useStudioEdits();
  const playables = usePlayables();
  const tabs = useStudioTabs((s) => (projectId ? s.open[projectId] : undefined)) ?? [];
  /** Where the open edit puts its own buttons (saved state, undo, record). */
  const [head, setHead] = useState<HTMLDivElement | null>(null);
  const [kind, path] = route.path;
  const open: OpenFile | undefined =
    path && KINDS.includes(kind as OpenFile["kind"])
      ? { kind: kind as OpenFile["kind"], path }
      : undefined;

  // A file opened by address (a link, a toast) gets its tab.
  useEffect(() => {
    if (projectId && open) useStudioTabs.getState().add(projectId, open);
  }, [projectId, open?.kind, open?.path, open]);

  const media = useCallback(
    (p: string) => studio?.flatMap((s) => s.media).find((m) => m.path === p),
    [studio],
  );
  const openMedia = useCallback(
    (m: StudioMedia) => navigate("studio", [openKind(m), m.path]),
    [navigate],
  );
  const close = (p: string) => {
    if (!projectId) return;
    const i = tabs.findIndex((t) => t.path === p);
    useStudioTabs.getState().remove(projectId, p);
    if (open?.path !== p) return;
    const next = tabs[i + 1] ?? tabs[i - 1];
    if (next && next.path !== p) navigate("studio", [next.kind, next.path]);
    else navigate("studio", []);
  };

  /** A tab's rename: a file is renamed on disk (its tab follows), an edit by its own name. */
  const rename = async (t: OpenFile, name: string) => {
    if (!projectId) return;
    try {
      if (t.kind === "edit") {
        await rpc("studio.editApply", {
          project: projectId,
          id: t.path,
          ops: [{ op: "rename", name }],
        });
        return;
      }
      const to = await rpc("studio.rename", { project: projectId, path: t.path, name });
      useStudioTabs.getState().replace(projectId, t.path, to);
      if (open?.path === t.path) navigate("studio", [t.kind, to]);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const current =
    open && open.kind !== "edit" && open.kind !== "playable" ? media(open.path) : undefined;
  const tabLabel = (t: OpenFile) =>
    t.kind === "edit"
      ? (edits?.find((e) => e.id === t.path)?.name ?? displayName(t.path))
      : t.kind === "playable"
        ? playables?.find((p) => p.id === t.path)?.doc.name || displayName(t.path)
        : displayName(t.path);
  return (
    <>
      <AreaHeader
        tabs={
          <OpenTabs
            label="Open files"
            home={!open}
            onHome={() => navigate("studio", [])}
            tabs={tabs.map((t) => ({
              key: t.path,
              label: tabLabel(t),
              title: t.kind === "edit" || t.kind === "playable" ? tabLabel(t) : t.path,
              icon:
                t.kind === "picture"
                  ? ImageIcon
                  : t.kind === "video"
                    ? Clapperboard
                    : t.kind === "edit"
                      ? Scissors
                      : t.kind === "playable"
                        ? HandIcon
                        : Music,
              on: open?.path === t.path,
              onClick: () => navigate("studio", [t.kind, t.path]),
              onClose: () => close(t.path),
              onRename: t.kind === "playable" ? undefined : (name: string) => void rename(t, name),
            }))}
          />
        }
        actions={
          open?.kind === "edit" || open?.kind === "playable" || open?.kind === "video" ? (
            <div ref={setHead} className="contents" />
          ) : undefined
        }
      />
      {!open ? (
        <Library onOpen={openMedia} />
      ) : open.kind === "edit" ? (
        <Suspense fallback={<Skeleton lines={6} className="p-8" />}>
          <VideoEditor key={open.path} id={open.path} head={head} />
        </Suspense>
      ) : open.kind === "playable" ? (
        projectId ? (
          <Suspense fallback={<Skeleton lines={6} className="p-8" />}>
            <PlayableEditor key={open.path} project={projectId} id={open.path} head={head} />
          </Suspense>
        ) : null
      ) : !studio ? null : !current ? (
        <EmptyState
          art="film"
          title="This file isn't in Studio anymore"
          action={<Button onClick={() => close(open.path)}>Close it</Button>}
        >
          It was deleted, renamed or moved.
        </EmptyState>
      ) : open.kind === "video" ? (
        projectId ? (
          <QuickVideo key={current.path} project={projectId} media={current} head={head} />
        ) : null
      ) : open.kind === "picture" && projectId && isFile(studio, current.path) ? (
        <QuickPicture
          key={current.path}
          project={projectId}
          image={current.path}
          onSaved={(to) => {
            useStudioTabs.getState().replace(projectId, current.path, to);
            navigate("studio", ["picture", to]);
          }}
        />
      ) : open.kind === "picture" ? (
        <PictureView
          key={current.path}
          media={current}
          set={studio.find((s) => s.media.some((m) => m.path === current.path))}
          onSaved={(to) => {
            if (!projectId) return;
            useStudioTabs.getState().add(projectId, { kind: "picture", path: to });
            navigate("studio", ["picture", to]);
          }}
          onClose={() => navigate("studio", [])}
        />
      ) : (
        <PlayerView key={current.path} media={current} />
      )}
    </>
  );
}

/** A recording, import or export (Studio's files), not a project: it opens in a quick editor. */
function isFile(studio: readonly StudioProject[], path: string): boolean {
  const set = studio.find((s) => s.media.some((m) => m.path === path));
  return set?.id === "captures" || set?.id === "imports" || set?.id === "exports";
}

/** A picture in the picture editor, saved in place (or as a new picture beside it). */
function PictureView({
  media,
  set,
  onSaved,
  onClose,
}: {
  media: StudioMedia;
  /** The Studio folder it's in: a design's work shows its pictures as tabs. */
  set: StudioProject | undefined;
  onSaved: (path: string) => void;
  onClose: () => void;
}) {
  const projectId = useProjectId();
  const navigate = useApp((s) => s.navigate);
  const request = plainArt(`file:${media.path}`);
  if (!request) return null;
  return (
    <div className="flex min-h-0 flex-1">
      <ArtEditor
        request={request}
        plain
        title={
          projectId && set?.kind === "design" ? (
            <PageTabs
              project={projectId}
              set={set}
              open={media}
              onOpen={(p) => {
                // The open tab follows: one Studio tab per work, its pictures inside.
                useStudioTabs.getState().replace(projectId, media.path, p);
                navigate("studio", ["picture", p]);
              }}
            />
          ) : undefined
        }
        image={media.path}
        onImage={(p) => {
          if (p !== media.path) onSaved(p);
        }}
        onClose={onClose}
        onJob={(j) => void runJob(j)}
      />
    </div>
  );
}

interface Mark {
  t: number;
  label: string;
  auto?: boolean;
}

/** A video or sound: the player, what it is, and a recording's marked moments. */
function PlayerView({ media: m }: { media: StudioMedia }) {
  const projectId = useProjectId();
  const project = useProject();
  const player = useRef<HTMLVideoElement & HTMLAudioElement>(null);
  const [marks, setMarks] = useState<Mark[]>([]);
  useEffect(() => {
    setMarks([]);
    if (!projectId || !m.marks) return;
    let live = true;
    fetch(fileUrl(projectId, m.path.replace(/\.[^./]+$/, ".marks.json")))
      .then((r) => (r.ok ? r.json() : { marks: [] }))
      .then((j: { marks?: Mark[] }) => live && setMarks(j.marks ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [projectId, m.path, m.marks]);
  if (!projectId) return null;
  const src = mediaUrl(projectId, m);
  const rows: [string, string][] = [
    ["Length", m.durationMs ? clock(m.durationMs) : "not measured"],
    ...(m.kind === "video"
      ? ([
          ["Size", m.width && m.height ? `${m.width} × ${m.height}` : "not measured"],
          ["Frames per second", m.fps ? String(m.fps) : "not measured"],
          ["Sound", m.hasAudio === undefined ? "not measured" : m.hasAudio ? "yes" : "none"],
        ] as [string, string][])
      : []),
    ["File", bytes(Number(m.bytes))],
    ["Saved", ago(m.modified)],
  ];
  const seek = (t: number) => {
    const el = player.current;
    if (!el) return;
    el.currentTime = t;
    void el.play().catch(() => {});
  };
  return (
    <div className="flex min-h-0 flex-1">
      <div className="grid min-h-0 min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] place-items-center bg-bg-2 p-6">
        {m.kind === "video" ? (
          // biome-ignore lint/a11y/useMediaCaption: game recordings have no captions
          <video
            ref={player}
            src={src}
            controls
            autoPlay
            playsInline
            className="max-h-full max-w-full rounded-[var(--radius-card)] bg-bg shadow-float"
          />
        ) : (
          <div className="grid w-full max-w-xl justify-items-center gap-4">
            <Music aria-hidden className="size-16 text-faint" />
            {/* biome-ignore lint/a11y/useMediaCaption: music and sounds have no captions */}
            <audio ref={player} src={src} controls className="w-full" />
          </div>
        )}
      </div>
      <aside className="flex w-72 shrink-0 flex-col gap-4 overflow-auto border-line border-l p-4">
        <div className="grid gap-0.5">
          <span className="truncate font-medium text-fg text-sm">{displayName(m.path)}</span>
          <span className="truncate font-mono text-2xs text-faint" title={m.path}>
            {m.path.split("/").pop()}
          </span>
        </div>
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-xs">
          {rows.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="text-faint">{k}</dt>
              <dd className="truncate text-right text-muted tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
        {m.kind === "video" && sizeLabel(m) ? (
          <p className="text-2xs text-faint">Read from the file's own information.</p>
        ) : null}
        {marks.length ? (
          <section className="grid gap-1">
            <h3 className="font-semibold text-2xs text-faint uppercase tracking-wide">
              Marked moments
            </h3>
            {marks.map((k) => (
              <button
                key={`${k.t}-${k.label}`}
                type="button"
                onClick={() => seek(k.t)}
                className="flex items-center gap-2 rounded-[var(--radius-control)] px-2 py-1 text-left text-sm hover:bg-surface-3"
              >
                <span className="font-mono text-2xs text-faint tabular-nums">
                  {clock(k.t * 1000)}
                </span>
                <span className="truncate text-fg">{k.label}</span>
                {k.auto ? <span className="ml-auto text-2xs text-faint">auto</span> : null}
              </button>
            ))}
          </section>
        ) : null}
        {project && window.mosim ? (
          <Button
            size="sm"
            variant="ghost"
            icon={FolderOpen}
            onClick={() => void window.mosim?.reveal(`${project.root}/${m.path}`)}
          >
            Show in folder
          </Button>
        ) : null}
      </aside>
    </div>
  );
}
