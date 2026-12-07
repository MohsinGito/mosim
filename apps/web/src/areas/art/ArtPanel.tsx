import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { dragRef } from "@/data/attach";
import { rpc } from "@/data/core";
import { useArt, useProjectId, useReleases } from "@/data/project";
import { runJob } from "@/dock/ask";
import type { ArtRequest } from "@/generated/ArtRequest";
import {
  Button,
  Dialog,
  EmptyState,
  Field,
  Illustration,
  Input,
  SearchInput,
  Segmented,
  Skeleton,
  Sketch,
  Spinner,
  Textarea,
} from "@/kit";
import { ImageIcon, Plus } from "@/kit/icons";
import { cn, fileName, plural } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { usePlay } from "@/stores/play";
import { FolderPath, FolderTile } from "../shared/FolderTiles";
import { dirParts, folderExists, openFolder } from "../shared/folders";
import { askKey } from "../shared/TaskAsks";
import { askTitle, type TaskAsk, taskAsks } from "../shared/taskTabs";
import { cover, drawJob } from "./art";
import { type GameImage, useGameImages, useLanding, useOpenMade } from "./images";
import { artUrl, useArtStamps } from "./stamps";

export type ArtShow = "images" | "requests" | "unused";

/**
 * What the game still asks Art for (release tasks' art items, and art still drawing or failed), and
 * art drawn but not used in the game yet.
 */
function useRequests() {
  const art = useArt();
  const releases = useReleases();
  const images = useGameImages(art);
  const landing = useLanding(art, images);
  const asks = useMemo(
    () => taskAsks(releases).filter((a) => a.tab.area === "play" && !a.item.approved),
    [releases],
  );
  const drawing = landing.filter((r) => r.status === "queued" || r.status === "failed");
  const unused = landing.filter((r) => r.status !== "queued" && r.status !== "failed");
  return { images, asks, drawing, unused, count: asks.length + drawing.length };
}

/**
 * The Images tab's options in the bottom panel's head, like Audio's: All, Requests or Unused, the search,
 * and New image.
 */
export function ArtBar({
  show,
  onShow,
  query,
  onQuery,
}: {
  show: ArtShow;
  onShow: (show: ArtShow) => void;
  query: string;
  onQuery: (query: string) => void;
}) {
  const { images, count, unused } = useRequests();
  const openArt = useApp((s) => s.openArt);
  const [creating, setCreating] = useState(false);
  return (
    <>
      <Segmented
        size="sm"
        label="Images"
        value={show}
        onChange={onShow}
        options={[
          { value: "images", label: `All ${images?.length ?? 0}` },
          { value: "requests", label: `Requests ${count}` },
          { value: "unused", label: `Unused ${unused.length}` },
        ]}
      />
      <SearchInput
        value={query}
        onChange={onQuery}
        placeholder={show === "requests" ? "Search requests" : "Search images"}
        className="ml-auto w-40 min-w-24 shrink"
      />
      <Button size="sm" variant="ghost" icon={Plus} onClick={() => setCreating(true)}>
        New image
      </Button>
      <NewRequestDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(req) => {
          setCreating(false);
          openArt(req.id);
          void runJob(drawJob(req));
        }}
      />
    </>
  );
}

/** The tile and its picture box, the same as the Audio tab's. */
const TILE =
  "flex w-full flex-col items-center gap-1 rounded-[var(--radius-card)] border border-line bg-surface-2 p-1.5 hover:border-line-2";
const PREVIEW =
  "relative grid h-16 w-full place-items-center overflow-hidden rounded-[3px] bg-bg-2";

/**
 * Play's Images tab: the game's pictures (or the requests) as small tiles; its options sit in the
 * bottom panel's head (`ArtBar`). A picture opens over Play on a click.
 */
export function ArtPanel({ show, query }: { show: ArtShow; query: string }) {
  const { images, asks, drawing, unused } = useRequests();
  const q = query.trim().toLowerCase();
  // The open folder in the images folder (`rel`'s folders). A search looks in every folder.
  const wanted = usePlay((s) => s.folders.art) ?? [];
  const setAt = (at: string[]) => usePlay.getState().setFolder("art", at);
  if (!images) return <Skeleton lines={3} className="p-3" />;
  if (show === "requests") {
    const shownAsks = asks.filter(
      (a) => !q || `${a.item.text} ${a.task.title}`.toLowerCase().includes(q),
    );
    const shownLanding = drawing.filter(
      (r) => !q || `${r.id} ${r.title}`.toLowerCase().includes(q),
    );
    const total = asks.length + drawing.length;
    return (
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {shownAsks.length + shownLanding.length === 0 ? (
          <EmptyState art="brush" title={q ? "Nothing matches" : "No requests"} compact>
            {q
              ? `Clear the search to see all ${plural(total, "request")}.`
              : "Every picture the game asks for has been made."}
          </EmptyState>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(calc(var(--tile,132px)*0.73),1fr))] gap-2">
            {shownAsks.map((a) => (
              <AskTile key={askKey(a)} ask={a} />
            ))}
            {shownLanding.map((r) => (
              <LandingTile key={r.id} request={r} />
            ))}
          </div>
        )}
      </div>
    );
  }
  if (show === "unused") {
    const shownUnused = unused.filter((r) => !q || `${r.id} ${r.title}`.toLowerCase().includes(q));
    return (
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {shownUnused.length === 0 ? (
          <EmptyState art="brush" title={q ? "Nothing matches" : "Nothing unused"} compact>
            {q
              ? `Clear the search to see all ${plural(unused.length, "picture")}.`
              : "Every drawn picture is in the game."}
          </EmptyState>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(calc(var(--tile,132px)*0.73),1fr))] gap-2">
            {shownUnused.map((r) => (
              <LandingTile key={r.id} request={r} />
            ))}
          </div>
        )}
      </div>
    );
  }
  const dirOf = (i: GameImage) => dirParts(i.rel);
  const at = q || !folderExists(images, dirOf, wanted) ? [] : wanted;
  const view = q
    ? {
        folders: [],
        items: images.filter((i) =>
          `${i.path} ${i.request?.title ?? ""}`.toLowerCase().includes(q),
        ),
      }
    : openFolder(images, dirOf, at);
  const shown = view.items;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {q ? null : <FolderPath root="Images" at={at} onGo={setAt} />}
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2">
        {images.length === 0 ? (
          <EmptyState art="brush" title="No images in the game yet" compact>
            Pictures the game uses show up here.
          </EmptyState>
        ) : shown.length === 0 && view.folders.length === 0 ? (
          <EmptyState art="brush" title="Nothing matches" compact>
            Clear the search to see all {plural(images.length, "image")}.
          </EmptyState>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(calc(var(--tile,132px)*0.73),1fr))] gap-2">
            {view.folders.map((f) => (
              <FolderTile key={f.name} folder={f} onOpen={() => setAt([...at, f.name])} />
            ))}
            {shown.map((i) => (
              <ImageTile key={i.path} image={i} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** A click picks it (Ask Mosim knows it) and opens it in the art viewer. */
function ImageTile({ image: i }: { image: GameImage }) {
  const projectId = useProjectId();
  const select = useApp((s) => s.select);
  const picked = useApp((s) => s.selection?.ref === `asset:${i.rel}`);
  const openMade = useOpenMade();
  useArtStamps();
  return (
    <button
      type="button"
      {...dragRef(`asset:${i.rel}`, fileName(i.path))}
      onClick={() => {
        select({
          ref: `asset:${i.rel}`,
          label: fileName(i.path),
          ...(i.width && i.height ? { detail: `${i.width}×${i.height}` } : {}),
          context: `the picture ${i.path} picked in Play's Images tab`,
        });
        openMade(i);
      }}
      title={`${i.rel}${i.width && i.height ? ` · ${i.width}×${i.height}` : ""}`}
      className={cn(TILE, picked && "border-accent")}
    >
      <div className={cn(PREVIEW, "checker")}>
        {projectId ? (
          <img
            src={artUrl(projectId, i.path)}
            alt={fileName(i.path)}
            loading="lazy"
            draggable={false}
            className="absolute inset-0 size-full object-contain p-1.5"
          />
        ) : null}
      </div>
      <span className="w-full truncate font-mono text-2xs text-muted">{fileName(i.path)}</span>
    </button>
  );
}

/** A release task asking for a picture: opens it over Play to make it. */
function AskTile({ ask }: { ask: TaskAsk }) {
  const route = useApp((s) => s.route);
  const navigate = useApp((s) => s.navigate);
  const { title } = askTitle(ask.item.text);
  return (
    <button
      type="button"
      onClick={() => navigate("play", route.path, { ...route.params, ask: askKey(ask) })}
      title={`${title} · ${ask.task.title} · click to make it`}
      className={cn(TILE, "border-dashed border-warn/50 hover:border-warn")}
    >
      <div className={cn(PREVIEW, "dot-grid text-iris")}>
        <Sketch
          svg={ask.item.sketch}
          className="size-full p-1"
          fallback={<Illustration name="brush" className="w-4/5 text-faint opacity-60" />}
        />
      </div>
      <span className="w-full truncate text-2xs text-warn">{title}</span>
    </button>
  );
}

/** Art still drawing, or drawn but not in the game yet: opens over Play. */
function LandingTile({ request: r }: { request: ArtRequest }) {
  const projectId = useProjectId();
  const openArt = useApp((s) => s.openArt);
  useArtStamps();
  const img = cover(r);
  return (
    <button
      type="button"
      {...dragRef(`art:${r.id}`, r.title)}
      onClick={() => openArt(r.id)}
      title={`${r.title} · ${r.status === "failed" ? "failed, open it to try again" : r.status === "queued" ? "drawing now" : "not in the game yet"}`}
      className={cn(TILE, "border-dashed", r.status === "failed" && "border-bad/50")}
    >
      <div className={cn(PREVIEW, img && "checker")}>
        {img && projectId ? (
          <img
            src={artUrl(projectId, img)}
            alt={r.title}
            loading="lazy"
            draggable={false}
            className="absolute inset-0 size-full object-contain p-1.5"
          />
        ) : r.status === "queued" ? (
          <Spinner className="size-4 text-iris" />
        ) : (
          <Illustration name="brush" className="w-4/5 text-faint opacity-60" />
        )}
      </div>
      <span className="w-full truncate text-2xs text-muted">{r.title}</span>
    </button>
  );
}

function NewRequestDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (req: ArtRequest) => void;
}) {
  const projectId = useProjectId();
  const selection = useApp((s) => s.selection);
  const empty = {
    title: "",
    prompt: "",
    w: "",
    h: "",
    folder: "",
    target: "",
    for: "",
    node: "",
    under: "",
    meaning: "",
  };
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: prefill once per open
  useEffect(() => {
    if (!open) return;
    const ref = selection?.ref.split("@")[0];
    setF({ ...empty, for: ref?.startsWith("ui:") || ref?.startsWith("actor:") ? ref : "" });
  }, [open]);
  const set = (k: keyof typeof empty) => (e: { target: { value: string } }) =>
    setF((x) => ({ ...x, [k]: e.target.value }));
  const w = Number(f.w);
  const h = Number(f.h);
  const create = async () => {
    if (!projectId) return;
    setBusy(true);
    try {
      const req = await rpc("art.create", {
        project: projectId,
        request: {
          id: "",
          title: f.title.trim(),
          prompt: f.prompt.trim(),
          size: w > 0 && h > 0 ? [w, h] : null,
          slot: {
            for: f.for.trim() || null,
            node: f.node.trim() || null,
            under: f.under.trim() || null,
            meaning: f.meaning.trim() || null,
          },
          folder: f.folder.trim() || null,
          target: f.target.trim() || null,
        },
      });
      toast.success(`Requested ${req.title}`);
      onCreated(req);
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
          <ImageIcon className="size-4 text-accent" /> New art request
        </span>
      }
      description="Say what to draw and the slot it fills. The slot stops art that fights the layout."
      className="w-[min(620px,92vw)]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" loading={busy} disabled={!f.prompt.trim()} onClick={create}>
            Request
          </Button>
        </>
      }
    >
      <div className="grid gap-3 p-4">
        <div className="grid grid-cols-[1fr_90px_90px] gap-2">
          <Field label="Title">
            <Input value={f.title} onChange={set("title")} placeholder="Gem icon" autoFocus />
          </Field>
          <Field label="Width">
            <Input value={f.w} onChange={set("w")} inputMode="numeric" placeholder="128" />
          </Field>
          <Field label="Height">
            <Input value={f.h} onChange={set("h")} inputMode="numeric" placeholder="128" />
          </Field>
        </div>
        <Field label="Prompt">
          <Textarea
            rows={4}
            value={f.prompt}
            onChange={set("prompt")}
            placeholder="A faceted blue gem, thick outline, transparent background."
          />
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Slot · for">
            <Input value={f.for} onChange={set("for")} placeholder="ui:shop" />
          </Field>
          <Field label="Slot · node">
            <Input value={f.node} onChange={set("node")} placeholder="Row/Icon" />
          </Field>
          <Field label="What sits on top">
            <Input value={f.under} onChange={set("under")} placeholder="the price text" />
          </Field>
          <Field label="What it must mean">
            <Input value={f.meaning} onChange={set("meaning")} placeholder="premium currency" />
          </Field>
          <Field label="Folder">
            <Input value={f.folder} onChange={set("folder")} placeholder="icons" />
          </Field>
          <Field label="Goes to (images folder)">
            <Input value={f.target} onChange={set("target")} placeholder="ui/gem.png" />
          </Field>
        </div>
      </div>
    </Dialog>
  );
}
