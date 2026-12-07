import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { boxIn, Commentable, placeWords, type Surface, useComments, whereOn } from "@/comments";
import { MOSIM_FILE, setRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useProjectId } from "@/data/project";
import { askMosim } from "@/dock/ask";
import { chatKey, useDock } from "@/dock/store";
import type { ArtRequest } from "@/generated/ArtRequest";
import { Button, ContextMenu, EmptyState, IconButton, type MenuItem, Resizable } from "@/kit";
import { Clapperboard, Layers, Pencil, Sparkles } from "@/kit/icons";
import { cn, fileName } from "@/lib/utils";
import { PictureEditor } from "@/picture/PictureEditor";
import { useApp } from "@/stores/app";
import { useAssetMenu } from "../shared/AssetMenu";
import type { Job } from "../shared/JobDialog";
import { ArtViewer, type Board } from "./ArtViewer";
import { characterIdFor, cover, drawJob } from "./art";
import { artUrl, useArtStamps } from "./stamps";

/**
 * The filmstrip picture straight above (`dir` -1) or below (1) `path`, as laid out on screen
 * (the grid's columns follow the strip's width): the nearest one across in the next row.
 */
function gridNeighbour(path: string, dir: -1 | 1): string | undefined {
  const thumbs = [...document.querySelectorAll<HTMLElement>("[data-art-thumb]")];
  const from = thumbs.find((t) => t.dataset.artThumb === path)?.getBoundingClientRect();
  if (!from) return undefined;
  const rows = thumbs
    .map((t) => ({ path: t.dataset.artThumb, box: t.getBoundingClientRect() }))
    .filter(({ box }) => (dir > 0 ? box.top > from.bottom - 1 : box.bottom < from.top + 1));
  if (rows.length === 0) return undefined;
  const rowTop =
    dir > 0 ? Math.min(...rows.map((r) => r.box.top)) : Math.max(...rows.map((r) => r.box.top));
  const centre = (b: DOMRect) => b.left + b.width / 2;
  return rows
    .filter((r) => Math.abs(r.box.top - rowTop) < 2)
    .sort(
      (a, b) => Math.abs(centre(a.box) - centre(from)) - Math.abs(centre(b.box) - centre(from)),
    )[0]?.path;
}

/**
 * One request open on a canvas: its versions down the left, the chosen image on the canvas
 * (optionally beside the version before it) with a short read-out bottom right. Changes are asked
 * in the Make dock, which gets the request and the open image as its selection.
 */
export function ArtEditor({
  request: r,
  plain = false,
  image: wanted,
  onImage,
  onClose,
  onJob,
  title,
}: {
  request: ArtRequest;
  /** A picture no request made: shown alone, no versions, request details or art agent edit. */
  plain?: boolean;
  /** The image to show (else the newest). */
  image: string | undefined;
  onImage: (path: string) => void;
  /** Esc (not while typing). */
  onClose: () => void;
  onJob: (job: Job) => void;
  /** First in the picture editor's bar (Studio: the work's name). */
  title?: ReactNode;
}) {
  const projectId = useProjectId();
  useArtStamps();
  const navigate = useApp((s) => s.navigate);
  const select = useApp((s) => s.select);
  const all = useMemo(
    () => [...r.versions.flatMap((v) => v.images), ...r.references],
    [r.versions, r.references],
  );
  const img = wanted && all.includes(wanted) ? wanted : cover(r);
  const at = r.versions.findIndex((v) => img !== undefined && v.images.includes(img));
  const version = r.versions[at];
  const before = r.versions[at + 1];
  const beforeImg = before?.images[version?.images.indexOf(img ?? "") ?? 0] ?? before?.images[0];
  const [compare, setCompare] = useState(false);
  const [measured, setMeasured] = useState<[number, number] | null>(null);
  const onSaved = useCallback((p: string) => onImage(p), [onImage]);
  // A version's picture, or a Studio picture opened on its own, opens in the picture editor.
  const editable =
    img !== undefined && (version !== undefined || (plain && img.startsWith(".mosim/studio/")));

  // biome-ignore lint/correctness/useExhaustiveDependencies: reset when the image changes
  useEffect(() => setMeasured(null), [img]);

  const shownAs = version ? `v${version.version}` : "reference";
  useEffect(() => {
    select({
      ref: `art:${r.id}`,
      label: r.title,
      detail: [r.size ? `${r.size[0]}×${r.size[1]}` : null, `v${r.version}`, r.status]
        .filter(Boolean)
        .join(" · "),
      ...(img
        ? {
            context: `the image open in the Art editor: ${img} (${shownAs}${
              measured ? `, ${measured[0]}×${measured[1]} px` : ""
            })`,
          }
        : {}),
    });
  }, [r.id, r.title, r.size, r.version, r.status, select, img, shownAs, measured]);

  // Esc closes; ← and → step through the pictures in the filmstrip's order (not while typing).
  const step = useCallback(
    (by: number) => {
      const i = img ? all.indexOf(img) : -1;
      const next = all[Math.min(Math.max(i + by, 0), all.length - 1)];
      if (next && next !== img) onImage(next);
    },
    [all, img, onImage],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest("input, textarea, [contenteditable=true], [role=dialog]")) return;
      if (e.key === "Escape") {
        // Esc ends comment mode first (doc 32).
        if (!useComments.getState().on) onClose();
      } else if (e.metaKey || e.altKey || e.ctrlKey) {
        return;
      } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();
        step(e.key === "ArrowLeft" ? -1 : 1);
      } else if ((e.key === "ArrowUp" || e.key === "ArrowDown") && img) {
        e.preventDefault();
        const next = gridNeighbour(img, e.key === "ArrowUp" ? -1 : 1);
        if (next) onImage(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, step, img, onImage]);

  const boards: Board[] =
    img && projectId
      ? [
          ...(compare && beforeImg && before
            ? [
                {
                  key: `b:${beforeImg}`,
                  src: artUrl(projectId, beforeImg),
                  name: `v${before.version}`,
                },
              ]
            : []),
          {
            key: img,
            src: artUrl(projectId, img),
            name: version ? `v${version.version} · ${fileName(img)}` : fileName(img),
            primary: true,
          },
        ]
      : [];

  return (
    <div className="flex min-h-0 flex-1">
      {plain ? null : <Filmstrip request={r} selected={img} onSelect={onImage} />}

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        {img && projectId ? (
          (() => {
            const compareButton = before ? (
              <IconButton
                icon={Layers}
                label={`Compare with v${before.version}`}
                active={compare}
                onClick={() => setCompare((c) => !c)}
              />
            ) : null;
            const info = (
              <InfoBox
                request={r}
                plain={plain}
                img={img}
                version={version?.version}
                measured={measured}
                onAnimate={async () => {
                  // Straight to the Animation tab's Scene, with this picture as the master.
                  const id = characterIdFor(r, img);
                  try {
                    const made = await rpc("anim.fromArt", { project: projectId, id, image: img });
                    navigate("characters", [made.id, "scene"]);
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
                onEdit={() => {
                  // A new chat on this image, with the art agent: what is typed next changes it.
                  const chat = chatKey(projectId, `art:${r.id}`, "art");
                  useDock.getState().newChat(chat);
                  useDock.getState().show(chat);
                  askMosim({
                    section: "art",
                    job: "change",
                    title: "Edit",
                    task: "",
                    ask: "What should change?",
                    item: r.id,
                  });
                }}
              />
            );
            const comment = plain ? undefined : { request: r.id, title: r.title, image: img };
            return editable && !compare ? (
              <PictureEditor
                key={img}
                project={projectId}
                image={img}
                asked={r.size ? [r.size[0], r.size[1]] : null}
                info={info}
                extra={compareButton}
                title={title}
                onMeasured={setMeasured}
                overlay={
                  comment
                    ? ({ box, size }) => (
                        <Commentable surface={pictureSurface(comment, box, size)} />
                      )
                    : undefined
                }
                onSaved={onSaved}
              />
            ) : (
              <ArtViewer
                boards={boards}
                onMeasured={setMeasured}
                bar={compareButton}
                info={info}
                {...(comment ? { comment } : {})}
              />
            );
          })()
        ) : (
          <EmptyState
            art="brush"
            title="Not drawn yet"
            action={
              <Button variant="iris" icon={Sparkles} onClick={() => onJob(drawJob(r))}>
                Draw
              </Button>
            }
          >
            Draw it, or edit the prompt in the request first.
          </EmptyState>
        )}
      </div>
    </div>
  );
}

/** Comments drawn on the picture in the editor say which of its pixels. */
function pictureSurface(
  c: { request: string; title: string; image: string },
  box: () => HTMLElement | null,
  size: [number, number],
): Surface {
  return {
    label: `the picture ${c.image}`,
    key: `art:${c.request}:${c.image}`,
    resolve: (b) => {
      const el = box();
      const at = el ? boxIn(el, size, b) : null;
      return {
        what: at ? `${placeWords(at, size)} of ${c.title}` : c.title,
        detail: [
          `The picture \`${c.image}\` (${size[0]}×${size[1]} px) of the art request \`art:${c.request}\` ("${c.title}").`,
          at ? `Where: ${whereOn(at, size)}.` : "Where: beside the picture, not on it.",
        ],
        refs: [`art:${c.request}`],
      };
    },
  };
}

function Filmstrip({
  request: r,
  selected,
  onSelect,
}: {
  request: ArtRequest;
  selected: string | undefined;
  onSelect: (path: string) => void;
}) {
  const projectId = useProjectId();
  const menu = useAssetMenu();
  const menuFor = (image: string) =>
    menu.items({
      name: fileName(image),
      path: image,
      refs: [],
      onDelete: () =>
        projectId
          ? rpc("art.image.delete", { project: projectId, id: r.id, image })
          : Promise.resolve(),
    });
  return (
    <Resizable
      as="aside"
      id="art.versions"
      edge="right"
      size={184}
      min={140}
      max={480}
      className="flex flex-col gap-5 overflow-auto border-r border-line bg-surface p-3"
    >
      {r.versions.length === 0 ? (
        <p className="text-xs text-faint">Versions show here once drawn.</p>
      ) : (
        r.versions.map((v) => (
          <section key={v.version} className="grid gap-2">
            <h3 className="flex items-center gap-1.5 text-xs text-muted">
              <span className="font-mono text-fg">v{v.version}</span>
              {v.version === r.version ? <span className="text-faint">current</span> : null}
              <span className="ml-auto text-faint tabular-nums">{v.images.length}</span>
            </h3>
            <Thumbs images={v.images} selected={selected} onSelect={onSelect} menuFor={menuFor} />
          </section>
        ))
      )}
      {r.references.length > 0 ? (
        <section className="grid gap-2 border-t border-line pt-4">
          <h3 className="text-xs text-muted">References</h3>
          <Thumbs images={r.references} selected={selected} onSelect={onSelect} menuFor={menuFor} />
        </section>
      ) : null}
      {menu.dialog}
    </Resizable>
  );
}

function Thumbs({
  images,
  selected,
  onSelect,
  menuFor,
}: {
  images: string[];
  selected: string | undefined;
  onSelect: (path: string) => void;
  menuFor: (path: string) => (MenuItem | "separator")[];
}) {
  const projectId = useProjectId();
  useArtStamps();
  if (!projectId) return null;
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(72px,1fr))] gap-1.5">
      {images.map((p) => (
        <ContextMenu key={p} items={menuFor(p)}>
          <button
            type="button"
            title={fileName(p)}
            draggable
            onDragStart={(e) => {
              setRef(e.dataTransfer, `file:${p}`, fileName(p));
              e.dataTransfer.setData(MOSIM_FILE, p);
            }}
            onClick={() => onSelect(p)}
            data-art-thumb={p}
            ref={p === selected ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
            className={cn(
              "checker relative aspect-square overflow-hidden rounded-[var(--radius-control)] border border-line transition-shadow duration-[var(--dur-fast)] hover:border-line-2",
              p === selected && "border-transparent ring-2 ring-accent",
            )}
          >
            <img
              src={artUrl(projectId, p)}
              alt={fileName(p)}
              loading="lazy"
              draggable={false}
              className="absolute inset-0 size-full object-contain p-1"
            />
          </button>
        </ContextMenu>
      ))}
    </div>
  );
}

/** The image in a few lines (name, state, resolution), like an engine's preview stats. */
function InfoBox({
  request: r,
  plain,
  img,
  version,
  measured,
  onAnimate,
  onEdit,
}: {
  request: ArtRequest;
  plain: boolean;
  img: string;
  version: number | undefined;
  measured: [number, number] | null;
  onAnimate: () => Promise<void>;
  onEdit: () => void;
}) {
  const [animating, setAnimating] = useState(false);
  const off = measured && r.size && (measured[0] !== r.size[0] || measured[1] !== r.size[1]);
  const rows: [string, ReactNode][] = [
    ["Resolution", measured ? `${measured[0]} × ${measured[1]}` : "not measured"],
    ...(plain
      ? [["Folder", r.folder] as [string, ReactNode]]
      : ([
          [
            "Asked",
            <span key="asked" className={cn(off && "text-warn")}>
              {r.size ? `${r.size[0]} × ${r.size[1]}` : "not set"}
            </span>,
          ],
          ["Version", version ? `v${version} of ${r.versions.length}` : "reference"],
          ["Folder", r.folder],
          ...(r.target ? [["Goes to", r.target] as [string, ReactNode]] : []),
        ] as [string, ReactNode][])),
  ];
  return (
    <div className="grid w-60 gap-2 rounded-[var(--radius-sheet)] border border-line-2 bg-surface/95 p-3 shadow-float">
      <div className="grid gap-0.5">
        <span className="truncate text-sm font-medium text-fg" title={r.title}>
          {r.title}
        </span>
        <span className="truncate font-mono text-2xs text-faint" title={img}>
          {fileName(img)}
        </span>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 font-mono text-2xs tabular-nums">
        {rows.map(([k, v]) => (
          <Fragment key={k}>
            <dt className="text-faint">{k}</dt>
            <dd className="truncate text-right text-muted">{v}</dd>
          </Fragment>
        ))}
      </dl>
      <div className="grid grid-cols-2 gap-2">
        <Button
          size="sm"
          icon={Clapperboard}
          loading={animating}
          title="Open it in Animation, on its scene"
          onClick={() => {
            setAnimating(true);
            void onAnimate().finally(() => setAnimating(false));
          }}
        >
          Animate
        </Button>
        {plain ? null : (
          <Button size="sm" variant="iris" icon={Pencil} onClick={onEdit}>
            Edit
          </Button>
        )}
      </div>
    </div>
  );
}
