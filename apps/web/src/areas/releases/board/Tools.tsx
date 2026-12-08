import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { IconButton, Menu, Spinner } from "@/kit";
import {
  ArrowUpRight,
  ClapperboardIcon,
  EraserIcon,
  Film,
  Gamepad2,
  Hand,
  type IconType,
  ImageIcon,
  ListChecksIcon,
  Mic,
  Pencil,
  Plus,
  PointerIcon,
  RectangleIcon,
  Square,
  SquareDashed,
  StickyNoteIcon,
  TypeIcon,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { INK, type Ink } from "../plan";
import { useBoard } from "./Canvas";
import { CARDS } from "./cards";
import { AddCard } from "./cards/AddCard";
import { hasKeys, typing } from "./keys";
import {
  fileItem,
  NOTE_COLORS,
  NOTE_TONE,
  type PlanBoardState,
  type PlanTool,
  useUi,
  WIDTHS,
} from "./state";

/** Every tool, with its letter and number key. */
const TOOLS: { id: PlanTool; icon: IconType; label: string; key: string; n?: number }[] = [
  { id: "hand", icon: Hand, label: "Hand (or hold space)", key: "H" },
  { id: "select", icon: PointerIcon, label: "Select", key: "V", n: 1 },
  { id: "note", icon: StickyNoteIcon, label: "Sticky note", key: "N", n: 2 },
  { id: "text", icon: TypeIcon, label: "Text", key: "T", n: 3 },
  { id: "draw", icon: Pencil, label: "Pen", key: "P", n: 4 },
  { id: "box", icon: RectangleIcon, label: "Box", key: "R", n: 5 },
  { id: "arrow", icon: ArrowUpRight, label: "Arrow: link two things", key: "A", n: 6 },
  { id: "group", icon: SquareDashed, label: "Frame: things that belong together", key: "F", n: 7 },
  { id: "eraser", icon: EraserIcon, label: "Eraser", key: "E", n: 8 },
];

/** The drawing tools: one button on the bar, all three beside it while drawing. */
const DRAWING: PlanTool[] = ["draw", "box", "eraser"];

const inkColor = (ink: Ink) => `var(--${ink})`;

/** How the arrow keys move what's picked. */
const NUDGE: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * The board's keys: a tool's letter or number, Q to keep the tool on, G for the live game, I for
 * a picture, space to pan, Esc, Delete, Enter to edit what's picked, the arrow keys to nudge it,
 * ⌘D to duplicate it and ⌘A / Ctrl+A to pick everything.
 */
function useBoardKeys(plan: PlanBoardState, pickPicture: () => void) {
  const ref = useRef(plan);
  ref.current = plan;
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const p = ref.current;
      const { act, ui } = p;
      if (!hasKeys(p.key) || typing(e.target) || e.altKey) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "a" && !e.shiftKey) {
        e.preventDefault();
        act.selectAll();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "d" && !e.shiftKey) {
        e.preventDefault();
        if (p.picks.length > 0) void act.duplicatePicks();
        return;
      }
      if (e.metaKey || e.ctrlKey) return;
      const nudge = NUDGE[e.key];
      if (nudge && p.picks.length > 0) {
        e.preventDefault();
        const by = e.shiftKey ? 10 : 1;
        act.nudge(nudge[0] * by, nudge[1] * by);
        return;
      }
      if (e.key === "Enter" && p.picks.length === 1) {
        const item = act.find(p.picks[0] ?? "");
        if (item && ["note", "text", "group", "arrow"].includes(item.type)) {
          e.preventDefault();
          ui.setState({ editing: item.id });
        }
        return;
      }
      if (e.code === "Space") {
        if (!e.repeat) ui.setState({ space: true });
        e.preventDefault();
        return;
      }
      if (e.key === "Escape") {
        act.setTool("select");
        act.setPicked(null);
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && p.picks.length > 0) {
        e.preventDefault();
        act.removePicks();
        return;
      }
      // Shift+1 and Shift+2 are the canvas's (show everything, zoom to what's picked).
      if (e.shiftKey) return;
      const k = e.key.toUpperCase();
      const digit = /^Digit[1-9]$/.test(e.code) ? Number(e.code.slice(5)) : 0;
      const t = TOOLS.find((x) => x.key === k || (digit > 0 && x.n === digit));
      if (t) act.setTool(t.id);
      else if (k === "Q") ui.setState((s) => ({ locked: !s.locked }));
      else if (k === "G") act.setLive(!ui.getState().live);
      else if (k === "I") pickPicture();
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space" && hasKeys(ref.current.key)) ref.current.ui.setState({ space: false });
    };
    // A lost window lets go of space too.
    const blur = () => ref.current.ui.setState({ space: false });
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("blur", blur);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("blur", blur);
    };
  }, [pickPicture]);
}

/**
 * The board's tools, down its left side: the ones used most, then + for the rest. While drawing,
 * the pen, box and eraser and their colours sit beside the bar; while writing notes, their colours.
 */
export function Tools() {
  const { plan } = useBoard();
  const { act, ui } = plan;
  const current = useUi(plan, (s) => s.tool);
  const ink = useUi(plan, (s) => s.ink);
  const width = useUi(plan, (s) => s.width);
  const noteColor = useUi(plan, (s) => s.noteColor);
  const live = useUi(plan, (s) => s.live);
  const uploading = useUi(plan, (s) => s.uploads.length > 0);
  const fileInput = useRef<HTMLInputElement>(null);
  const [carding, setCarding] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const [recording, setRecording] = useState(false);
  const pickPicture = useMemo(() => () => fileInput.current?.click(), []);
  useBoardKeys(plan, pickPicture);

  const talk = async () => {
    if (recording) {
      recorder.current?.stop();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => chunks.push(e.data);
      rec.onstop = () => {
        for (const t of stream.getTracks()) t.stop();
        setRecording(false);
        const type = rec.mimeType || "audio/webm";
        const ext = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "m4a" : "webm";
        void act.addFile({ type: "voice", blob: new Blob(chunks, { type }), ext });
      };
      rec.start();
      recorder.current = rec;
      setRecording(true);
    } catch (e) {
      toast.error(`Can't record: ${(e as Error).message}`);
    }
  };

  const drawing = DRAWING.includes(current);
  const inking = drawing && current !== "eraser";
  const btn = "size-8 [&_svg]:size-[18px]";
  const button = (id: PlanTool, active = current === id) => {
    const t = TOOLS.find((x) => x.id === id);
    if (!t) return null;
    return (
      <IconButton
        key={t.id}
        icon={t.icon}
        label={t.label}
        shortcut={t.key}
        tooltipSide="right"
        active={active}
        className={btn}
        onClick={() => act.setTool(t.id)}
      />
    );
  };

  return (
    <div
      data-ui
      className="absolute top-3 left-3 z-10 flex max-h-[calc(100%-88px)] items-start gap-2"
    >
      <div className="flex max-h-full flex-col items-center gap-0.5 overflow-y-auto rounded-[var(--radius-sheet)] border border-line-2 bg-surface p-1 shadow-float [scrollbar-width:none]">
        {button("select", current === "select" || current === "hand")}
        {button("note")}
        {button("text")}
        <IconButton
          icon={ImageIcon}
          label="Picture or clip"
          shortcut="I"
          tooltipSide="right"
          className={btn}
          onClick={pickPicture}
        />
        <IconButton
          icon={Pencil}
          label="Draw"
          shortcut="P"
          tooltipSide="right"
          active={drawing}
          className={btn}
          onClick={() => act.setTool("draw")}
        />
        {button("arrow")}
        {button("group")}
        <span aria-hidden className="my-0.5 h-px w-5 shrink-0 bg-line-2" />
        {recording ? (
          <IconButton
            icon={Square}
            label="Stop recording"
            tooltipSide="right"
            active
            className={cn(btn, "text-bad")}
            onClick={() => void talk()}
          />
        ) : null}
        <Menu
          align="start"
          trigger={
            <IconButton icon={Plus} label="More to add" tooltipSide="right" className={btn} />
          }
          items={[
            {
              label: recording ? "Stop recording" : "Voice note",
              icon: recording ? Square : Mic,
              onSelect: () => void talk(),
            },
            {
              label: "Live game",
              icon: Gamepad2,
              shortcut: "G",
              checked: live,
              onSelect: () => act.setLive(!live),
            },
            "separator",
            {
              label: "Storyboard",
              icon: ClapperboardIcon,
              onSelect: () => act.addView("storyboard"),
            },
            { label: "Compare", icon: ListChecksIcon, onSelect: () => act.addView("compare") },
            ...Object.entries(CARDS).map(([card, kind]) => ({
              label: `${kind.label} card`,
              icon: Film,
              onSelect: () => setCarding(card),
            })),
          ]}
        />
        <AddCard card={carding} onClose={() => setCarding(null)} onPick={act.addCard} />
        {uploading ? <Spinner className="my-1 shrink-0" /> : null}
      </div>

      {drawing || current === "note" ? (
        <div className="flex animate-fade-in flex-col items-center gap-1 rounded-[var(--radius-sheet)] border border-line-2 bg-surface p-1 shadow-float">
          {drawing ? (
            <>
              {DRAWING.map((id) => button(id))}
              {inking ? <span aria-hidden className="my-0.5 h-px w-5 shrink-0 bg-line-2" /> : null}
            </>
          ) : null}
          {current === "note"
            ? NOTE_COLORS.map((c) => (
                <Swatch
                  key={c}
                  label={c}
                  color={NOTE_TONE[c] ?? ""}
                  on={noteColor === c}
                  onClick={() => ui.setState({ noteColor: c })}
                />
              ))
            : null}
          {inking
            ? INK.map((c) => (
                <Swatch
                  key={c}
                  label={c === "fg" ? "Text colour" : c}
                  color={inkColor(c)}
                  on={ink === c}
                  onClick={() => ui.setState({ ink: c })}
                />
              ))
            : null}
          {inking ? (
            <>
              <span aria-hidden className="my-0.5 h-px w-5 shrink-0 bg-line-2" />
              {WIDTHS.map((wd) => (
                <button
                  key={wd}
                  type="button"
                  aria-label={`Line ${wd}`}
                  aria-pressed={width === wd}
                  className={cn(
                    "grid size-8 place-items-center rounded-[var(--radius-control)] text-muted transition-colors duration-[var(--dur-fast)] hover:bg-surface-3 hover:text-fg",
                    width === wd && "bg-selected text-fg",
                  )}
                  onClick={() => ui.setState({ width: wd })}
                >
                  <span className="block w-4 rounded-full bg-current" style={{ height: wd }} />
                </button>
              ))}
            </>
          ) : null}
        </div>
      ) : null}

      <input
        ref={fileInput}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif,video/mp4"
        hidden
        onChange={(e) => {
          const f = e.currentTarget.files?.[0];
          e.currentTarget.value = "";
          if (f) void act.addFile(fileItem(f));
        }}
      />
    </div>
  );
}

function Swatch({
  label,
  color,
  on,
  onClick,
}: {
  label: string;
  color: string;
  on: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      className={cn(
        "size-5 rounded-[var(--radius-small)] border border-line-2 transition-transform duration-[var(--dur-fast)] hover:scale-110",
        on && "outline-2 outline-offset-2 outline-accent",
      )}
      style={{ background: color }}
      onClick={onClick}
    />
  );
}
