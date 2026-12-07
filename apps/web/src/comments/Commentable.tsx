import { useRef, useState } from "react";
import { createPortal } from "react-dom";
import { NoteInput } from "@/feedback/NoteInput";
import { cn } from "@/lib/utils";
import { type Box, boxBetween, isSpot, type Pt, type Surface } from "./model";
import { commentPictures, type Shot, takeShot } from "./pictures";
import { useComments } from "./store";

/** Below this many screen pixels a drag is a click: a spot, not an area. */
const CLICK = 4;
/** Room the comment box needs under a box before it opens above it instead. */
const INPUT_ROOM = 170;
/** The box to write in (`w-72`). */
const INPUT_WIDTH = 288;

/**
 * Makes a view take comments (doc 32). Put it last inside the view's positioned container, at
 * its size on screen (not inside a zoomed layer): in comment mode it covers the view, a box drawn
 * on it opens a box to write in, and the comment goes to the agent with what `surface` says the
 * box covers. Out of comment mode it renders nothing.
 */
export function Commentable({ surface, className }: { surface: Surface; className?: string }) {
  const on = useComments((s) => s.on);
  return on ? <Layer surface={surface} className={className} /> : null;
}

function Layer({ surface, className }: { surface: Surface; className?: string | undefined }) {
  const layer = useRef<HTMLDivElement>(null);
  /** The picture taken as the box was started. */
  const shot = useRef<Promise<Shot | null>>(Promise.resolve(null));
  /** What the view reported as the box was started. */
  const frame = useRef<unknown>(undefined);
  const [drag, setDrag] = useState<{ from: Pt; to: Pt; screen: Pt } | null>(null);
  const [draft, setDraft] = useState<Box | null>(null);
  /** The one being changed. */
  /** Boxes written, their pictures still being made. */
  const [sending, setSending] = useState<Box[]>([]);
  const queue = useComments((s) => s.queue);

  const local = (e: { clientX: number; clientY: number }): Pt => {
    const r = layer.current?.getBoundingClientRect();
    return r ? [e.clientX - r.left, e.clientY - r.top] : [0, 0];
  };
  const size = (): Pt => [layer.current?.clientWidth ?? 0, layer.current?.clientHeight ?? 0];

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    setDraft(null);
    const p = local(e);
    setDrag({ from: p, to: p, screen: [e.clientX, e.clientY] });
    // What the user sees now, as they start: a moving game is caught at this moment (doc 33).
    shot.current = layer.current ? takeShot(layer.current, layer.current) : Promise.resolve(null);
    frame.current = surface.freeze?.();
  };
  const move = (e: React.PointerEvent) => {
    if (drag) setDrag({ ...drag, to: local(e) });
  };
  const up = (e: React.PointerEvent) => {
    if (!drag) return;
    const far = Math.hypot(e.clientX - drag.screen[0], e.clientY - drag.screen[1]) >= CLICK;
    setDraft(boxBetween(drag.from, far ? local(e) : drag.from, size()));
    setDrag(null);
  };

  const save = async (box: Box, text: string) => {
    const r = layer.current?.getBoundingClientRect();
    if (!r) return;
    const resolved = surface.resolve({ ...box, x: box.x + r.left, y: box.y + r.top }, box);
    const reported = frame.current;
    setDraft(null);
    setSending((s) => [...s, box]);
    const taken = await shot.current;
    const pictures = taken ? await commentPictures(taken, box).catch(() => []) : [];
    setSending((s) => s.filter((b) => b !== box));
    useComments.getState().add({
      text: text.trim(),
      surface: surface.label,
      resolved,
      at: { key: surface.key, box },
      ...(pictures.length ? { pictures } : {}),
      ...(reported !== undefined ? { frame: reported } : {}),
    });
  };

  const shape = (b: Box, key: string, draft = false) => (
    <div
      key={key}
      className="pointer-events-none absolute"
      style={{ left: b.x, top: b.y, width: b.w, height: b.h }}
    >
      {isSpot(b) ? (
        <span className="absolute top-0 left-0 size-2.5 -translate-1/2 rounded-full border-2 border-white bg-iris shadow-float" />
      ) : (
        <span
          className={cn(
            "absolute inset-0 rounded-[2px] border-[1.5px] border-iris",
            draft ? "border-dashed bg-iris/10" : "bg-iris/5",
          )}
        />
      )}
    </div>
  );

  /** Where the box to write in opens: under the box drawn, else over it; on screen, above all. */
  const inputAt = (b: Box): React.CSSProperties => {
    const r = layer.current?.getBoundingClientRect();
    const left = (r?.left ?? 0) + b.x;
    const top = (r?.top ?? 0) + b.y;
    const x = Math.max(8, Math.min(window.innerWidth - INPUT_WIDTH - 8, left));
    return top + b.h + INPUT_ROOM < window.innerHeight
      ? { left: x, top: top + b.h + 8 }
      : { left: x, bottom: window.innerHeight - top + 8 };
  };

  // Comments drawn here still on their way to the agent; once it has them, the list under its
  // terminal shows them and the view is clear again.
  const left = queue.filter((c) => c.at.key === surface.key);

  return (
    <div
      ref={layer}
      data-float
      className={cn(
        "absolute inset-0 z-40 cursor-crosshair ring-1 ring-iris/40 ring-inset",
        className,
      )}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
    >
      {left.map((c) => shape(c.at.box, c.id))}
      {sending.map((b, i) => shape(b, `sending-${i}`))}
      {drag ? shape(boxBetween(drag.from, drag.to, size()), "drag", true) : null}
      {draft ? (
        <>
          {shape(draft, "draft", true)}
          {createPortal(
            <div className="fixed z-50" style={inputAt(draft)}>
              <NoteInput
                label={surface.label}
                onSave={(text) => void save(draft, text)}
                onCancel={() => setDraft(null)}
              />
            </div>,
            document.body,
          )}
        </>
      ) : null}
    </div>
  );
}
