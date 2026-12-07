import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Button, IconButton, PanelHead, Select, Slider } from "@/kit";
import {
  ActivityIcon,
  FeelIcon,
  MusicIcon,
  Plus,
  SparklesIcon,
  StarIcon,
  StepForward,
  ZapIcon,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { useLive } from "../rig/RigStage";
import { SpacingGlyph } from "./SpacingPicker";
import { type EffectKind, type PlainSpacing, SPACING_WORDS } from "./words";

export interface SheetPose {
  /** Index in the move's pose list. */
  index: number;
  /** Timed frame (after feel). */
  at: number;
  label: string;
  selected: boolean;
  /** Feel moved it: it can't be dragged. */
  locked: boolean;
  /** How the motion travels into it from the pose before. */
  spacing: PlainSpacing | "custom";
  /** A still of the pose, once drawn. */
  thumb?: string | undefined;
}

export interface SheetEffect {
  index: number;
  at: number;
  kind: EffectKind;
  label: string;
  selected: boolean;
}

export interface SheetRow {
  id: string;
  label: string;
  /** Whole frames with a key, each once. */
  frames: number[];
}

export const EFFECT_ICON: Record<EffectKind, typeof ZapIcon> = {
  signal: StarIcon,
  moment: FeelIcon,
  sound: MusicIcon,
  fx: SparklesIcon,
  flash: ZapIcon,
  camera: ActivityIcon,
};

const LABEL = 184;
/** A pose card's width on the timeline. */
const CARD_W = 56;
const PAD = 16;
const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500];

function useWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    // Hidden (a step kept loaded behind another) reads 0: keep the last width, so the rows
    // don't rebuild twice on the way back.
    const ro = new ResizeObserver(() => {
      if (el.clientWidth > 0) setW(el.clientWidth);
    });
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

const pad2 = (f: number) => String(Math.round(f)).padStart(2, "0");

/** A beat's chip colour by what it does: sounds and moments in iris, hits on screen in warn. */
const EFFECT_TONE: Record<EffectKind, string> = {
  signal: "border-line-2 bg-surface-3 text-fg",
  moment: "border-iris/40 bg-iris/15 text-iris-2",
  sound: "border-iris/40 bg-iris/15 text-iris-2",
  fx: "border-warn/40 bg-warn/10 text-warn",
  flash: "border-warn/40 bg-warn/10 text-warn",
  camera: "border-warn/40 bg-warn/10 text-warn",
};

/**
 * The move's timeline (doc 19, Animate): a head (rows to show, length, zoom, + Beat), a frame
 * ruler, the key poses as cards with their picture (the gap between two says how the motion
 * travels; click to change it), the beats, then one row per keyed joint (click a key to go to it
 * and pick the part), with a playhead. The transport sits in the character's bar.
 */
export function Dopesheet({
  fps,
  total,
  frame,
  liveFrame,
  playing,
  poses,
  rows,
  filter,
  filters,
  onFilter,
  selectedRow,
  onSelectRow,
  effects,
  onScrub,
  onSelectPose,
  onRetimePose,
  onSpacing,
  onAddPose,
  onStepPose,
  onSelectEffect,
  onMoveEffect,
  onAddEffect,
}: {
  fps: number;
  /** Frames. */
  total: number;
  frame: number;
  /** The playhead while playing (fractional frames), read each animation frame. */
  liveFrame?: () => number;
  playing: boolean;
  /** In time order. */
  poses: SheetPose[];
  rows: SheetRow[];
  filter: string;
  filters: { value: string; label: string }[];
  onFilter: (value: string) => void;
  selectedRow: string | null;
  onSelectRow: (id: string | null) => void;
  effects: SheetEffect[];
  onScrub: (frame: number) => void;
  onSelectPose: (index: number, extend: boolean) => void;
  onRetimePose: (index: number, frame: number, done: boolean) => void;
  /** Cycles how the motion travels into this pose. */
  onSpacing: (index: number) => void;
  onAddPose: (frame: number) => void;
  /** Jump to the pose before or after the playhead. */
  onStepPose: (dir: 1 | -1) => void;
  onSelectEffect: (index: number) => void;
  onMoveEffect: (index: number, frame: number, done: boolean) => void;
  onAddEffect: (frame: number) => void;
}) {
  const [scroller, view_] = useWidth<HTMLDivElement>();
  const [zoom, setZoom] = useState(1);
  const end = Math.max(1, total);
  const lane = Math.max(240, (view_ - LABEL) * zoom);
  const per = (lane - PAD * 2) / end;
  const x = (f: number) => PAD + f * per;
  const frameAt = (e: { clientX: number }, el: Element) => {
    const r = el.getBoundingClientRect();
    return Math.max(0, Math.min(end, Math.round((e.clientX - r.left - PAD) / per)));
  };
  const drag = useRef<{ x: number; moved: boolean } | null>(null);
  // Stable handlers, so the joint rows (the bulk of a big move) skip re-rendering on scrub.
  const latest = useRef({ onScrub, onSelectRow });
  latest.current = { onScrub, onSelectRow };
  const scrub = useCallback((f: number) => latest.current.onScrub(f), []);
  const selectRow = useCallback((id: string | null) => latest.current.onSelectRow(id), []);
  const step = STEPS.find((s) => s * per >= 28) ?? 1000;
  const ticks: number[] = [];
  for (let f = 0; f <= end; f += step) ticks.push(f);
  const rowCls = "flex border-b border-line/70";
  const labelCls =
    "sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-line bg-bg px-3";

  return (
    <section className="flex h-full min-h-0 flex-col">
      <PanelHead
        title="Timeline"
        actions={
          <>
            <span className="mr-2 hidden truncate text-2xs text-faint 2xl:inline">
              Double-click a lane to add a pose or beat · ⇧-click a second pose for a range
            </span>
            <Slider
              label="Timeline zoom"
              className="w-20"
              value={zoom}
              min={1}
              max={8}
              step={0.25}
              onChange={setZoom}
            />
            <span aria-hidden className="mx-1.5 h-4 w-px bg-line-2" />
            <Button size="sm" variant="ghost" icon={Plus} onClick={() => onAddEffect(frame)}>
              Beat
            </Button>
          </>
        }
      >
        <Select
          size="sm"
          label="Rows to show"
          value={filter}
          onChange={onFilter}
          options={filters}
          className="ml-2 w-40"
        />
        <span className="ml-1 font-mono text-2xs text-faint tabular-nums">
          {end} f · {(end / fps).toFixed(2)} s
        </span>
      </PanelHead>

      <div ref={scroller} className="relative min-h-0 flex-1 overflow-auto">
        <div className="relative flex min-h-full flex-col" style={{ width: LABEL + lane }}>
          {/* Ruler */}
          <div className={cn(rowCls, "sticky top-0 z-20 h-6 bg-bg")}>
            <div className={cn(labelCls, "text-2xs text-faint")} style={{ width: LABEL }}>
              Joint
            </div>
            <div
              className="relative cursor-ew-resize"
              style={{ width: lane }}
              onPointerDown={(e) => {
                (e.target as Element).setPointerCapture(e.pointerId);
                onScrub(frameAt(e, e.currentTarget));
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) onScrub(frameAt(e, e.currentTarget));
              }}
            >
              {ticks.map((t) => (
                <span
                  key={t}
                  className="pointer-events-none absolute top-0 flex h-full -translate-x-1/2 flex-col items-center"
                  style={{ left: x(t) }}
                >
                  <span className="pt-0.5 font-mono text-2xs text-faint">{pad2(t)}</span>
                  <span className="mt-auto h-1.5 w-px bg-line-2" />
                </span>
              ))}
            </div>
          </div>

          {/* Poses */}
          <div className={cn(rowCls, "h-[72px] bg-surface-2/50")}>
            <div
              className={cn(labelCls, "flex-col items-start justify-center gap-0.5")}
              style={{ width: LABEL }}
            >
              <span className="flex w-full items-center gap-2">
                <span className="size-2 rotate-45 rounded-[1px] border border-accent" />
                <span className="text-sm font-semibold text-fg">Poses</span>
                <span className="ml-auto font-mono text-2xs text-faint">{poses.length}</span>
              </span>
              <span className="flex items-center gap-0.5">
                <IconButton
                  size="sm"
                  icon={StepForward}
                  className="-scale-x-100"
                  label="Previous pose"
                  onClick={() => onStepPose(-1)}
                />
                <IconButton
                  size="sm"
                  icon={StepForward}
                  label="Next pose"
                  onClick={() => onStepPose(1)}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  icon={Plus}
                  className="ml-1"
                  onClick={() => onAddPose(frame)}
                >
                  Add pose
                </Button>
              </span>
            </div>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: double-click the lane to add a pose */}
            <div
              className="relative"
              style={{ width: lane }}
              title="Double-click to add a pose"
              onDoubleClick={(e) => {
                if (e.target === e.currentTarget) onAddPose(frameAt(e, e.currentTarget));
              }}
            >
              {poses.map((p, k) => {
                const prev = poses[k - 1];
                if (!prev) return null;
                const room = x(p.at) - x(prev.at) - CARD_W;
                const word = SPACING_WORDS.find((w) => w.value === p.spacing)?.label ?? "Custom";
                return (
                  <span key={`gap-${p.index}`}>
                    <span
                      className="pointer-events-none absolute top-1/2 h-px bg-line-2"
                      style={{ left: x(prev.at) + CARD_W / 2, width: Math.max(0, room) }}
                    />
                    {room > 76 ? (
                      <button
                        type="button"
                        title={`Travels into ${p.label}: ${word}. Click to change`}
                        onClick={() => onSpacing(p.index)}
                        className="absolute top-1/2 z-[1] flex h-5 -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full border border-line-2 bg-surface px-1.5 text-2xs text-muted hover:border-muted hover:text-fg"
                        style={{ left: (x(prev.at) + x(p.at)) / 2 }}
                      >
                        <SpacingGlyph spacing={p.spacing} className="size-3" />
                        {word}
                      </button>
                    ) : null}
                  </span>
                );
              })}
              {poses.map((p, k) => {
                const first = k === 0;
                const last = p.at >= end - 0.5 && !first;
                return (
                  <button
                    key={p.index}
                    type="button"
                    title={`${p.label} · frame ${pad2(p.at)}${p.locked ? " (Feel sets its time)" : ""}`}
                    className={cn(
                      "absolute top-1.5 z-[2] flex flex-col overflow-hidden rounded-[var(--radius-control)] border select-none",
                      first ? "" : last ? "-translate-x-full" : "-translate-x-1/2",
                      p.selected
                        ? "border-accent bg-selected-2 text-fg"
                        : "border-line-2 bg-surface-2 text-muted hover:border-muted hover:text-fg",
                      p.locked || first ? "cursor-pointer" : "cursor-grab",
                    )}
                    style={{
                      left: x(p.at) + (first ? -6 : last ? 6 : 0),
                      width: CARD_W,
                      height: 58,
                    }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      (e.currentTarget as Element).setPointerCapture(e.pointerId);
                      drag.current = { x: e.clientX, moved: false };
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current;
                      if (!d || e.buttons !== 1 || p.locked || first) return;
                      if (!d.moved && Math.abs(e.clientX - d.x) < 4) return;
                      d.moved = true;
                      const laneEl = e.currentTarget.parentElement;
                      if (laneEl) onRetimePose(p.index, Math.max(1, frameAt(e, laneEl)), false);
                    }}
                    onPointerUp={(e) => {
                      const d = drag.current;
                      drag.current = null;
                      const laneEl = e.currentTarget.parentElement;
                      if (d?.moved && laneEl)
                        onRetimePose(p.index, Math.max(1, frameAt(e, laneEl)), true);
                      else onSelectPose(p.index, e.shiftKey);
                    }}
                  >
                    {p.thumb ? (
                      <img
                        src={p.thumb}
                        alt=""
                        draggable={false}
                        className="pointer-events-none h-10 w-full object-contain"
                      />
                    ) : (
                      <span className="h-10 w-full bg-bg-2" />
                    )}
                    <span className="w-full truncate px-1 text-center text-2xs leading-4">
                      {p.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Beats */}
          <div className={cn(rowCls, "h-7")}>
            <div className={labelCls} style={{ width: LABEL }}>
              <ZapIcon className="size-3.5 text-iris" aria-hidden />
              <span className="text-xs font-semibold text-fg">Beats</span>
              <span className="ml-auto font-mono text-2xs text-faint">{effects.length}</span>
            </div>
            {/* biome-ignore lint/a11y/noStaticElementInteractions: double-click the lane to add a beat */}
            <div
              className="relative"
              style={{ width: lane }}
              title="Double-click to add a beat"
              onDoubleClick={(e) => {
                if (e.target === e.currentTarget) onAddEffect(frameAt(e, e.currentTarget));
              }}
            >
              {effects.map((b, k) => {
                const Icon = EFFECT_ICON[b.kind];
                const near = effects.some((o, j) => j !== k && Math.abs(x(o.at) - x(b.at)) < 84);
                const nth = effects.filter(
                  (o, j) => j < k && Math.abs(x(o.at) - x(b.at)) < 20,
                ).length;
                return (
                  <div
                    key={b.index}
                    title={`${b.label} · frame ${pad2(b.at)}`}
                    className={cn(
                      "absolute top-1/2 flex h-5 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center gap-1 rounded-[var(--radius-small)] border px-1.5 text-2xs whitespace-nowrap select-none",
                      b.selected ? "border-accent bg-selected-2 text-fg" : EFFECT_TONE[b.kind],
                    )}
                    style={{ left: x(b.at) + nth * 26 }}
                    onPointerDown={(e) => {
                      if (e.button !== 0) return;
                      e.stopPropagation();
                      (e.currentTarget as Element).setPointerCapture(e.pointerId);
                      drag.current = { x: e.clientX, moved: false };
                    }}
                    onPointerMove={(e) => {
                      const d = drag.current;
                      if (!d || e.buttons !== 1) return;
                      if (!d.moved && Math.abs(e.clientX - d.x) < 4) return;
                      d.moved = true;
                      const laneEl = e.currentTarget.parentElement;
                      if (laneEl) onMoveEffect(b.index, frameAt(e, laneEl), false);
                    }}
                    onPointerUp={(e) => {
                      const d = drag.current;
                      drag.current = null;
                      const laneEl = e.currentTarget.parentElement;
                      if (d?.moved && laneEl) onMoveEffect(b.index, frameAt(e, laneEl), true);
                      else onSelectEffect(b.index);
                    }}
                  >
                    <Icon className="size-3" aria-hidden />
                    {b.selected || !near ? b.label : null}
                  </div>
                );
              })}
            </div>
          </div>

          {/* Joints */}
          <JointRows
            rows={rows}
            lane={lane}
            per={per}
            selected={selectedRow}
            onSelect={selectRow}
            onScrub={scrub}
          />
          {rows.length === 0 ? (
            <div className={cn(rowCls, "h-14")}>
              <div className={labelCls} style={{ width: LABEL }} />
              <p className="self-center px-4 text-xs text-faint">
                No joints keyed here yet. Pick a pose and drag a dot on the character.
              </p>
            </div>
          ) : null}
          <div className="flex-1" />

          <Playhead read={liveFrame} on={playing} frame={frame} x={x} />
        </div>
      </div>
    </section>
  );
}

const ROW =
  "flex h-6 border-b border-line/70 [contain-intrinsic-size:auto_24px] [content-visibility:auto]";
const ROW_LABEL =
  "sticky left-0 z-10 flex shrink-0 items-center gap-2 border-r border-line px-3 text-left";

/**
 * One row per keyed joint. Memoised and independent of the playhead, so playing and scrubbing
 * don't touch it; rows scrolled out of view aren't laid out or painted (`content-visibility`).
 */
const JointRows = memo(function JointRows({
  rows,
  lane,
  per,
  selected,
  onSelect,
  onScrub,
}: {
  rows: SheetRow[];
  lane: number;
  per: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  onScrub: (f: number) => void;
}) {
  return (
    <>
      {rows.map((r) => {
        const on = selected === r.id;
        return (
          <div key={r.id} className={cn(ROW, on && "bg-selected")}>
            <button
              type="button"
              aria-pressed={on}
              onClick={() => onSelect(on ? null : r.id)}
              className={cn(
                ROW_LABEL,
                on ? "bg-[color-mix(in_srgb,var(--accent)_10%,var(--bg))]" : "bg-bg",
              )}
              style={{ width: LABEL }}
            >
              <span className="size-1.5 shrink-0 rounded-full border border-faint" />
              <span
                className={cn("min-w-0 flex-1 truncate text-xs", on ? "text-accent" : "text-fg")}
              >
                {r.label}
              </span>
              <span className="truncate font-mono text-2xs text-faint">{r.id}</span>
            </button>
            <div className="relative" style={{ width: lane }}>
              {r.frames.map((f) => (
                <button
                  key={f}
                  type="button"
                  title={`${r.label} · frame ${pad2(f)}`}
                  aria-label={`${r.label} key at frame ${f}`}
                  onClick={() => {
                    onScrub(f);
                    onSelect(r.id);
                  }}
                  className={cn(
                    "absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[1.5px]",
                    on
                      ? "bg-accent ring-2 ring-accent/25 hover:bg-accent-2"
                      : "bg-muted hover:bg-fg",
                  )}
                  style={{ left: PAD + f * per }}
                />
              ))}
            </div>
          </div>
        );
      })}
    </>
  );
});

/** While playing, only the playhead re-renders each frame; the rows stay still. */
function Playhead({
  read,
  on,
  frame,
  x,
}: {
  read: (() => number) | undefined;
  on: boolean;
  frame: number;
  x: (f: number) => number;
}) {
  const f = useLive(() => (read && on ? read() : frame), on && read !== undefined);
  return (
    <div
      className="pointer-events-none absolute top-0 bottom-0 z-30 w-px bg-accent"
      style={{ left: LABEL + x(f) }}
    >
      <span className="absolute top-1 left-1/2 -translate-x-1/2 rounded-[var(--radius-small)] bg-accent px-1 font-mono text-2xs font-semibold text-accent-fg">
        {pad2(f)}
      </span>
    </div>
  );
}
