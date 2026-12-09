import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { rpc } from "@/data/core";
import { useStudioEdits } from "@/data/project";
import type { EditSummary } from "@/generated/EditSummary";
import type { StudioMedia } from "@/generated/StudioMedia";
import { EmptyState, Skeleton } from "@/kit";
import { fileUrl } from "@/lib/core";
import type { QuickMark } from "../editor/QuickBar";
import { openInStudio } from "../formats";
import { displayName } from "../items";
import { SaveButtons } from "./parts";

const VideoEditor = lazy(() => import("../editor/VideoEditor"));

/*
 * A video from Studio's files opens straight in the quick video editor. It works on an edit
 * holding just that video, so the file itself never changes: the one the quick editor used for it
 * before (its changes are still there), else one opened and never changed, else a new one. So
 * opening a video doesn't pile up edits (an edit nobody changed isn't listed anywhere). Save keeps
 * the edit (no render); Export makes a video file from it.
 */

interface QuickEditsState {
  /** Per project, the edit the quick editor uses for each video (file → edit id). */
  by: Record<string, Record<string, string>>;
  /** Edit id → its `modified` when last saved. */
  saved: Record<string, number>;
  set: (project: string, path: string, id: string) => void;
  markSaved: (id: string, modified: number) => void;
  forget: (project: string, path: string) => void;
}

const useQuickEdits = create<QuickEditsState>()(
  persist(
    (set) => ({
      by: {},
      saved: {},
      set: (project, path, id) =>
        set((s) => ({ by: { ...s.by, [project]: { ...s.by[project], [path]: id } } })),
      markSaved: (id, modified) => set((s) => ({ saved: { ...s.saved, [id]: modified } })),
      forget: (project, path) =>
        set((s) => {
          const { [path]: _, ...rest } = s.by[project] ?? {};
          return { by: { ...s.by, [project]: rest } };
        }),
    }),
    { name: "mosim.studio.quickEdits" },
  ),
);

/**
 * The edits quick editors are working in: their unsaved changes belong to the video they were
 * opened from, so they aren't listed as work of their own.
 */
export function useQuickEditIds(project: string | null | undefined): ReadonlySet<string> {
  const by = useQuickEdits((s) => (project ? s.by[project] : undefined));
  return useMemo(() => new Set(Object.values(by ?? {})), [by]);
}

/** Edits being made, so a second mount of the same video waits for the first. */
const making = new Map<string, Promise<string>>();

/** The untouched edit holding only `path`, if there is one. */
export function untouchedEdit(edits: readonly EditSummary[], path: string): string | undefined {
  return edits
    .filter((e) => !e.changed && !e.format && e.clips === 1 && e.cover === path)
    .sort((a, b) => b.modified - a.modified)[0]?.id;
}

function editFor(project: string, path: string, edits: readonly EditSummary[]): Promise<string> {
  const used = useQuickEdits.getState().by[project]?.[path];
  const found = edits.some((e) => e.id === used) ? used : untouchedEdit(edits, path);
  if (found) return Promise.resolve(found);
  const key = `${project}|${path}`;
  let p = making.get(key);
  if (!p) {
    p = rpc("studio.editCreate", { project, name: displayName(path), media: [path] }).then(
      (e) => e.id,
    );
    making.set(key, p);
    p.finally(() => making.delete(key)).catch(() => {});
  }
  return p;
}

export function QuickVideo({
  project,
  media,
  head,
}: {
  project: string;
  media: StudioMedia;
  head: HTMLElement | null;
}) {
  const edits = useStudioEdits();
  const [id, setId] = useState<string | null>(null);
  /** Counts Save as: each starts a fresh edit of the video. */
  const [gen, setGen] = useState(0);
  const [saving, setSaving] = useState(false);
  const edit = edits?.find((e) => e.id === id);
  const savedAt = useQuickEdits((s) => (id ? s.saved[id] : undefined));
  const changed = Boolean(edit?.changed && edit.modified !== savedAt);
  const [failed, setFailed] = useState<string | null>(null);
  const [marks, setMarks] = useState<QuickMark[]>([]);
  const loaded = edits !== undefined;

  // biome-ignore lint/correctness/useExhaustiveDependencies: found once per file, once edits load
  useEffect(() => {
    if (!loaded || id) return;
    let live = true;
    editFor(project, media.path, edits ?? [])
      .then((e) => {
        useQuickEdits.getState().set(project, media.path, e);
        if (live) setId(e);
      })
      .catch((e: Error) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [project, media.path, loaded, gen]);

  // A recording's marked moments show on the trim bar.
  useEffect(() => {
    setMarks([]);
    if (!media.marks) return;
    let live = true;
    fetch(fileUrl(project, media.path.replace(/\.[^./]+$/, ".marks.json")))
      .then((r) => (r.ok ? r.json() : { marks: [] }))
      .then((j: { marks?: QuickMark[] }) => live && setMarks(j.marks ?? []))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [project, media.path, media.marks]);

  /**
   * Save keeps the edit as it is (its changes are already in its file; nothing is rendered).
   * Save as makes it work of its own under that name and opens it; the video starts fresh.
   */
  const save = async (name?: string): Promise<boolean> => {
    if (!id || !edit) return false;
    if (!name) {
      useQuickEdits.getState().markSaved(id, edit.modified);
      toast.success("Saved");
      return true;
    }
    setSaving(true);
    try {
      await rpc("studio.editApply", { project, id, ops: [{ op: "rename", name }] });
      useQuickEdits.getState().forget(project, media.path);
      setId(null);
      setGen((g) => g + 1);
      openInStudio(project, { kind: "edit", path: id });
      toast.success(`Saved as ${name}`);
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setSaving(false);
    }
  };
  const quick = {
    marks,
    actions: (
      <SaveButtons
        name={(media.path.split("/").pop() ?? media.path).replace(/\.[^.]+$/, "")}
        canSave={changed && !saving}
        busy={saving}
        onSave={() => void save()}
        onSaveAs={save}
      />
    ),
  };

  if (failed)
    return (
      <EmptyState art="film" title="This video couldn't open">
        {failed}
      </EmptyState>
    );
  if (!id) return <Skeleton lines={6} className="p-8" />;
  return (
    <Suspense fallback={<Skeleton lines={6} className="p-8" />}>
      <VideoEditor key={id} id={id} head={head} quick={quick} />
    </Suspense>
  );
}
