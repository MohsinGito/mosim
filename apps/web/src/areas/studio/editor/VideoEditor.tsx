import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { useProjectId, useStudio, useStudioEdits } from "@/data/project";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { EditState } from "@/generated/EditState";
import { Button, EmptyState, FloatDivider, IconButton, Skeleton } from "@/kit";
import { Redo2, Undo2, Upload } from "@/kit/icons";
import { splitOps } from "../engine/drag";
import type { Engine } from "../engine/engine";
import { applyAll, clipEnd, docDuration, fillDoc, OpError } from "../engine/ops";
import { importFile } from "../Library";
import {
  type Copied,
  canGroup,
  copyClips,
  duplicateOps,
  find,
  freezeOps,
  freshIds,
  groupOps,
  newClip,
  pasteOps,
  placeOps,
  STILL,
  TEXT_STYLES,
  textClip,
  ungroupOps,
} from "./actions";
import {
  type AddOptions,
  type EditorApi,
  EditorContext,
  type Facet,
  type InOut,
  type Tool,
} from "./context";
import { ExportView } from "./ExportView";
import { Inspector } from "./Inspector";
import { keyAware } from "./keyframes";
import { QuickBar, type QuickMark } from "./QuickBar";
import { Shelf } from "./Shelf";
import { Stage } from "./Stage";
import { TimelineCanvas } from "./TimelineCanvas";

/*
 * The video editor (plan `studio-video`, Phases 3–4): the shelf, the stage, the inspector and the
 * timeline from the mockup (`.mockups/studio-video.html`). Every change is an op: applied here at
 * once, then sent to the core, whose answer is the truth (and the undo history). Loaded as its
 * own code chunk.
 */

/** Clips copied with ⌘C (kept while Mosim runs, across edits). */
let clipboard: Copied | null = null;

export default function VideoEditor({
  id,
  head,
  quick,
}: {
  id: string;
  head: HTMLElement | null;
  /**
   * The quick editor (a video opened from Studio's files): the picture and a few big tools under
   * it, no shelf, inspector or timeline; undo and its own buttons (Save, Save as) in the header.
   */
  quick?: { marks: readonly QuickMark[]; actions: ReactNode } | undefined;
}) {
  const projectId = useProjectId();
  const studio = useStudio();
  const [doc, setDoc] = useState<EditDoc | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [engine, setEngine] = useState<Engine | null>(null);
  const [facet, setFacet] = useState<Facet>("frame");
  // Every tool is always shown (keyframes, scopes, mixer, trims).
  const pro = true;
  const [mixer, setMixer] = useState(false);
  const [range, setRange] = useState<InOut>({ in: null, out: null });
  // J K L: shuttle backwards and forwards at 1×, 2×, 4×, 8× (K stops).
  const shuttle = useRef<{ rate: number; raf: number; last: number }>({ rate: 0, raf: 0, last: 0 });
  const stopShuttle = useCallback(() => {
    cancelAnimationFrame(shuttle.current.raf);
    shuttle.current.rate = 0;
  }, []);
  const [tool, setTool] = useState<Tool>("select");
  /** The top bar's middle, where the timeline puts its tools. */
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null);
  /** The top bar's view buttons (safe areas, quality…), from the stage. */
  const [viewBar, setViewBar] = useState<HTMLElement | null>(null);
  /** The export screen is up (the editor stays mounted under it, so the engine keeps its place). */
  const [exporting, setExporting] = useState<number | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const inflight = useRef(0);
  const docRef = useRef<EditDoc | null>(null);
  docRef.current = doc;
  /** The core's change number of the copy shown. */
  const rev = useRef(-1);

  // Load the edit.
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    setDoc(null);
    setFailed(null);
    rpc("studio.edit", { project: projectId, id })
      .then((s) => {
        if (!live) return;
        rev.current = s.rev;
        setDoc(fillDoc(s.doc));
      })
      .catch((e: Error) => live && setFailed(e.message));
    return () => {
      live = false;
    };
  }, [projectId, id]);

  useEffect(() => {
    if (engine && doc) engine.setDoc(doc);
  }, [engine, doc]);

  // Picked clips that are gone (undo, another window) drop out of the selection.
  useEffect(() => {
    if (!doc) return;
    const ids = new Set(doc.tracks.flatMap((t) => t.clips.map((c) => c.id)));
    setSelected((s) =>
      [...s].every((x) => ids.has(x)) ? s : new Set([...s].filter((x) => ids.has(x))),
    );
  }, [doc]);

  /** The core's answer replaces the local copy once nothing else is on its way. */
  const settle = useCallback((s: EditState) => {
    if (inflight.current === 0) {
      rev.current = s.rev;
      setDoc(fillDoc(s.doc));
    }
  }, []);

  // Changed elsewhere (an agent's `mosim video`, another window): take the core's copy.
  const modified = useStudioEdits()?.find((e) => e.id === id)?.modified;
  useEffect(() => {
    if (!projectId || modified === undefined) return;
    queue.current = queue.current.then(async () => {
      if (inflight.current > 0) return;
      const s = await rpc("studio.edit", { project: projectId, id }).catch(() => null);
      if (s && s.rev !== rev.current && inflight.current === 0) settle(s);
    });
  }, [projectId, id, modified, settle]);

  const apply = useCallback(
    (raw: EditOp[]) => {
      const d = docRef.current;
      if (!projectId || !d || !raw.length) return;
      const ops = keyAware(d, raw, engine?.time ?? 0, 1e6 / d.settings.fps);
      let next: EditDoc;
      try {
        next = applyAll(d, ops);
      } catch (e) {
        if (e instanceof OpError) toast.error(e.message);
        return;
      }
      docRef.current = next;
      setDoc(next);
      inflight.current++;
      queue.current = queue.current.then(async () => {
        try {
          const s = await rpc("studio.editApply", { project: projectId, id, ops });
          inflight.current--;
          settle(s);
        } catch (e) {
          inflight.current--;
          toast.error((e as Error).message);
          const s = await rpc("studio.edit", { project: projectId, id }).catch(() => null);
          if (s) settle(s);
        }
      });
    },
    [projectId, id, settle, engine],
  );

  const preview = useCallback(
    (ops: EditOp[] | null) => {
      const d = docRef.current;
      if (!engine || !d) return;
      if (!ops) {
        engine.setDoc(d);
        return;
      }
      try {
        engine.setDoc(applyAll(d, keyAware(d, ops, engine.time, 1e6 / d.settings.fps)));
      } catch {
        // Not a valid edit mid-drag: keep the last picture.
      }
    },
    [engine],
  );

  const undo = useCallback(
    (redo: boolean) => {
      if (!projectId) return;
      queue.current = queue.current.then(async () => {
        try {
          settle(await rpc("studio.editUndo", { project: projectId, id, redo }));
        } catch (e) {
          toast.error((e as Error).message);
        }
      });
    },
    [projectId, id, settle],
  );

  const split = useCallback(() => {
    const d = docRef.current;
    if (!d || !engine) return;
    const at = Math.round(engine.time);
    const probe = splitOps(d, at, selected, () => "");
    const ids = freshIds(d, probe.length);
    const ops = splitOps(d, at, selected, (n) => ids[n] as string);
    if (ops.length) apply(ops);
  }, [engine, selected, apply]);

  const remove = useCallback(
    (ripple: boolean) => {
      if (!selected.size) return;
      apply([{ op: "delete", clips: [...selected], ripple }]);
      setSelected(new Set());
    },
    [selected, apply],
  );

  const kindOf = useCallback((clip: string) => {
    const d = docRef.current;
    const hit = d ? find(d, clip) : undefined;
    return hit ? d?.tracks[hit.track]?.kind : undefined;
  }, []);

  const addFile = useCallback(
    async (path: string, opts: AddOptions = {}): Promise<string | null> => {
      if (!projectId) return null;
      try {
        const studioFile = path.startsWith(".mosim/studio/");
        const src =
          studioFile && !opts.game
            ? await rpc("studio.editSource", { project: projectId, path })
            : {
                source: { kind: "media" as const, path, duration: null },
                length: STILL,
                audio: false,
              };
        const d = docRef.current;
        if (!d) return null;
        const [cid] = freshIds(d, 1) as [string];
        const clip = newClip(cid, src.source, src.length);
        if (opts.game) clip.transform.scale = 0.35;
        const at = opts.at ?? Math.round(engine?.time ?? 0);
        const ops = placeOps(d, src.audio ? "audio" : "video", clip, at, {
          ...(opts.track ? { track: opts.track } : {}),
          ...(opts.game ? { overlay: true } : {}),
        });
        apply(ops);
        setSelected(new Set([cid]));
        return cid;
      } catch (e) {
        toast.error((e as Error).message);
        return null;
      }
    },
    [projectId, engine, apply],
  );

  const addText = useCallback(
    (style?: string, at?: number, track?: string) => {
      const d = docRef.current;
      if (!d) return;
      const st =
        TEXT_STYLES.find((s) => s.id === style) ?? (TEXT_STYLES[0] as (typeof TEXT_STYLES)[number]);
      const [cid] = freshIds(d, 1) as [string];
      const clip = textClip(cid, st, d.settings, "Inter Variable");
      const t = at ?? Math.round(engine?.time ?? 0);
      apply(placeOps(d, "text", clip, t, track ? { track } : {}));
      setSelected(new Set([cid]));
    },
    [engine, apply],
  );

  const freeze = useCallback(
    (clipId: string) => {
      const d = docRef.current;
      if (!d || !engine || !projectId) return;
      const hit = find(d, clipId);
      if (!hit || d.tracks[hit.track]?.kind !== "video") return;
      engine.pause();
      const c = hit.clip;
      const t = Math.max(c.start, Math.min(Math.round(engine.time), clipEnd(c) - 1));
      void (async () => {
        try {
          const blob = await engine.snapshot({ t, clip: clipId, format: "image/png" });
          const path = await importFile(
            projectId,
            blob,
            `${docRef.current?.name || "edit"}-freeze.png`,
          );
          const now = docRef.current;
          if (now) apply(freezeOps(now, clipId, t, path));
        } catch (e) {
          toast.error((e as Error).message);
        }
      })();
    },
    [engine, projectId, apply],
  );

  const saveFrame = useCallback(() => {
    if (!engine || !projectId) return;
    engine.pause();
    const t = engine.time;
    void (async () => {
      try {
        const blob = await engine.snapshot({ t, format: "image/png" });
        await importFile(projectId, blob, `${docRef.current?.name || "edit"}-frame.png`);
        toast.success("Saved to Studio as a picture");
      } catch (e) {
        toast.error((e as Error).message);
      }
    })();
  }, [engine, projectId]);

  // Keys: Space play, S/B cut, Delete (Shift: close the gap), ⌘Z / ⇧⌘Z, ⌘C / ⌘V, ⌘D,
  // ⌘G group, ⇧⌘G ungroup,
  // arrows step a frame, V C T H pick a tool.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (
        el?.closest("input, textarea, select, [contenteditable=true], [role=dialog], [role=menu]")
      )
        return;
      if (!engine || !doc || exporting !== null) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();
      const frame = 1e6 / doc.settings.fps;
      const shuttleTo = (rate: number) => {
        stopShuttle();
        if (rate === 1) {
          void engine.play();
          shuttle.current.rate = 1;
          return;
        }
        engine.pause();
        if (!rate) return;
        shuttle.current = { rate, raf: 0, last: performance.now() };
        const step = (now: number) => {
          const s = shuttle.current;
          if (s.rate !== rate) return;
          const t = engine.time + (now - s.last) * 1000 * rate;
          s.last = now;
          const end = docDuration(doc);
          engine.seek(Math.max(0, Math.min(end, t)));
          if (t <= 0 || t >= end) return stopShuttle();
          s.raf = requestAnimationFrame(step);
        };
        shuttle.current.raf = requestAnimationFrame(step);
      };
      // The quick editor has one clip and no timeline: play, step, undo.
      if (
        quick &&
        !(e.key === " " || (mod && (key === "z" || key === "y"))) &&
        !(!mod && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key))
      )
        return;
      if (e.key === " ") {
        stopShuttle();
        engine.toggle();
      } else if (pro && !mod && !e.altKey && (key === "j" || key === "k" || key === "l")) {
        const r = engine.isPlaying ? 1 : shuttle.current.rate;
        if (key === "k") shuttleTo(0);
        else if (key === "l") shuttleTo(r <= 0 ? 1 : Math.min(8, r * 2));
        else shuttleTo(r >= 0 ? -1 : Math.max(-8, r * 2));
      } else if (pro && !mod && key === "i") setRange({ ...range, in: Math.round(engine.time) });
      else if (pro && !mod && key === "o") setRange({ ...range, out: Math.round(engine.time) });
      else if (pro && e.altKey && key === "x") setRange({ in: null, out: null });
      else if (mod && key === "z") undo(e.shiftKey);
      else if (mod && key === "y") undo(true);
      else if (mod && key === "c") {
        if (!selected.size) return;
        clipboard = copyClips(doc, selected);
      } else if (mod && key === "x") {
        if (!selected.size) return;
        clipboard = copyClips(doc, selected);
        remove(false);
      } else if (mod && key === "v") {
        if (!clipboard) return;
        const { ops, ids } = pasteOps(doc, clipboard, Math.round(engine.time));
        apply(ops);
        setSelected(new Set(ids));
      } else if (mod && key === "d") {
        const one = [...selected][0];
        if (selected.size !== 1 || !one) return;
        apply(duplicateOps(doc, one));
      } else if (mod && key === "g") {
        e.preventDefault();
        const one = [...selected][0];
        if (e.shiftKey) {
          if (selected.size !== 1 || !one) return;
          const ops = ungroupOps(doc, one);
          if (!ops.length) return;
          apply(ops);
          setSelected(new Set());
          return;
        }
        if (!canGroup(doc, [...selected])) return;
        const [id] = freshIds(doc, 1, "g");
        if (!id) return;
        apply(groupOps(doc, [...selected], id));
        setSelected(new Set([id]));
      } else if (mod && key === "a")
        setSelected(new Set(doc.tracks.flatMap((t) => t.clips.map((c) => c.id))));
      else if (mod || e.altKey) return;
      else if (key === "s" || key === "b") split();
      else if (e.key === "Delete" || e.key === "Backspace") remove(e.shiftKey);
      else if (e.key === "ArrowLeft") engine.seek(engine.time - (e.shiftKey ? 1e6 : frame));
      else if (e.key === "ArrowRight") engine.seek(engine.time + (e.shiftKey ? 1e6 : frame));
      else if (e.key === "Home") engine.seek(0);
      else if (e.key === "End") engine.seek(docDuration(doc));
      else if (e.key === "Escape") {
        setSelected(new Set());
        setTool("select");
      } else if (key === "v") setTool("select");
      else if (key === "c") setTool("blade");
      else if (key === "t") setTool("text");
      else if (key === "h") setTool("hand");
      else if (pro && key === "r") setTool("ripple");
      else if (pro && key === "n") setTool("roll");
      else if (pro && key === "y") setTool("slip");
      else if (pro && key === "u") setTool("slide");
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, doc, selected, split, remove, undo, apply, exporting, range, stopShuttle, quick]);

  // Playing with in and out points loops between them.
  useEffect(() => {
    if (!engine || range.out === null) return;
    return engine.watch(() => {
      if (engine.isPlaying && range.out !== null && engine.time >= range.out) {
        engine.seek(range.in ?? 0);
      }
    });
  }, [engine, range]);

  // Video files with their own sound (their clips show a sound strip).
  const sounding = useMemo(
    () =>
      new Set(
        (studio ?? []).flatMap((s) =>
          s.media.filter((m) => m.kind === "video" && m.hasAudio).map((m) => m.path),
        ),
      ),
    [studio],
  );

  const api = useMemo<EditorApi | null>(
    () =>
      doc && projectId
        ? {
            doc,
            engine,
            project: projectId,
            selected,
            select: setSelected,
            apply,
            preview,
            facet,
            setFacet,
            pro,
            mixer,
            setMixer,
            range,
            setRange,
            addFile,
            addText,
            freeze,
            saveFrame,
            kindOf,
          }
        : null,
    [
      mixer,
      doc,
      engine,
      projectId,
      selected,
      apply,
      preview,
      facet,
      range,
      addFile,
      addText,
      freeze,
      saveFrame,
      kindOf,
    ],
  );

  if (failed) {
    return (
      <EmptyState art="film" title="This edit couldn't open">
        {failed}
      </EmptyState>
    );
  }
  if (!api) return <Skeleton lines={6} className="p-8" />;

  return (
    <EditorContext.Provider value={api}>
      {exporting !== null && projectId ? (
        <ExportView
          project={projectId}
          id={id}
          doc={api.doc}
          t={exporting}
          head={head}
          onBack={() => setExporting(null)}
        />
      ) : null}
      {quick ? (
        <div className={exporting !== null ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          {head && exporting === null
            ? createPortal(
                <div className="flex items-center gap-1">
                  <IconButton
                    icon={Undo2}
                    label="Undo"
                    shortcut="Mod+Z"
                    onClick={() => undo(false)}
                  />
                  <IconButton
                    icon={Redo2}
                    label="Redo"
                    shortcut="Shift+Mod+Z"
                    onClick={() => undo(true)}
                  />
                  {quick.actions}
                  <Button
                    size="sm"
                    variant="outline"
                    icon={Upload}
                    disabled={docDuration(api.doc) <= 0}
                    onClick={() => {
                      engine?.pause();
                      setExporting(Math.round(engine?.time ?? 0));
                    }}
                  >
                    Export
                  </Button>
                </div>,
                head,
              )
            : null}
          <Stage onEngine={setEngine} toolbar={null} simple />
          <QuickBar marks={quick.marks} />
        </div>
      ) : (
        <div className={exporting !== null ? "hidden" : "flex min-h-0 flex-1 flex-col"}>
          <div className="relative flex h-10 shrink-0 items-center gap-1 border-line border-b px-2">
            <div ref={setToolbar} className="flex min-w-0 flex-1 items-center gap-1" />
            <FloatDivider />
            <div ref={setViewBar} className="flex items-center gap-1" />
            <FloatDivider />
            <Button
              size="sm"
              variant="primary"
              icon={Upload}
              disabled={docDuration(api.doc) <= 0}
              onClick={() => {
                engine?.pause();
                setExporting(Math.round(engine?.time ?? 0));
              }}
            >
              Export
            </Button>
          </div>
          <div className="flex min-h-0 flex-1">
            <Shelf />
            <Stage onEngine={setEngine} toolbar={viewBar} />
            <Inspector />
          </div>
          <TimelineCanvas
            toolbar={toolbar}
            tool={tool}
            onTool={setTool}
            sounding={sounding}
            onSplit={split}
            onDelete={remove}
          />
        </div>
      )}
    </EditorContext.Provider>
  );
}
