import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { BoardItem } from "@/generated/BoardItem";
import type { BoardPanel } from "@/generated/BoardPanel";
import {
  Check,
  ClapperboardIcon,
  HandIcon,
  HistoryIcon,
  type IconType,
  ListChecksIcon,
  MessageIcon,
  MoveIcon,
  PauseIcon,
  Play,
  PlusIcon,
  PointerIcon,
  TrashIcon,
  X,
} from "@/kit/icons";
import { fileUrl, previewUrl } from "@/lib/core";
import { cn } from "@/lib/utils";
import { cellWidth, comparePictures, pictureBox, VIEW } from "../plan";
import { useBoard } from "./Canvas";
import { CompareScores, optionInk, optionLetter } from "./CompareScores";
import { type PlanBoardState, useUi } from "./state";
import { useOnScreen, useThumb } from "./visible";

/**
 * Storyboards and compares: the agent writes a short list (panels, options) and these lay it out
 * and draw it, the same in every game. Sizes come from `plan.ts` (`VIEW`), as the engine's.
 */

/** What the player does, with its icon when it's one of the usual ones. */
const DOES: Record<string, IconType> = {
  tap: PointerIcon,
  click: PointerIcon,
  swipe: MoveIcon,
  drag: MoveIcon,
  hold: HandIcon,
  choose: ListChecksIcon,
  pick: ListChecksIcon,
  wait: HistoryIcon,
};

const doesIcon = (does?: string): IconType | null =>
  DOES[(does ?? "").trim().toLowerCase().split(/\s+/)[0] ?? ""] ?? null;

/** The board file a picture names: an item's file (by its id), else the file itself. */
function picturePath(plan: PlanBoardState, picture?: string): string | null {
  if (!picture) return null;
  const item = plan.board.items.find((i) => i.id === picture);
  const src = item ? item.src : picture;
  return src ? `${plan.board.dir}/${src}` : null;
}

/** A panel's or option's picture, fitted in its box; a grey box with words when there's none. */
function Picture({
  plan,
  picture,
  words,
  box,
  near,
  big,
}: {
  plan: PlanBoardState;
  picture: string | undefined;
  words: string;
  box: [number, number];
  near: boolean;
  /** Drawn large (playing): the picture itself, not a small copy. */
  big?: boolean;
}) {
  const path = picturePath(plan, picture);
  const page = !!path && /\.html$/i.test(path);
  const [failed, setFailed] = useState(false);
  const original = path && plan.projectId && near ? fileUrl(plan.projectId, path) : null;
  const small = useThumb(page ? null : original, box[0], !!big);
  // A page shows as Mosim's picture of it (made once per change).
  const src = page && path && plan.projectId && near ? previewUrl(plan.projectId, path) : small;
  return (
    <div
      className="relative grid shrink-0 place-items-center overflow-hidden rounded-[var(--radius-control)] bg-bg-2 ring-1 ring-line"
      style={{ width: box[0], height: box[1] }}
    >
      {src && !failed ? (
        <img
          src={src}
          alt={words}
          draggable={false}
          decoding="async"
          onError={() => setFailed(true)}
          className="size-full object-contain"
        />
      ) : (
        <div className="px-3 text-center text-xs leading-snug text-faint italic">
          {path && !failed ? "" : words}
        </div>
      )}
    </div>
  );
}

/**
 * Words the user can change: a double-click opens them for typing, Enter (or leaving) keeps them,
 * Esc too. Empty, the placeholder shows (faint) when `hint` is on.
 */
function Editable({
  value,
  placeholder,
  hint,
  many,
  className,
  onSave,
}: {
  value: string;
  placeholder: string;
  hint: boolean;
  /** Several lines (Enter makes a new one; ⌘Enter keeps them). */
  many?: boolean;
  className?: string;
  onSave: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  if (open)
    return (
      <textarea
        data-ui
        // biome-ignore lint/a11y/noAutofocus: opened by a double-click to type in.
        autoFocus
        defaultValue={value}
        rows={many ? 3 : 1}
        aria-label={placeholder}
        placeholder={placeholder}
        className={cn(
          className,
          "block w-full resize-none rounded-[var(--radius-small)] bg-surface-2 px-1 text-fg outline-none ring-1 ring-iris",
        )}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={(e) => {
          setOpen(false);
          const next = e.currentTarget.value.trim();
          if (next !== value) onSave(next);
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === "Escape" || (e.key === "Enter" && (!many || e.metaKey || e.ctrlKey))) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    );
  if (!value && !hint) return null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: words on the board, opened with a double-click like a note's.
    <div
      role="presentation"
      title="Double-click to change"
      className={cn(className, !value && "text-faint italic")}
      onDoubleClick={(e) => {
        e.stopPropagation();
        setOpen(true);
      }}
    >
      {value || placeholder}
    </div>
  );
}

/** A small button in a storyboard's or compare's title row. */
function HeadButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-ui
      onClick={onClick}
      className="flex h-7 shrink-0 items-center gap-1 rounded-full border border-line-2 px-2.5 text-xs text-muted transition-colors duration-[var(--dur-fast)] hover:text-fg"
    >
      <PlusIcon aria-hidden className="size-3.5" />
      {label}
    </button>
  );
}

/** The verdict buttons and "Change this" under the pointer on a panel or option. */
function PartActions({
  plan,
  item,
  n,
  mark,
  onMark,
  onRemove,
}: {
  plan: PlanBoardState;
  item: BoardItem;
  n: number;
  mark?: string | undefined;
  onMark?: (mark: string | null) => void;
  onRemove?: (() => void) | undefined;
}) {
  const change = () => {
    plan.act.setPicked(item.id);
    plan.ui.setState({ part: { id: item.id, n } });
  };
  const btn =
    "grid size-7 place-items-center rounded-full bg-surface/95 text-fg shadow-raised ring-1 ring-line transition-colors duration-[var(--dur-fast)] hover:bg-surface-3";
  return (
    <div
      data-ui
      className="absolute right-1.5 bottom-1.5 flex gap-1 opacity-0 transition-opacity duration-[var(--dur-fast)] group-hover/part:opacity-100"
    >
      {onMark ? (
        <>
          <button
            type="button"
            title="Yes, like this"
            aria-label="Yes, like this"
            className={cn(btn, mark === "this" && "bg-accent text-accent-fg hover:bg-accent")}
            onClick={() => onMark(mark === "this" ? null : "this")}
          >
            <Check className="size-3.5" />
          </button>
          <button
            type="button"
            title="Not like this"
            aria-label="Not like this"
            className={cn(btn, mark === "not" && "bg-bad text-bg hover:bg-bad")}
            onClick={() => onMark(mark === "not" ? null : "not")}
          >
            <X className="size-3.5" />
          </button>
        </>
      ) : null}
      <button
        type="button"
        title="Tell the agent what to change here"
        aria-label="Tell the agent what to change here"
        className={btn}
        onClick={change}
      >
        <MessageIcon className="size-3.5" />
      </button>
      {onRemove ? (
        <button type="button" title="Remove" aria-label="Remove" className={btn} onClick={onRemove}>
          <TrashIcon className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}

/** A storyboard: panels left to right, the feeling line under them, and Play. */
export function Storyboard({ item, plan }: { item: BoardItem; plan: PlanBoardState }) {
  const { canvas } = useBoard();
  const box = useRef<HTMLDivElement>(null);
  const near = useOnScreen(box, canvas.box);
  const panels = item.panels ?? [];
  const pic = pictureBox(item);
  const cw = cellWidth(item);
  const secs = panels.reduce((t, p) => t + (p.secs ?? 0), 0);
  const longest = Math.max(1, ...panels.map((p) => p.secs ?? 0));
  const talking = useUi(plan, (s) => (s.part?.id === item.id ? s.part.n : null));
  const mine = item.by === "user";
  const change = (next: (panels: BoardPanel[]) => BoardPanel[]) =>
    plan.act.update(item.id, (it) => ({ ...it, panels: next(it.panels ?? []) }));
  const setPanel = (i: number, field: "title" | "does" | "sees", value: string) =>
    change((ps) =>
      ps.map((p, j) => {
        if (j !== i) return p;
        if (field === "title") return { ...p, title: value };
        const { [field]: _was, ...rest } = p;
        return value ? { ...rest, [field]: value } : rest;
      }),
    );
  const setMark = (i: number, mark: string | null) =>
    plan.act.update(
      item.id,
      (it) => ({
        ...it,
        panels: (it.panels ?? []).map((p, j) => {
          if (j !== i) return p;
          const { mark: _was, ...rest } = p;
          return mark ? { ...rest, mark } : rest;
        }),
      }),
      `mark:${item.id}#${i + 1}`,
    );
  return (
    <div
      ref={box}
      className="flex size-full flex-col rounded-[var(--radius-card)] border border-line bg-surface shadow-raised"
      style={{ padding: VIEW.pad, paddingTop: 0 }}
    >
      <div className="flex shrink-0 items-center gap-2" style={{ height: VIEW.head }}>
        <ClapperboardIcon aria-hidden className="size-4 shrink-0 text-iris-2" />
        <Editable
          value={item.title ?? ""}
          placeholder="Name this storyboard"
          hint
          className="min-w-0 truncate font-semibold text-fg"
          onSave={(title) => plan.act.update(item.id, (it) => ({ ...it, title }))}
        />
        <span className="shrink-0 text-xs text-faint">
          {panels.length} {panels.length === 1 ? "panel" : "panels"}
          {secs > 0 ? ` · ${fmtSecs(secs)}` : ""}
        </span>
        <span className="ml-auto" />
        <HeadButton
          label="Panel"
          onClick={() => change((ps) => [...ps, { title: `Moment ${ps.length + 1}` }])}
        />
        <button
          type="button"
          data-ui
          onClick={() => plan.ui.setState({ playing: item.id })}
          className=" flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-iris px-3 text-xs font-medium text-white transition-opacity duration-[var(--dur-fast)] hover:opacity-90"
        >
          <Play aria-hidden className="size-3.5" />
          Play
        </button>
      </div>
      <div className="flex" style={{ gap: VIEW.gap }}>
        {panels.map((p, i) => {
          const Icon = doesIcon(p.does);
          return (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: panels are in order and have no ids.
              key={i}
              className="flex shrink-0 flex-col"
              style={{ width: cw }}
            >
              <div
                className={cn(
                  "group/part relative mx-auto rounded-[var(--radius-control)]",
                  talking === i + 1 && "ring-2 ring-iris ring-offset-2 ring-offset-surface",
                )}
              >
                <Picture
                  plan={plan}
                  picture={p.picture}
                  words={p.sees || p.title}
                  box={pic}
                  near={near}
                />
                <span className="absolute top-1.5 left-1.5 grid size-6 place-items-center rounded-full bg-bg/85 text-2xs font-semibold text-fg tabular-nums">
                  {i + 1}
                </span>
                {p.mark === "this" || p.mark === "not" ? (
                  <span
                    className={cn(
                      "absolute top-1.5 right-1.5 grid size-6 place-items-center rounded-full",
                      p.mark === "this" ? "bg-accent text-accent-fg" : "bg-bad text-bg",
                    )}
                  >
                    {p.mark === "this" ? (
                      <Check className="size-3.5" />
                    ) : (
                      <X className="size-3.5" />
                    )}
                  </span>
                ) : null}
                <PartActions
                  plan={plan}
                  item={item}
                  n={i + 1}
                  mark={p.mark}
                  onMark={(m) => setMark(i, m)}
                  onRemove={
                    panels.length > 1
                      ? () => change((ps) => ps.filter((_, j) => j !== i))
                      : undefined
                  }
                />
              </div>
              <div className="flex min-h-0 flex-col gap-1 pt-2" style={{ height: VIEW.panelText }}>
                <Editable
                  value={p.title}
                  placeholder="What happens"
                  hint
                  className="line-clamp-2 text-sm leading-snug font-medium text-fg"
                  onSave={(v) => setPanel(i, "title", v)}
                />
                {p.does || mine ? (
                  <div className="flex items-center gap-1 text-xs text-muted">
                    {Icon ? <Icon aria-hidden className="size-3.5 shrink-0 text-iris-2" /> : null}
                    <Editable
                      value={p.does ?? ""}
                      placeholder="What the player does"
                      hint={mine}
                      className="min-w-0 flex-1 truncate"
                      onSave={(v) => setPanel(i, "does", v)}
                    />
                  </div>
                ) : null}
                <Editable
                  value={p.sees ?? ""}
                  placeholder="What they see and hear"
                  hint={mine}
                  className="line-clamp-2 text-xs leading-snug text-faint"
                  onSave={(v) => setPanel(i, "sees", v)}
                />
                {p.secs ? (
                  <div className="mt-auto flex items-center gap-1.5">
                    <div className="h-1 flex-1 overflow-hidden rounded-full bg-surface-3">
                      <div
                        className="h-full rounded-full bg-iris/70"
                        style={{ width: `${(p.secs / longest) * 100}%` }}
                      />
                    </div>
                    <span className="shrink-0 text-2xs text-faint tabular-nums">
                      {fmtSecs(p.secs)}
                    </span>
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <FeelLine panels={panels} cw={cw} />
    </div>
  );
}

/** How the moments feel, as one soft line under the panels (0 calm at the bottom, 5 on top). */
function FeelLine({ panels, cw }: { panels: BoardPanel[]; cw: number }) {
  const known = panels.some((p) => p.feel !== undefined && p.feel !== null);
  const width = panels.length * cw + Math.max(0, panels.length - 1) * VIEW.gap;
  const h = VIEW.feel - 12;
  if (!known) return <div style={{ height: VIEW.feel }} />;
  const pts = panels.map((p, i): [number, number] => {
    const f = Math.min(5, Math.max(0, p.feel ?? 0));
    return [i * (cw + VIEW.gap) + cw / 2, 8 + (1 - f / 5) * (h - 16)];
  });
  const line = smooth(pts);
  const first = pts[0];
  const last = pts[pts.length - 1];
  const area = first && last ? `${line} L ${last[0]} ${h} L ${first[0]} ${h} Z` : "";
  return (
    <div className="relative mt-3" style={{ height: VIEW.feel - 12 }}>
      <span className="absolute top-0 left-0 text-2xs text-faint">Intense</span>
      <span className="absolute bottom-0 left-0 text-2xs text-faint">Calm</span>
      <svg aria-hidden width={width} height={h} className="absolute top-0 left-0 overflow-visible">
        <line x1={0} x2={width} y1={h - 0.5} y2={h - 0.5} stroke="var(--line)" />
        <path d={area} fill="var(--iris)" opacity={0.1} />
        <path d={line} fill="none" stroke="var(--iris)" strokeWidth={2} strokeLinecap="round" />
        {pts.map(([x, y]) => (
          <circle
            key={x}
            cx={x}
            cy={y}
            r={3.5}
            fill="var(--surface)"
            stroke="var(--iris)"
            strokeWidth={2}
          />
        ))}
      </svg>
    </div>
  );
}

/** A soft path through points (each bend a curve halfway between its neighbours). */
function smooth(pts: [number, number][]): string {
  const [a, ...rest] = pts;
  if (!a) return "";
  let d = `M ${a[0]} ${a[1]}`;
  let prev = a;
  for (const p of rest) {
    const mx = (prev[0] + p[0]) / 2;
    d += ` C ${mx} ${prev[1]}, ${mx} ${p[1]}, ${p[0]} ${p[1]}`;
    prev = p;
  }
  return d;
}

const fmtSecs = (s: number) => `${Math.round(s * 10) / 10}s`;

/** A compare: options side by side, one tap picks (the item's `answer`). */
export function Compare({ item, plan }: { item: BoardItem; plan: PlanBoardState }) {
  const { canvas } = useBoard();
  const box = useRef<HTMLDivElement>(null);
  const near = useOnScreen(box, canvas.box);
  const options = item.options ?? [];
  const pic = pictureBox(item);
  const cw = cellWidth(item);
  const pictures = comparePictures(item);
  const talking = useUi(plan, (s) => (s.part?.id === item.id ? s.part.n : null));
  const mine = item.by === "user";
  const scored = (item.measures ?? []).length > 0;
  const setOption = (i: number, next: { title?: string; lines?: string[] }) =>
    plan.act.update(item.id, (it) => {
      const was = it.options?.[i];
      const options = (it.options ?? []).map((o, j) => (j === i ? { ...o, ...next } : o));
      // A renamed pick stays picked.
      const renamed = was && next.title && it.answer === was.title ? next.title : null;
      return renamed ? { ...it, options, answer: renamed } : { ...it, options };
    });
  const removeOption = (i: number) =>
    plan.act.update(item.id, (it) => {
      const gone = it.options?.[i];
      const options = (it.options ?? []).filter((_, j) => j !== i);
      const { answer, ...rest } = it;
      return answer && answer !== gone?.title ? { ...rest, options, answer } : { ...rest, options };
    });
  const pick = (title: string) =>
    plan.act.update(item.id, (i) => {
      const { answer, ...rest } = i;
      return answer === title ? rest : { ...rest, answer: title };
    });
  return (
    <div
      ref={box}
      className="flex size-full flex-col rounded-[var(--radius-card)] border border-iris/30 bg-[color-mix(in_srgb,var(--iris)_5%,var(--surface))] shadow-raised"
      style={{ padding: VIEW.pad, paddingTop: 0 }}
    >
      <div className="flex shrink-0 items-center gap-2" style={{ height: VIEW.head }}>
        <ListChecksIcon aria-hidden className="size-4 shrink-0 text-iris-2" />
        <Editable
          value={item.title ?? ""}
          placeholder="What's the choice?"
          hint
          className="min-w-0 truncate font-semibold text-fg"
          onSave={(title) => plan.act.update(item.id, (it) => ({ ...it, title }))}
        />
        <span className="ml-auto shrink-0 text-xs text-faint">
          {item.answer ? "Picked" : "Tap one to pick"}
        </span>
        {options.length < 6 ? (
          <HeadButton
            label="Option"
            onClick={() =>
              plan.act.update(item.id, (it) => {
                const os = it.options ?? [];
                const title = `Option ${String.fromCharCode(65 + os.length)}`;
                return { ...it, options: [...os, { title }] };
              })
            }
          />
        ) : null}
      </div>
      <div
        className="flex shrink-0"
        style={{ gap: VIEW.gap, height: (pictures ? pic[1] : 0) + VIEW.optionText }}
      >
        {options.map((o, i) => {
          const picked = item.answer === o.title;
          return (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: options are in order and their names change.
              key={i}
              className={cn(
                "group/part relative flex shrink-0 flex-col overflow-hidden rounded-[var(--radius-card)] border bg-surface transition-[border-color,box-shadow] duration-[var(--dur-fast)]",
                picked ? "border-iris ring-2 ring-iris/40" : "border-line",
                talking === i + 1 && "ring-2 ring-iris",
              )}
              style={{ width: cw }}
            >
              {pictures ? (
                <div className="grid place-items-center bg-bg-2">
                  <Picture plan={plan} picture={o.picture} words={o.title} box={pic} near={near} />
                </div>
              ) : null}
              <div className="flex min-h-0 flex-1 flex-col gap-1 p-2.5">
                <div className="flex items-center gap-1.5 text-sm font-semibold text-fg">
                  {scored ? (
                    <span
                      className="grid size-5 shrink-0 place-items-center rounded-full text-2xs font-bold text-bg"
                      style={{ background: optionInk(i) }}
                    >
                      {optionLetter(i)}
                    </span>
                  ) : null}
                  <Editable
                    value={o.title}
                    placeholder="Its name"
                    hint
                    className="min-w-0 truncate"
                    onSave={(title) => title && setOption(i, { title })}
                  />
                  {picked ? <Check aria-hidden className="size-4 shrink-0 text-iris" /> : null}
                </div>
                <Editable
                  value={(o.lines ?? []).join("\n")}
                  placeholder="A few short lines"
                  hint={mine}
                  many
                  className="line-clamp-4 text-xs leading-relaxed whitespace-pre-line text-muted"
                  onSave={(v) =>
                    setOption(i, {
                      lines: v
                        .split("\n")
                        .map((l) => l.trim())
                        .filter(Boolean),
                    })
                  }
                />
                <button
                  type="button"
                  data-ui
                  onClick={() => pick(o.title)}
                  className={cn(
                    "mt-auto h-7 rounded-full border text-xs font-medium transition-colors duration-[var(--dur-fast)]",
                    picked
                      ? "border-iris bg-iris text-white"
                      : "border-line-2 bg-surface-2 text-fg hover:border-iris",
                  )}
                >
                  {picked ? "Picked" : "Pick this"}
                </button>
              </div>
              <div className="absolute top-0 right-0">
                <PartActions
                  plan={plan}
                  item={item}
                  n={i + 1}
                  onRemove={options.length > 2 ? () => removeOption(i) : undefined}
                />
              </div>
            </div>
          );
        })}
      </div>
      {scored ? <CompareScores item={item} plan={plan} /> : null}
    </div>
  );
}

/**
 * A storyboard played full size: each panel for its time (2 s when it has none), with its words
 * under it. Space pauses, the arrow keys step, Esc closes.
 */
export function Player({ plan }: { plan: PlanBoardState }) {
  const playing = useUi(plan, (s) => s.playing);
  const item = plan.board.items.find((i) => i.id === playing);
  if (!item) return null;
  return createPortal(<Playing key={item.id} item={item} plan={plan} />, document.body);
}

function Playing({ item, plan }: { item: BoardItem; plan: PlanBoardState }) {
  const panels = item.panels ?? [];
  const [at, setAt] = useState(0);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const done = useRef(0);
  done.current = progress;
  const close = () => plan.ui.setState({ playing: null });
  const panel = panels[at];
  const len = Math.max(0.3, panel?.secs ?? 2) * 1000;
  const go = (i: number) => {
    setAt(Math.max(0, Math.min(panels.length - 1, i)));
    setProgress(0);
    done.current = 0;
  };

  // The clock runs from where the panel is, so a pause picks up where it stopped.
  useEffect(() => {
    if (paused) return;
    let frame = 0;
    const start = performance.now() - done.current * len;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / len);
      setProgress(p);
      if (p < 1) frame = requestAnimationFrame(tick);
      else if (at < panels.length - 1) {
        setAt(at + 1);
        setProgress(0);
        done.current = 0;
      } else setPaused(true);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [paused, at, len, panels.length]);

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") plan.ui.setState({ playing: null });
      else if (e.key === "ArrowRight") go(at + 1);
      else if (e.key === "ArrowLeft") go(at - 1);
      else if (e.key === " ") setPaused((p) => !p);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  });

  const [sw, sh] = item.size ?? VIEW.screen;
  const k = Math.min((window.innerWidth * 0.8) / sw, (window.innerHeight * 0.66) / sh);
  const box: [number, number] = [Math.round(sw * k), Math.round(sh * k)];
  const Icon = doesIcon(panel?.does);
  const restart = () => {
    if (at === panels.length - 1 && progress >= 1) go(0);
    setPaused((p) => !p);
  };
  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-5 bg-bg/95 backdrop-blur-sm"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div className="text-sm text-muted">
        {item.title || "Storyboard"} · {at + 1} / {panels.length}
      </div>
      {panel ? (
        <Picture
          plan={plan}
          picture={panel.picture}
          words={panel.sees || panel.title}
          box={box}
          near
          big
        />
      ) : null}
      <div className="flex max-w-[640px] flex-col items-center gap-1 text-center">
        <div className="text-xl font-semibold text-fg">{panel?.title}</div>
        {panel?.does ? (
          <div className="flex items-center gap-1.5 text-sm text-muted">
            {Icon ? <Icon aria-hidden className="size-4 text-iris-2" /> : null}
            {panel.does}
          </div>
        ) : null}
        {panel?.sees ? <div className="text-sm text-faint">{panel.sees}</div> : null}
      </div>
      <div className="flex items-center gap-3">
        <button
          type="button"
          aria-label={paused ? "Play" : "Pause"}
          onClick={restart}
          className="grid size-9 place-items-center rounded-full bg-iris text-white"
        >
          {paused ? <Play className="size-4" /> : <PauseIcon className="size-4" />}
        </button>
        <div className="flex gap-1">
          {panels.map((p, i) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: panels are in order and have no ids.
              key={i}
              type="button"
              aria-label={`Panel ${i + 1}: ${p.title}`}
              onClick={() => go(i)}
              className="h-1.5 overflow-hidden rounded-full bg-surface-3"
              style={{ width: Math.max(16, Math.min(80, (p.secs ?? 2) * 16)) }}
            >
              <div
                className="h-full bg-iris"
                style={{ width: i < at ? "100%" : i === at ? `${progress * 100}%` : 0 }}
              />
            </button>
          ))}
        </div>
        <button
          type="button"
          onClick={close}
          className="h-8 rounded-full border border-line-2 px-3 text-xs text-muted hover:text-fg"
        >
          Close · Esc
        </button>
      </div>
    </div>
  );
}
