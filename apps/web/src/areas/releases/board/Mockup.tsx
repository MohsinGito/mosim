import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { type Box, useComments } from "@/comments";
import { useProjectId } from "@/data/project";
import { useRpc } from "@/data/queries";
import { NoteInput } from "@/feedback/NoteInput";
import type { BoardItem } from "@/generated/BoardItem";
import { Spinner } from "@/kit";
import { fileUrl, previewUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { mockupDoc } from "../plan";
import { useBoard, useView } from "./Canvas";
import {
  KIT,
  kitScript,
  type Picked,
  partName,
  readMessage,
  type Touched,
  touchWords,
  withAnswer,
} from "./mockupKit";
import type { PlanBoardState } from "./state";

/** Room the note box needs under what was touched before it opens above it instead. */
const INPUT_ROOM = 170;
/** The note box's width (`w-72`). */
const INPUT_WIDTH = 288;

/**
 * An HTML mockup in a closed frame (no network, no access to Mosim), or an SVG as a picture. The
 * frame only runs while it's on screen and big enough to see; otherwise a light card stands in.
 * Opened (a double-click), it takes the pointer: a click on a part, or words highlighted, opens
 * a note on exactly that part for the agent, and its choices keep the user's picks.
 */
export function Mockup({
  item,
  plan,
  open,
}: {
  item: BoardItem;
  plan: PlanBoardState;
  open: boolean;
}) {
  const projectId = useProjectId();
  const { canvas } = useBoard();
  const box = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState(0);
  const [onScreen, setOnScreen] = useState(false);
  const [touched, setTouched] = useState<Touched | null>(null);
  const [noPicture, setNoPicture] = useState(false);
  /** The live page has drawn (its picture steps aside). */
  const [loaded, setLoaded] = useState(false);
  const bigEnough = useView(canvas, (v) => v.k >= 0.35);
  const size = item.size ?? [390, 844];
  const path = `${plan.board.dir}/${item.src ?? ""}`;
  const html = path.toLowerCase().endsWith(".html");
  const run = html && onScreen && (bigEnough || open);
  const file = useRpc("file.read", projectId && run ? { project: projectId, path } : null);
  const picked = item.picked ?? {};
  const pickedRef = useRef<Picked>(picked);
  pickedRef.current = picked;
  // The page is made once per file: picks after that reach it as messages (no reload).
  const text = file.data?.text;
  const doc = useMemo(
    () => (text === undefined ? null : mockupDoc(text, kitScript(pickedRef.current))),
    [text],
  );
  // A page that stops, or changes, draws again: its picture shows until it has.
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the page running and its words.
  useEffect(() => setLoaded(false), [run, text]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    const io = new IntersectionObserver(([e]) => setOnScreen(!!e?.isIntersecting), {
      root: canvas.box.current,
      rootMargin: "200px",
    });
    io.observe(el);
    return () => {
      ro.disconnect();
      io.disconnect();
    };
  }, [canvas.box]);

  const tell = (msg: Record<string, unknown>) =>
    frame.current?.contentWindow?.postMessage({ kit: KIT, ...msg }, "*");

  // The page learns it's open (and again once it has loaded).
  // biome-ignore lint/correctness/useExhaustiveDependencies: `tell` reads the frame each time.
  useEffect(() => {
    tell({ kind: "open", open });
    if (!open) setTouched(null);
  }, [open, doc]);

  // Picks changed from outside the page (an undo): it shows them.
  const pickedKey = JSON.stringify(picked);
  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the picks' contents.
  useEffect(() => {
    tell({ kind: "picked", picked: pickedRef.current });
  }, [pickedKey]);

  // What the page says: a part touched, a choice picked, or Esc.
  useEffect(() => {
    const on = (e: MessageEvent) => {
      if (!frame.current || e.source !== frame.current.contentWindow) return;
      const m = readMessage(e.data);
      if (!m || !open) return;
      if (m.kind === "close") plan.ui.setState({ editing: null });
      else if (m.kind === "touch") setTouched(m.touched);
      else
        plan.act.update(item.id, (i) => {
          const next = withAnswer(i.picked, m.ask, m.answers);
          const { picked: _was, ...rest } = i;
          return Object.keys(next).length ? { ...rest, picked: next } : rest;
        });
    };
    window.addEventListener("message", on);
    return () => window.removeEventListener("message", on);
  }, [open, item.id, plan]);

  // Open until the user works anywhere else, or presses Esc.
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      const t = e.target as Element | null;
      if (box.current?.contains(t) || t?.closest("[data-float]")) return;
      plan.ui.setState((s) => (s.editing === item.id ? { editing: null } : s));
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !(e.target as Element | null)?.closest("textarea,input"))
        plan.ui.setState({ editing: null });
    };
    document.addEventListener("pointerdown", away, true);
    window.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", away, true);
      window.removeEventListener("keydown", key);
    };
  }, [open, item.id, plan.ui]);

  const k = width > 0 ? width / size[0] : 0;

  /** What was touched, on screen: the frame's place plus the part's, scaled. */
  const onScreenBox = (b: Box): Box | null => {
    const r = frame.current?.getBoundingClientRect();
    if (!r) return null;
    const s = r.width / size[0];
    return { x: r.left + b.x * s, y: r.top + b.y * s, w: b.w * s, h: b.h * s };
  };

  const save = (t: Touched, note: string) => {
    const words = touchWords(t, { file: path, id: item.id, size });
    const on = plan.key.startsWith("v") ? "the release board" : "the session board";
    useComments.getState().add({
      text: note.trim(),
      surface: `the "${item.title ?? item.id}" mockup on ${on}`,
      resolved: { ...words, refs: [] },
      at: { key: `mockup:${path}`, box: t.box },
    });
    setTouched(null);
  };

  const shown = touched ? onScreenBox(touched.box) : null;

  return (
    <div
      ref={box}
      className={cn("relative size-full overflow-hidden bg-bg-2", open && "ring-2 ring-iris")}
    >
      {/* Mosim's picture of the page: what shows zoomed out, and while the page loads. */}
      {html && onScreen && projectId && !noPicture && !(run && loaded) ? (
        <img
          src={previewUrl(projectId, path)}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => setNoPicture(true)}
          className="absolute inset-0 size-full object-cover object-top"
        />
      ) : null}
      {html ? (
        !run ? (
          noPicture ? (
            <div className="grid size-full place-items-center p-3 text-center text-xs text-faint">
              {item.title ?? "Mockup"}
            </div>
          ) : null
        ) : doc && k > 0 ? (
          <iframe
            ref={frame}
            title="Mockup"
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={doc}
            onLoad={() => {
              setLoaded(true);
              tell({ kind: "open", open });
              tell({ kind: "picked", picked: pickedRef.current });
            }}
            className={cn(
              "absolute top-0 left-0 origin-top-left border-0",
              !open && "pointer-events-none",
            )}
            style={{ width: size[0], height: size[1], transform: `scale(${k})` }}
          />
        ) : file.error ? (
          <span className="relative p-2 text-xs text-bad">{file.error.message}</span>
        ) : noPicture ? (
          <Spinner className="m-auto" />
        ) : null
      ) : projectId ? (
        <img
          src={fileUrl(projectId, path)}
          alt=""
          draggable={false}
          className="size-full object-contain"
        />
      ) : null}
      {touched && shown
        ? createPortal(
            <>
              <div
                className="pointer-events-none fixed z-40 rounded-[2px] border-[1.5px] border-dashed border-iris bg-iris/10"
                style={{ left: shown.x, top: shown.y, width: shown.w, height: shown.h }}
              />
              <div className="fixed z-50" style={inputAt(shown)}>
                <NoteInput
                  label={touched.picked ? `"${touched.picked.slice(0, 40)}"` : partName(touched)}
                  onSave={(note) => save(touched, note)}
                  onCancel={() => setTouched(null)}
                />
              </div>
            </>,
            document.body,
          )
        : null}
    </div>
  );
}

/** Where the note box opens: under what was touched, else over it; on screen. */
function inputAt(b: Box): React.CSSProperties {
  const x = Math.max(8, Math.min(window.innerWidth - INPUT_WIDTH - 8, b.x));
  return b.y + b.h + INPUT_ROOM < window.innerHeight
    ? { left: x, top: b.y + b.h + 8 }
    : { left: x, bottom: window.innerHeight - b.y + 8 };
}
