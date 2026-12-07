import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { EditTrack } from "@/generated/EditTrack";
import { Button, FloatDivider, IconButton, Menu, Resizable, Slider } from "@/kit";
import {
  ArrowRight,
  BookmarkPlus,
  Clapperboard,
  ColumnsIcon,
  Copy,
  Eye,
  EyeOff,
  Gauge,
  Hand,
  Layers,
  MagnetIcon,
  MoreHorizontal,
  Move,
  Music,
  Pause,
  Plus,
  PointerIcon,
  RotateCcw,
  Scissors,
  Trash2,
  TypeIcon,
  Volume2,
  VolumeX,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { fits, moveTo, snap, snapTargets, trimTo } from "../engine/drag";
import {
  analysisNow,
  onMediaCache,
  peakLevel,
  peaksNow,
  thumbsNow,
  tileAt,
} from "../engine/media-cache";
import { applyAll, clipEnd, docDuration, TRANSITIONS, type TransitionKind } from "../engine/ops";
import { timecode } from "../engine/time";
import { nextTouching, prevTouching, rippleOps, rollOps, slideOps, slipOps } from "../engine/trims";
import { displayName } from "../items";
import { importFile } from "../Library";
import {
  addTrackOp,
  type Cut,
  canGroup,
  copyClips,
  cuts,
  displayOrder,
  duplicateOps,
  freshIds,
  groupOps,
  lookPreset,
  pasteOps,
  trackName,
  transitionOp,
  ungroupOps,
} from "./actions";
import { DRAG_TYPE, type DragItem, type Tool, useEditor } from "./context";
import { VoiceButton } from "./Voice";

/*
 * The edit's timeline (plan `studio-video`, Phases 3–4): one canvas, only what's in view drawn,
 * redrawn only when something changed or while playing. Tools: select (move, trim, pick), cut
 * (click a clip to cut it there), text (click to add a text), hand (drag to pan). A bar pops up
 * under the picked clip, the playhead carries a cut button, circles between touching clips add
 * transitions. Files and texts dragged from the shelf land where they're dropped.
 */

const RULER = 26;
const ROW: Record<EditTrack["kind"], number> = { video: 58, text: 30, audio: 40 };
const EDGE = 6;
const SNAP_PX = 8;
const DOT = 9;

export const TRANSITION_NAMES: Record<TransitionKind, string> = {
  dissolve: "Dissolve",
  black: "Dip to black",
  slide: "Slide",
  zoom: "Zoom",
};

interface Drag {
  kind: "move" | "head" | "tail" | "scrub" | "pan" | "trim" | "box";
  /** A selection box: where it started (time, y), where it is now, and what was picked before. */
  box?: { t0: number; y0: number; t1: number; y1: number; base: Set<string> };
  /** The other picked clips that move along with the grabbed one, and their tracks. */
  group?: { clip: EditClip; track: number }[];
  /** How far the whole group has moved. */
  delta?: number;
  /** A pro trim: its tool, the edge it holds, and the ops it ends in. */
  tool?: Tool;
  edge?: "head" | "tail" | null;
  ops?: EditOp[];
  clip?: EditClip;
  track?: number;
  /** Pointer time minus clip start at the press. */
  grab: number;
  x0: number;
  scroll0: number;
  moved: boolean;
  start?: number;
  to?: number;
  toTrack?: number;
  ok?: boolean;
}

interface Colors {
  bg: string;
  row: string;
  line: string;
  faint: string;
  muted: string;
  fg: string;
  accent: string;
  accentFg: string;
  surface3: string;
  bad: string;
  video: string;
  text: string;
  audio: string;
}

function readColors(el: Element): Colors {
  const css = getComputedStyle(el);
  const v = (n: string) => css.getPropertyValue(n).trim();
  return {
    bg: v("--bg-2"),
    row: v("--surface"),
    line: v("--line"),
    faint: v("--faint"),
    muted: v("--muted"),
    fg: v("--fg"),
    accent: v("--accent"),
    accentFg: v("--accent-fg"),
    surface3: v("--surface-3"),
    bad: v("--bad"),
    video: v("--iris"),
    text: v("--chart-4"),
    audio: v("--ok"),
  };
}

function label(c: EditClip): string {
  let name =
    c.source.kind === "media"
      ? displayName(c.source.path)
      : c.source.kind === "text"
        ? (c.source.text.split("\n")[0] ?? "")
        : c.source.kind === "compound"
          ? `Group · ${c.source.tracks.reduce((n, t) => n + t.clips.length, 0)} clips`
          : c.source.kind === "adjust"
            ? "Adjustment"
            : "Color";
  const look = lookPreset(c.look);
  if (!look) name += " · Adjusted";
  else if (look.preset.id !== "none") name += ` · ${look.preset.name}`;
  if (c.speed !== 1) name += ` · ${Math.round(c.speed * 100) / 100}×`;
  if (c.reverse) name += " · Backwards";
  return name;
}

const TICKS = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
const MIN_PX = 1;
const MAX_PX = 2000;

const TOOLS: { id: Tool; label: string; key: string; icon: typeof PointerIcon }[] = [
  { id: "select", label: "Select", key: "V", icon: PointerIcon },
  { id: "blade", label: "Cut", key: "C", icon: Scissors },
  { id: "text", label: "Text", key: "T", icon: TypeIcon },
  { id: "hand", label: "Pan", key: "H", icon: Hand },
];

/** The pro trims (shown with More). */
const PRO_TOOLS: { id: Tool; label: string; key: string; icon: typeof PointerIcon; tip: string }[] =
  [
    {
      id: "ripple",
      label: "Ripple",
      key: "R",
      icon: ArrowRight,
      tip: "Trim an edge and move everything after it",
    },
    {
      id: "roll",
      label: "Roll",
      key: "N",
      icon: ColumnsIcon,
      tip: "Move the cut between two clips",
    },
    {
      id: "slip",
      label: "Slip",
      key: "Y",
      icon: Move,
      tip: "Show another part of the clip in the same place",
    },
    {
      id: "slide",
      label: "Slide",
      key: "U",
      icon: Layers,
      tip: "Move a clip between its neighbours",
    },
  ];
const TRIM_TOOLS = new Set<Tool>(["ripple", "roll", "slip", "slide"]);

export function TimelineCanvas({
  tool,
  onTool,
  sounding,
  onSplit,
  onDelete,
  toolbar,
}: {
  /** Where the timeline's tools go (the editor's top bar). */
  toolbar: HTMLElement | null;
  tool: Tool;
  onTool: (t: Tool) => void;
  /** Video files that have sound (their clips show a sound strip). */
  sounding: ReadonlySet<string>;
  /** Cut at the playhead. */
  onSplit: () => void;
  onDelete: (ripple: boolean) => void;
}) {
  const ed = useEditor();
  const { doc, engine, selected, select: onSelect, apply: onOps } = ed;
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLDivElement>(null);
  const headTime = useRef<HTMLSpanElement>(null);
  const view = useRef({ scroll: 0, pxPerSec: 80, width: 600, fitted: false });
  const drag = useRef<Drag | null>(null);
  /** The edit as a pro trim being dragged would leave it. */
  const trimPreview = useRef<EditDoc | null>(null);
  const hover = useRef<{ clip: string; edge: "head" | "tail" | null; x: number } | null>(null);
  const drop = useRef<{ t: number; row: number } | null>(null);
  // Setting `dirty` wakes the draw loop, which runs only while something needs drawing.
  const wake = useRef<() => void>(() => {});
  const dirty = useMemo(() => {
    let on = true;
    return {
      get current() {
        return on;
      },
      set current(v: boolean) {
        on = v;
        if (v) wake.current();
      },
    };
  }, []);
  const colors = useRef<Colors | null>(null);
  const [snapOn, setSnapOn] = useState(true);
  const [picker, setPicker] = useState<{ cut: Cut; x: number; y: number } | null>(null);
  const live = useRef({ doc, selected, tool, snapOn, sounding });
  live.current = { doc, selected, tool, snapOn, sounding };
  const [, setTick] = useState(0);
  const rerender = useCallback(() => setTick((n) => n + 1), []);

  const order = displayOrder(doc);
  const rowH = order.map((ti) => ROW[(doc.tracks[ti] as EditTrack).kind]);
  // Room under the last row for the picked clip's bar.
  const height = RULER + rowH.reduce((a, b) => a + b, 0) + 40;
  const frame = 1e6 / doc.settings.fps;

  const toTime = (x: number) => view.current.scroll + (x / view.current.pxPerSec) * 1e6;
  const toX = (t: number) => ((t - view.current.scroll) / 1e6) * view.current.pxPerSec;

  /** Display row under a y (−1 = none). */
  const rowAt = (y: number): number => {
    let at = RULER;
    for (let k = 0; k < rowH.length; k++) {
      const h = rowH[k] as number;
      if (y >= at && y < at + h) return k;
      at += h;
    }
    return -1;
  };
  const rowY = (k: number) => RULER + rowH.slice(0, k).reduce((a, b) => a + b, 0);
  const rowOfTrack = (ti: number) => order.indexOf(ti);

  const fitAll = useCallback(() => {
    const v = view.current;
    const d = Math.max(docDuration(live.current.doc), 5e6);
    v.pxPerSec = Math.max(MIN_PX, (v.width - 24) / (d / 1e6) / 1.05);
    v.scroll = 0;
    dirty.current = true;
    rerender();
  }, [rerender, dirty]);

  const zoomTo = useCallback(
    (px: number) => {
      const v = view.current;
      const t = engine?.time ?? 0;
      const x = Math.min(v.width - 20, Math.max(20, ((t - v.scroll) / 1e6) * v.pxPerSec));
      v.pxPerSec = Math.min(MAX_PX, Math.max(MIN_PX, px));
      v.scroll = Math.max(0, t - (x / v.pxPerSec) * 1e6);
      dirty.current = true;
      rerender();
    },
    [engine, rerender, dirty],
  );

  // Size and first fit.
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      view.current.width = el.clientWidth;
      if (!view.current.fitted) {
        fitAll();
        view.current.fitted = true;
      }
      dirty.current = true;
    });
    ro.observe(el);
    colors.current = readColors(el);
    return () => ro.disconnect();
  }, [fitAll, dirty]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new edit, selection or tool repaints
  useEffect(() => {
    dirty.current = true;
  }, [doc, selected, tool, sounding]);

  // Zoom keys: = and - zoom, Shift+Z fits.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "=" || e.key === "+") zoomTo(view.current.pxPerSec * 1.4);
      else if (e.key === "-" || e.key === "_") zoomTo(view.current.pxPerSec / 1.4);
      else if (e.key === "Z" && e.shiftKey) fitAll();
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [zoomTo, fitAll]);

  // The in/out band moved.
  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw on a change of range
  useEffect(() => {
    dirty.current = true;
  }, [ed.range]);
  // Waveforms, beats and thumbnails arrive later: draw again when they do.
  useEffect(
    () =>
      onMediaCache(() => {
        dirty.current = true;
      }),
    [dirty],
  );
  // Draw loop: only when dirty or playing.
  useEffect(() => {
    if (!engine) return;
    let raf = 0;
    let lastT = -1;
    let wasPlaying = false;
    const draw = () => {
      raf = 0;
      if (engine.isPlaying) raf = requestAnimationFrame(draw);
      const t = engine.time;
      if (t !== lastT || engine.isPlaying !== wasPlaying) {
        if (engine.isPlaying) {
          const v = view.current;
          const x = ((t - v.scroll) / 1e6) * v.pxPerSec;
          if (x > v.width - 40 || x < 0) v.scroll = Math.max(0, t - (40 / v.pxPerSec) * 1e6);
        }
        lastT = t;
        wasPlaying = engine.isPlaying;
        dirty.current = true;
      }
      if (!dirty.current) return;
      dirty.current = false;
      painter.current(t, engine.isPlaying);
    };
    const kick = () => {
      if (!raf) raf = requestAnimationFrame(draw);
    };
    wake.current = kick;
    // A seek, play or pause moves the playhead without touching `dirty`.
    const off = engine.subscribe(kick);
    kick();
    return () => {
      off();
      wake.current = () => {};
      cancelAnimationFrame(raf);
    };
  }, [engine, dirty]);

  const painter = useRef<(playhead: number, playing: boolean) => void>(() => {});
  painter.current = (playhead: number, playing: boolean) => {
    const c = canvas.current;
    const col = colors.current;
    if (!c || !col) return;
    const v = view.current;
    const dpr = window.devicePixelRatio || 1;
    const w = v.width;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(height * dpr)) {
      c.width = Math.round(w * dpr);
      c.height = Math.round(height * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${height}px`;
    }
    const g = c.getContext("2d");
    if (!g) return;
    const { selected: sel, tool: tl, sounding: snd } = live.current;
    const d = trimPreview.current ?? live.current.doc;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = col.bg;
    g.fillRect(0, 0, w, height);
    g.font = "500 10.5px Inter Variable, Inter, sans-serif";
    g.textBaseline = "middle";

    // Ruler.
    const from = v.scroll;
    const to = toTime(w);
    const step = TICKS.find((s) => s * v.pxPerSec >= 70) ?? 600;
    g.strokeStyle = col.line;
    g.fillStyle = col.faint;
    g.beginPath();
    for (let s = Math.floor(from / 1e6 / step) * step; s * 1e6 <= to; s += step) {
      const x = Math.round(toX(s * 1e6)) + 0.5;
      g.moveTo(x, RULER - 7);
      g.lineTo(x, RULER);
      const m = Math.floor(s / 60);
      const sec = s % 60;
      const text =
        step < 1
          ? `${m}:${sec.toFixed(2).padStart(5, "0")}`
          : `${m}:${String(Math.round(sec)).padStart(2, "0")}`;
      g.fillText(text, x + 4, RULER / 2 - 1);
    }
    const minor = step / 5;
    if (minor * v.pxPerSec >= 6) {
      for (let s = Math.floor(from / 1e6 / minor) * minor; s * 1e6 <= to; s += minor) {
        const x = Math.round(toX(s * 1e6)) + 0.5;
        g.moveTo(x, RULER - 3);
        g.lineTo(x, RULER);
      }
    }
    g.moveTo(0, RULER + 0.5);
    g.lineTo(w, RULER + 0.5);
    g.stroke();
    // In and out points: a band on the ruler.
    const r = ed.range;
    if (r.in !== null || r.out !== null) {
      const a = toX(r.in ?? 0);
      const b = toX(r.out ?? docDuration(d));
      g.fillStyle = col.accent;
      g.globalAlpha = 0.16;
      g.fillRect(a, 0, b - a, RULER);
      g.globalAlpha = 1;
      g.fillRect(a, 0, 2, RULER);
      g.fillRect(b - 2, 0, 2, RULER);
    }
    for (const m of d.markers) {
      const x = toX(m.t);
      if (x < -6 || x > w + 6) continue;
      g.fillStyle = col.text;
      g.beginPath();
      g.moveTo(x - 5, 2);
      g.lineTo(x + 5, 2);
      g.lineTo(x + 5, 8);
      g.lineTo(x, 12);
      g.lineTo(x - 5, 8);
      g.fill();
    }

    // Tracks and clips in view.
    const dr = drag.current;
    order.forEach((ti, k) => {
      const track = d.tracks[ti] as EditTrack;
      const y = rowY(k);
      const h = rowH[k] as number;
      g.fillStyle = col.row;
      g.globalAlpha = track.hidden || track.muted ? 0.4 : 0.6;
      g.fillRect(0, y + 2, w, h - 4);
      g.globalAlpha = 1;
      for (const clip of track.clips) {
        const end = clipEnd(clip);
        if (end < from || clip.start > to) continue;
        const moving =
          dr?.moved && (dr.clip?.id === clip.id || dr.group?.some((m) => m.clip.id === clip.id));
        drawClip(
          g,
          col,
          clip,
          clip.start,
          end,
          y,
          h,
          track,
          sel.has(clip.id),
          moving ? 0.35 : 1,
          w,
          snd,
        );
      }
    });

    // The drag's ghost.
    if (dr?.clip && dr.moved && (dr.kind === "move" || dr.kind === "head" || dr.kind === "tail")) {
      const c0 = dr.clip;
      let start = c0.start;
      let end = clipEnd(c0);
      let ti = dr.track ?? 0;
      if (dr.kind === "move" && dr.start !== undefined) {
        start = dr.start;
        end = start + (end - c0.start);
        ti = dr.toTrack ?? ti;
      } else if (dr.kind === "head" && dr.to !== undefined) start = dr.to;
      else if (dr.kind === "tail" && dr.to !== undefined) end = dr.to;
      const k = rowOfTrack(ti);
      const track = d.tracks[ti] as EditTrack;
      drawClip(
        g,
        col,
        c0,
        start,
        end,
        rowY(k),
        ROW[track.kind],
        track,
        true,
        1,
        w,
        snd,
        dr.ok === false ? col.bad : undefined,
      );
    }

    if (dr?.group && dr.moved && dr.kind === "move" && dr.delta !== undefined) {
      for (const m of dr.group) {
        const k = rowOfTrack(m.track);
        const track = d.tracks[m.track] as EditTrack;
        drawClip(
          g,
          col,
          m.clip,
          m.clip.start + dr.delta,
          clipEnd(m.clip) + dr.delta,
          rowY(k),
          ROW[track.kind],
          track,
          true,
          1,
          w,
          snd,
          dr.ok === false ? col.bad : undefined,
        );
      }
    }

    // Transition circles on cuts between touching video clips.
    for (const cut of cuts(d)) {
      const x = toX(cut.t);
      if (x < -DOT || x > w + DOT) continue;
      const k = rowOfTrack(cut.track);
      const y = rowY(k) + (rowH[k] as number) / 2;
      g.beginPath();
      g.arc(x, y, DOT, 0, Math.PI * 2);
      g.fillStyle = cut.kind ? col.accent : col.surface3;
      g.fill();
      g.strokeStyle = cut.kind ? col.accent : col.line;
      g.stroke();
      g.strokeStyle = cut.kind ? col.accentFg : col.muted;
      g.lineWidth = 1.5;
      g.beginPath();
      if (cut.kind) {
        g.moveTo(x - 3.5, y + 3.5);
        g.lineTo(x + 3.5, y - 3.5);
      } else {
        g.moveTo(x - 3.5, y);
        g.lineTo(x + 3.5, y);
        g.moveTo(x, y - 3.5);
        g.lineTo(x, y + 3.5);
      }
      g.stroke();
      g.lineWidth = 1;
    }

    // Where a dragged file would land, and the cut tool's line.
    const dp = drop.current;
    if (dp) {
      const x = Math.round(toX(dp.t)) + 0.5;
      g.strokeStyle = col.accent;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x, RULER);
      g.lineTo(x, height);
      g.stroke();
      g.lineWidth = 1;
    }
    const hv = hover.current;
    if (tl === "blade" && hv && !dr) {
      const k = order.findIndex((ti) => d.tracks[ti]?.clips.some((c) => c.id === hv.clip));
      if (k >= 0) {
        g.strokeStyle = col.fg;
        g.setLineDash([3, 3]);
        g.beginPath();
        g.moveTo(Math.round(hv.x) + 0.5, rowY(k) + 3);
        g.lineTo(Math.round(hv.x) + 0.5, rowY(k) + (rowH[k] as number) - 3);
        g.stroke();
        g.setLineDash([]);
      }
    }

    // The selection box.
    if (dr?.kind === "box" && dr.moved && dr.box) {
      const bx = dr.box;
      const xa = toX(Math.min(bx.t0, bx.t1));
      const xb = toX(Math.max(bx.t0, bx.t1));
      const ya = Math.max(RULER, Math.min(bx.y0, bx.y1));
      const yb = Math.max(bx.y0, bx.y1);
      g.fillStyle = col.accent;
      g.globalAlpha = 0.12;
      g.fillRect(xa, ya, xb - xa, yb - ya);
      g.globalAlpha = 1;
      g.strokeStyle = col.accent;
      g.strokeRect(
        Math.round(xa) + 0.5,
        Math.round(ya) + 0.5,
        Math.round(xb - xa),
        Math.round(yb - ya),
      );
    }

    // Playhead.
    const px = Math.round(toX(playhead)) + 0.5;
    const on = px >= 0 && px <= w;
    if (on) {
      g.strokeStyle = col.fg;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(px, RULER);
      g.lineTo(px, height);
      g.stroke();
    }
    if (head.current) {
      head.current.style.display = on ? "" : "none";
      const hw = head.current.offsetWidth || 80;
      head.current.style.transform = `translateX(${Math.min(Math.max(0, px - hw / 2), w - hw)}px)`;
    }
    if (headTime.current) headTime.current.textContent = timecode(playhead, d.settings.fps);

    // The picked clip's bar.
    const b = bar.current;
    if (b) {
      let shown = false;
      if (sel.size >= 1 && !playing && !(dr?.moved && dr.kind !== "scrub" && dr.kind !== "pan")) {
        const id =
          sel.size === 1
            ? [...sel][0]
            : d.tracks
                .flatMap((t) => t.clips)
                .filter((c) => sel.has(c.id))
                .sort((a, b) => a.start - b.start)[0]?.id;
        const k = order.findIndex((ti) => d.tracks[ti]?.clips.some((c) => c.id === id));
        const clip = d.tracks[order[k] as number]?.clips.find((c) => c.id === id);
        if (clip) {
          const x0 = toX(clip.start);
          const x1 = toX(clipEnd(clip));
          if (x1 > 0 && x0 < w) {
            const bw = b.offsetWidth || 260;
            const left = Math.min(Math.max(4, Math.max(x0, 0) + 4), Math.max(4, w - bw - 4));
            const top = rowY(k) + (rowH[k] as number) + 2;
            b.style.left = `${left}px`;
            b.style.top = `${top}px`;
            shown = true;
          }
        }
      }
      b.style.display = shown ? "" : "none";
    }
  };

  function drawClip(
    g: CanvasRenderingContext2D,
    col: Colors,
    clip: EditClip,
    start: number,
    end: number,
    y: number,
    h: number,
    track: EditTrack,
    on: boolean,
    alpha: number,
    w: number,
    sounding: ReadonlySet<string>,
    stroke?: string,
  ) {
    const x0 = Math.max(-6, toX(start));
    const x1 = Math.min(w + 6, toX(end));
    const cw = Math.max(2, x1 - x0 - 1.5);
    const top = y + 3;
    const ch = h - 6;
    const fill = clip.source.kind === "color" ? clip.source.color : col[track.kind];
    g.save();
    g.globalAlpha = alpha * (track.kind === "video" ? 0.55 : 0.35);
    g.fillStyle = fill;
    g.beginPath();
    g.roundRect(x0, top, cw, ch, 6);
    g.fill();
    g.clip();
    // A video file's own sound, linked under its picture.
    const withSound =
      track.kind === "video" && clip.source.kind === "media" && sounding.has(clip.source.path);
    const media = clip.source.kind === "media" ? clip.source.path : null;
    // File time (µs) at a timeline x.
    const fileAt = (x: number) =>
      clip.reverse
        ? clip.out - (toTime(x) - clip.start) * clip.speed
        : clip.in + (toTime(x) - clip.start) * clip.speed;
    if (media && track.kind === "video") {
      const th = thumbsNow(ed.project, media);
      if (th) {
        const tileH = withSound ? ch - 14 : ch;
        const tw = (th.tileW * tileH) / th.tileH;
        g.globalAlpha = alpha * 0.85;
        for (let x = Math.max(x0, -tw); x < x0 + cw; x += tw) {
          const i = tileAt(th, fileAt(x));
          g.drawImage(
            th.image,
            (i % th.cols) * th.tileW,
            Math.floor(i / th.cols) * th.tileH,
            th.tileW,
            th.tileH,
            x,
            top,
            tw,
            tileH,
          );
        }
      }
    }
    if (withSound) {
      g.globalAlpha = alpha * 0.35;
      g.fillStyle = col.audio;
      g.fillRect(x0, top + ch - 14, cw, 14);
    }
    if (media && !clip.reverse && (track.kind === "audio" || withSound)) {
      const p = peaksNow(ed.project, media);
      const level = p && peakLevel(p, view.current.pxPerSec / Math.max(0.01, clip.speed));
      if (p && level) {
        const area = track.kind === "audio" ? ch - 4 : 12;
        const mid = track.kind === "audio" ? top + 2 + area / 2 : top + ch - 7;
        const scale = area / 2 / 127;
        const per = (p.rate / level.merged) * 1e-6;
        const n = level.values.length / 2;
        g.globalAlpha = alpha * 0.9;
        g.fillStyle = col.audio;
        const left = Math.max(0, Math.floor(x0));
        const right = Math.min(w, Math.ceil(x0 + cw));
        for (let x = left; x < right; x++) {
          const a = Math.floor(fileAt(x) * per);
          const b = Math.max(a + 1, Math.floor(fileAt(x + 1) * per));
          if (b <= 0 || a >= n) continue;
          let lo = 0;
          let hi = 0;
          for (let i = Math.max(0, a); i < Math.min(n, b); i++) {
            lo = Math.min(lo, level.values[i * 2] as number);
            hi = Math.max(hi, level.values[i * 2 + 1] as number);
          }
          g.fillRect(x, mid - hi * scale, 1, Math.max(1, (hi - lo) * scale));
        }
      }
    }
    // A music clip's beats as small ticks along its top.
    if (media && track.kind === "audio") {
      const a = analysisNow(ed.project, media);
      if (a?.beats.length) {
        g.globalAlpha = alpha * 0.7;
        g.fillStyle = col.fg;
        for (const b of a.beats) {
          if (b < clip.in || b > clip.out) continue;
          const x = toX(clip.start + (b - clip.in) / clip.speed);
          if (x < x0 || x > x0 + cw) continue;
          g.fillRect(Math.round(x), top, 1, 4);
        }
      }
    }
    // Fades as slopes in the corners.
    const fx = (t: number) => (t / 1e6) * view.current.pxPerSec;
    g.globalAlpha = alpha * 0.5;
    g.fillStyle = col.bg;
    if (clip.fadeIn > 0) {
      g.beginPath();
      g.moveTo(x0, top);
      g.lineTo(x0 + fx(clip.fadeIn), top);
      g.lineTo(x0, top + ch);
      g.fill();
    }
    if (clip.fadeOut > 0) {
      g.beginPath();
      g.moveTo(x0 + cw, top);
      g.lineTo(x0 + cw - fx(clip.fadeOut), top);
      g.lineTo(x0 + cw, top + ch);
      g.fill();
    }
    g.globalAlpha = alpha;
    if (cw > 24) {
      g.fillStyle = col.fg;
      g.fillText(label(clip), Math.max(x0, 0) + 7, top + (withSound ? 11 : ch / 2));
    }
    g.restore();
    g.globalAlpha = alpha;
    g.beginPath();
    g.roundRect(x0, top, cw, ch, 6);
    g.strokeStyle = stroke ?? (on ? col.accent : col.line);
    g.lineWidth = on || stroke ? 2 : 1;
    g.stroke();
    g.lineWidth = 1;
    // The picked clip's keys as small diamonds along its bottom.
    if (on) {
      const times = new Set<number>();
      for (const keys of Object.values(clip.keyframes)) for (const k of keys ?? []) times.add(k.t);
      g.fillStyle = col.accent;
      for (const kt of times) {
        const kx = toX(start + kt);
        if (kx < x0 - 4 || kx > x0 + cw + 4) continue;
        const ky = top + ch - 5;
        g.beginPath();
        g.moveTo(kx, ky - 3.5);
        g.lineTo(kx + 3.5, ky);
        g.lineTo(kx, ky + 3.5);
        g.lineTo(kx - 3.5, ky);
        g.fill();
      }
    }
    if (on && cw > 16) {
      g.fillStyle = col.accent;
      g.beginPath();
      g.roundRect(x0 + 3, top + ch / 2 - 9, 3, 18, 1.5);
      g.roundRect(x0 + cw - 6, top + ch / 2 - 9, 3, 18, 1.5);
      g.fill();
    }
    g.globalAlpha = 1;
  }

  /** Beats of the music on the timeline, as timeline times (the clip `skip` aside). */
  function beatTargets(d: typeof doc, skip: string): number[] {
    const out: number[] = [];
    for (const t of d.tracks) {
      if (t.kind !== "audio") continue;
      for (const c of t.clips) {
        if (c.id === skip || c.source.kind !== "media") continue;
        const a = analysisNow(ed.project, c.source.path);
        for (const b of a?.beats ?? []) {
          if (b >= c.in && b <= c.out) out.push(c.start + (b - c.in) / c.speed);
        }
      }
    }
    return out;
  }

  /** The clip (and edge) under a point. */
  const hit = (x: number, y: number) => {
    const k = rowAt(y);
    const ti = order[k];
    const track = ti === undefined ? undefined : live.current.doc.tracks[ti];
    if (!track || ti === undefined) return null;
    const t = toTime(x);
    const slack = (EDGE / view.current.pxPerSec) * 1e6;
    for (const c of track.clips) {
      const end = clipEnd(c);
      if (t < c.start - slack || t > end + slack) continue;
      const edge: "head" | "tail" | null =
        Math.abs(t - c.start) <= slack ? "head" : Math.abs(t - end) <= slack ? "tail" : null;
      if (edge || (t >= c.start && t < end)) return { clip: c, track: ti, edge };
    }
    return null;
  };

  /** The transition circle under a point. */
  const cutAt = (x: number, y: number): Cut | undefined =>
    cuts(live.current.doc).find((c) => {
      const k = rowOfTrack(c.track);
      const cy = rowY(k) + (rowH[k] as number) / 2;
      return Math.hypot(toX(c.t) - x, cy - y) <= DOT + 2;
    });

  const local = (e: { clientX: number; clientY: number }) => {
    const r = (canvas.current as HTMLCanvasElement).getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const slackNow = () => (live.current.snapOn ? (SNAP_PX / view.current.pxPerSec) * 1e6 : 0);
  const onFrame = (t: number) => Math.round(Math.round(t / frame) * frame);

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !engine) return;
    setPicker(null);
    const { x, y } = local(e);
    (e.target as Element).setPointerCapture(e.pointerId);
    const tl = live.current.tool;
    const d = live.current.doc;
    if (tl === "hand") {
      drag.current = { kind: "pan", grab: 0, x0: x, scroll0: view.current.scroll, moved: false };
      return;
    }
    if (y < RULER) {
      const m = d.markers.find((mk) => Math.abs(toX(mk.t) - x) <= 6);
      if (m && e.altKey) {
        onOps([{ op: "removeMarker", id: m.id }]);
        return;
      }
      if (m) {
        engine.seek(m.t);
        return;
      }
      drag.current = { kind: "scrub", grab: 0, x0: x, scroll0: 0, moved: false };
      engine.seek(toTime(x));
      return;
    }
    const cut = cutAt(x, y);
    if (cut && tl === "select") {
      const cr = (canvas.current as HTMLCanvasElement).getBoundingClientRect();
      const k = rowOfTrack(cut.track);
      const cy = rowY(k) + (rowH[k] as number) / 2;
      setPicker({ cut, x: toX(cut.t) + cr.left, y: cy + cr.top + DOT + 6 });
      return;
    }
    const h = hit(x, y);
    if (tl === "blade") {
      if (h) {
        const at = onFrame(snap(toTime(x), [engine.time], slackNow()));
        if (at > h.clip.start && at < clipEnd(h.clip)) {
          onOps([{ op: "split", clip: h.clip.id, at, newId: freshIds(d, 1)[0] as string }]);
        }
      }
      return;
    }
    if (TRIM_TOOLS.has(tl)) {
      if (!h) return;
      onSelect(new Set([h.clip.id]));
      drag.current = {
        kind: "trim",
        tool: tl,
        clip: h.clip,
        track: h.track,
        edge: h.edge,
        grab: toTime(x) - h.clip.start,
        x0: x,
        scroll0: 0,
        moved: false,
      };
      return;
    }
    if (tl === "text") {
      const ti = order[rowAt(y)];
      const track = ti === undefined ? undefined : d.tracks[ti];
      ed.addText(
        undefined,
        Math.max(0, onFrame(toTime(x))),
        track?.kind === "text" ? track.id : undefined,
      );
      onTool("select");
      return;
    }
    if (!h) {
      const add = e.shiftKey || e.metaKey;
      const base = add ? new Set(live.current.selected) : new Set<string>();
      if (!add) onSelect(base);
      const t = toTime(x);
      drag.current = {
        kind: "box",
        box: { t0: t, y0: y, t1: t, y1: y, base },
        grab: 0,
        x0: x,
        scroll0: 0,
        moved: false,
      };
      return;
    }
    let sel = live.current.selected;
    if (e.shiftKey || e.metaKey) {
      const next = new Set(sel);
      if (next.has(h.clip.id)) next.delete(h.clip.id);
      else next.add(h.clip.id);
      onSelect(next);
      sel = next;
    } else if (!sel.has(h.clip.id)) {
      const only = new Set([h.clip.id]);
      onSelect(only);
      sel = only;
    }
    const group =
      !h.edge && sel.size > 1 && sel.has(h.clip.id)
        ? d.tracks.flatMap((t, ti) =>
            t.clips
              .filter((c) => c.id !== h.clip.id && sel.has(c.id))
              .map((c) => ({ clip: c, track: ti })),
          )
        : undefined;
    drag.current = {
      ...(group ? { group } : {}),
      kind: h.edge ?? "move",
      clip: h.clip,
      track: h.track,
      grab: toTime(x) - h.clip.start,
      x0: x,
      scroll0: 0,
      moved: false,
    };
  };

  const onMove = (e: React.PointerEvent) => {
    if (!engine) return;
    const { x, y } = local(e);
    const dr = drag.current;
    const d = live.current.doc;
    if (!dr) {
      const h = y >= RULER ? hit(x, y) : null;
      const next = h ? { clip: h.clip.id, edge: h.edge, x } : null;
      const tl = live.current.tool;
      if (
        next?.clip !== hover.current?.clip ||
        next?.edge !== hover.current?.edge ||
        (tl === "blade" && next?.x !== hover.current?.x)
      ) {
        hover.current = next;
        dirty.current = true;
      }
      if (canvas.current) {
        const overCut = tl === "select" && y >= RULER && cutAt(x, y);
        const overMarker = y < RULER && d.markers.some((m) => Math.abs(toX(m.t) - x) <= 6);
        canvas.current.style.cursor = TRIM_TOOLS.has(tl)
          ? h && (tl === "slip" || tl === "slide" || h.edge)
            ? "ew-resize"
            : "default"
          : tl === "hand"
            ? "grab"
            : tl === "blade"
              ? h
                ? "crosshair"
                : "default"
              : tl === "text"
                ? "text"
                : overCut || overMarker
                  ? "pointer"
                  : h?.edge
                    ? "ew-resize"
                    : h
                      ? "grab"
                      : "default";
      }
      return;
    }
    if (dr.kind === "pan") {
      view.current.scroll = Math.max(0, dr.scroll0 - ((x - dr.x0) / view.current.pxPerSec) * 1e6);
      dirty.current = true;
      return;
    }
    if (dr.kind === "scrub") {
      engine.seek(toTime(x));
      return;
    }
    if (dr.kind === "box" && dr.box) {
      const bx = dr.box;
      if (!dr.moved && Math.abs(x - dr.x0) < 3 && Math.abs(y - bx.y0) < 3) return;
      dr.moved = true;
      bx.t1 = toTime(x);
      bx.y1 = y;
      const ta = Math.min(bx.t0, bx.t1);
      const tb = Math.max(bx.t0, bx.t1);
      const ya = Math.min(bx.y0, bx.y1);
      const yb = Math.max(bx.y0, bx.y1);
      const next = new Set(bx.base);
      order.forEach((ti, k) => {
        const top = rowY(k);
        if (top + (rowH[k] as number) < ya || top > yb) return;
        for (const c of (d.tracks[ti] as EditTrack).clips) {
          if (clipEnd(c) > ta && c.start < tb) next.add(c.id);
        }
      });
      const cur = live.current.selected;
      if (next.size !== cur.size || [...next].some((id) => !cur.has(id))) onSelect(next);
      dirty.current = true;
      return;
    }
    if (!dr.moved && Math.abs(x - dr.x0) < 3) return;
    dr.moved = true;
    const clip = dr.clip as EditClip;
    if (dr.kind === "trim") {
      const track = d.tracks[dr.track ?? 0] as EditTrack;
      const targets = [...snapTargets(d, clip.id, engine.time), ...beatTargets(d, clip.id)];
      const t = snap(toTime(x), targets, slackNow());
      let ops: EditOp[] = [];
      if (dr.tool === "ripple" && dr.edge) ops = rippleOps(d, clip.id, dr.edge, t, frame);
      else if (dr.tool === "roll" && dr.edge) {
        const left = dr.edge === "tail" ? clip : prevTouching(track, clip);
        if (left && (dr.edge === "head" || nextTouching(track, clip))) {
          ops = rollOps(d, left.id, t, frame);
        }
      } else if (dr.tool === "slip") {
        ops = slipOps(
          d,
          clip.id,
          -Math.round(((x - dr.x0) / view.current.pxPerSec) * 1e6 * clip.speed),
        );
      } else if (dr.tool === "slide") {
        ops = slideOps(d, clip.id, snap(toTime(x) - dr.grab, targets, slackNow()), frame);
      }
      dr.ops = ops;
      try {
        trimPreview.current = ops.length ? applyAll(d, ops) : null;
        ed.preview(ops.length ? ops : null);
      } catch {
        trimPreview.current = null;
      }
      dirty.current = true;
      return;
    }
    const slack = slackNow();
    const targets = [...snapTargets(d, clip.id, engine.time), ...beatTargets(d, clip.id)];
    const track = d.tracks[dr.track ?? 0] as EditTrack;
    if (dr.kind === "move" && dr.group?.length) {
      const all = [{ clip, track: dr.track ?? 0 }, ...dr.group];
      const ids = new Set(all.map((m) => m.clip.id));
      const groupTargets = targets.filter(
        (t) => !all.some((m) => t === m.clip.start || t === clipEnd(m.clip)),
      );
      const lowest = Math.min(...all.map((m) => m.clip.start));
      const delta = Math.max(
        -lowest,
        moveTo(clip, toTime(x) - dr.grab, groupTargets, slack) - clip.start,
      );
      dr.delta = delta;
      dr.start = clip.start + delta;
      dr.toTrack = dr.track ?? 0;
      dr.ok = all.every((m) =>
        (d.tracks[m.track] as EditTrack).clips.every(
          (c) =>
            ids.has(c.id) ||
            !(m.clip.start + delta < clipEnd(c) && c.start < clipEnd(m.clip) + delta),
        ),
      );
      dirty.current = true;
      return;
    }
    if (dr.kind === "move") {
      const ti = order[rowAt(y)];
      const over = ti === undefined ? undefined : d.tracks[ti];
      dr.toTrack = over && ti !== undefined && over.kind === track.kind ? ti : (dr.track ?? 0);
      const start = moveTo(clip, toTime(x) - dr.grab, targets, slack);
      dr.start = start;
      dr.ok = fits(d.tracks[dr.toTrack] as EditTrack, start, clipEnd(clip) - clip.start, clip.id);
    } else if (dr.kind === "head" || dr.kind === "tail") {
      dr.to = trimTo(track, clip, dr.kind, toTime(x), targets, slack, frame);
      dr.ok = true;
    }
    dirty.current = true;
  };

  const onUp = () => {
    const dr = drag.current;
    drag.current = null;
    dirty.current = true;
    if (dr?.kind === "pan") {
      rerender();
      return;
    }
    if (dr?.kind === "box") {
      // A plain click on empty space still moves the playhead.
      if (!dr.moved && engine) engine.seek(toTime(dr.x0));
      return;
    }
    if (dr?.kind === "trim") {
      trimPreview.current = null;
      ed.preview(null);
      if (dr.ops?.length) onOps(dr.ops);
      return;
    }
    if (!dr?.clip || !dr.moved || !dr.ok) return;
    const clip = dr.clip;
    const d = live.current.doc;
    if (dr.kind === "move" && dr.group?.length && dr.delta !== undefined) {
      const delta = dr.delta;
      if (!delta) return;
      onOps(
        [clip, ...dr.group.map((m) => m.clip)].map(
          (c): EditOp => ({ op: "move", clip: c.id, start: c.start + delta }),
        ),
      );
      return;
    }
    if (dr.kind === "move" && dr.start !== undefined) {
      const toTrack =
        dr.toTrack !== undefined && dr.toTrack !== dr.track ? d.tracks[dr.toTrack]?.id : undefined;
      if (dr.start === clip.start && !toTrack) return;
      onOps([
        { op: "move", clip: clip.id, start: dr.start, ...(toTrack ? { track: toTrack } : {}) },
      ]);
    } else if ((dr.kind === "head" || dr.kind === "tail") && dr.to !== undefined) {
      const now = dr.kind === "head" ? clip.start : clipEnd(clip);
      if (dr.to !== now) onOps([{ op: "trim", clip: clip.id, edge: dr.kind, to: dr.to }]);
    }
  };

  const onWheel = (e: React.WheelEvent) => {
    const v = view.current;
    if (e.ctrlKey || e.metaKey) {
      const { x } = local(e);
      const at = toTime(x);
      v.pxPerSec = Math.min(MAX_PX, Math.max(MIN_PX, v.pxPerSec * Math.exp(-e.deltaY * 0.01)));
      v.scroll = Math.max(0, at - (x / v.pxPerSec) * 1e6);
    } else if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      v.scroll = Math.max(0, v.scroll + (delta / v.pxPerSec) * 1e6);
    } else return;
    dirty.current = true;
    rerender();
  };

  // Ctrl/⌘ + wheel must not zoom the page.
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const stop = (e: WheelEvent) => {
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) e.preventDefault();
    };
    c.addEventListener("wheel", stop, { passive: false });
    return () => c.removeEventListener("wheel", stop);
  }, []);

  // Close the transition picker on a click elsewhere or Escape.
  useEffect(() => {
    if (!picker) return;
    const away = (e: PointerEvent) => {
      if (!(e.target as Element).closest("[data-transition-picker]")) setPicker(null);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setPicker(null);
    // Not this very click (it's still on its way up when the picker opens).
    const later = setTimeout(() => window.addEventListener("pointerdown", away), 0);
    window.addEventListener("keydown", esc);
    return () => {
      clearTimeout(later);
      window.removeEventListener("pointerdown", away);
      window.removeEventListener("keydown", esc);
    };
  }, [picker]);

  // Dropping files and texts from the shelf (or the computer).
  const dragTarget = (e: React.DragEvent) => {
    const { x, y } = local(e);
    const slack = slackNow();
    const t = Math.max(
      0,
      snap(
        toTime(x),
        [
          ...snapTargets(live.current.doc, "", engine?.time ?? 0),
          ...beatTargets(live.current.doc, ""),
        ],
        slack,
      ),
    );
    return { t: onFrame(t), row: rowAt(y) };
  };
  const onDragOver = (e: React.DragEvent) => {
    const types = e.dataTransfer.types;
    if (!types.includes(DRAG_TYPE) && !types.includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    drop.current = dragTarget(e);
    dirty.current = true;
  };
  const onDragLeave = () => {
    drop.current = null;
    dirty.current = true;
  };
  const onDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const at = dragTarget(e);
    drop.current = null;
    dirty.current = true;
    const ti = order[at.row];
    const track = ti === undefined ? undefined : live.current.doc.tracks[ti]?.id;
    const raw = e.dataTransfer.getData(DRAG_TYPE);
    if (raw) {
      const item = JSON.parse(raw) as DragItem;
      if (item.kind === "text") ed.addText(item.style, at.t, track);
      else if (item.path)
        void ed.addFile(item.path, {
          at: at.t,
          ...(track ? { track } : {}),
          ...(item.game ? { game: true } : {}),
        });
      return;
    }
    const files = [...e.dataTransfer.files];
    void (async () => {
      let t = at.t;
      for (const f of files) {
        try {
          const path = await importFile(ed.project, f);
          const id = await ed.addFile(path, { at: t, ...(track ? { track } : {}) });
          const c = id
            ? live.current.doc.tracks.flatMap((x) => x.clips).find((x) => x.id === id)
            : undefined;
          if (c) t = clipEnd(c);
        } catch (err) {
          toast.error((err as Error).message);
        }
      }
    })();
  };

  const addMarker = () => {
    if (!engine) return;
    const t = onFrame(engine.time);
    const there = doc.markers.find((m) => Math.abs(m.t - t) < frame);
    if (there) onOps([{ op: "removeMarker", id: there.id }]);
    else {
      const used = new Set(doc.markers.map((m) => m.id));
      let n = 1;
      while (used.has(`m${n}`)) n++;
      onOps([{ op: "addMarker", marker: { id: `m${n}`, t, label: "" } }]);
    }
  };

  // M adds a marker (or removes the one at the playhead).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el?.closest("input, textarea, select, [contenteditable=true], [role=dialog]")) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== "m") return;
      e.preventDefault();
      addMarkerRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const addMarkerRef = useRef(addMarker);
  addMarkerRef.current = addMarker;

  const one = selected.size === 1 ? [...selected][0] : undefined;
  const oneClip = one ? doc.tracks.flatMap((t) => t.clips).find((c) => c.id === one) : undefined;
  const oneKind = one ? ed.kindOf(one) : undefined;
  const playhead = engine?.time ?? 0;
  const picked = doc.tracks.flatMap((t) => t.clips).filter((c) => selected.has(c.id));
  const many = picked.length > 1;
  const canCut = picked.some((c) => playhead > c.start && playhead < clipEnd(c));
  const zoomValue = Math.log(view.current.pxPerSec / MIN_PX) / Math.log(MAX_PX / MIN_PX);

  return (
    <Resizable
      id="studio.video.timeline"
      edge="top"
      size={300}
      min={140}
      max={720}
      as="section"
      className="flex flex-col border-line border-t bg-bg"
    >
      {toolbar
        ? createPortal(
            <>
              <div className="flex flex-1 items-center gap-1">
                <Menu
                  align="start"
                  trigger={
                    <Button size="sm" variant="ghost" icon={Plus}>
                      Track
                    </Button>
                  }
                  items={[
                    {
                      label: "Video track",
                      icon: Clapperboard,
                      onSelect: () => onOps([addTrackOp(doc, "video")]),
                    },
                    {
                      label: "Text track",
                      icon: TypeIcon,
                      onSelect: () => onOps([addTrackOp(doc, "text")]),
                    },
                    {
                      label: "Sound track",
                      icon: Music,
                      onSelect: () => onOps([addTrackOp(doc, "audio")]),
                    },
                  ]}
                />
                {ed.pro ? <VoiceButton /> : null}
              </div>
              <div
                role="toolbar"
                aria-label="Timeline tools"
                className="absolute left-1/2 inline-flex -translate-x-1/2 items-center gap-0.5 rounded-[var(--radius-control)] border border-line bg-bg-2 p-0.5"
              >
                {TOOLS.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    aria-pressed={tool === t.id}
                    title={`${t.label} (${t.key})`}
                    onClick={() => onTool(t.id)}
                    className={cn(
                      "inline-flex h-5 items-center gap-1 rounded-[calc(var(--radius-control)-3px)] px-1.5 text-muted text-xs hover:text-fg [&_svg]:size-3",
                      tool === t.id && "bg-surface-3 text-fg",
                    )}
                  >
                    <t.icon aria-hidden />
                    {t.id === "hand" ? null : t.label}
                  </button>
                ))}
                {ed.pro
                  ? PRO_TOOLS.map((t) => (
                      <button
                        key={t.id}
                        type="button"
                        aria-pressed={tool === t.id}
                        title={`${t.label}: ${t.tip} (${t.key})`}
                        onClick={() => onTool(t.id)}
                        className={cn(
                          "inline-flex h-5 items-center gap-1 rounded-[calc(var(--radius-control)-3px)] px-1.5 text-muted text-xs hover:text-fg [&_svg]:size-3",
                          tool === t.id && "bg-surface-3 text-fg",
                        )}
                      >
                        <t.icon aria-hidden />
                        {t.label}
                      </button>
                    ))
                  : null}
              </div>
              <div className="flex flex-1 items-center justify-end gap-1">
                <IconButton
                  icon={MagnetIcon}
                  label={snapOn ? "Snapping on" : "Snapping off"}
                  active={snapOn}
                  onClick={() => setSnapOn(!snapOn)}
                />
                <IconButton
                  icon={BookmarkPlus}
                  label="Marker at the playhead (Alt-click one to remove it)"
                  shortcut="M"
                  onClick={addMarker}
                />
                <FloatDivider />
                <Slider
                  label="Zoom"
                  value={Math.max(0, Math.min(1, zoomValue))}
                  min={0}
                  max={1}
                  step={0.001}
                  onChange={(v) => zoomTo(MIN_PX * (MAX_PX / MIN_PX) ** v)}
                  className="w-28"
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={fitAll}
                  title="Fit the whole edit (Shift+Z)"
                >
                  Fit
                </Button>
              </div>
            </>,
            toolbar,
          )
        : null}
      <div className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden">
        <div className="flex" style={{ minHeight: height }}>
          <div
            className="flex w-[150px] shrink-0 flex-col border-line border-r"
            style={{ paddingTop: RULER }}
          >
            {order.map((ti) => {
              const t = doc.tracks[ti] as EditTrack;
              const name = trackName(doc, ti);
              const Icon = t.kind === "video" ? Clapperboard : t.kind === "text" ? TypeIcon : Music;
              return (
                <div
                  key={t.id}
                  style={{ height: ROW[t.kind] }}
                  className="group flex items-center gap-1.5 pr-1 pl-2 text-muted text-xs"
                >
                  <span
                    className={cn(
                      "grid size-5 shrink-0 place-items-center rounded-[var(--radius-small)] bg-surface-2 text-faint",
                      t.kind === "video" && "text-accent",
                    )}
                  >
                    <Icon aria-hidden className="size-3" />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  {t.kind !== "text" ? (
                    <IconButton
                      size="sm"
                      icon={t.muted ? VolumeX : Volume2}
                      label={t.muted ? `Unmute ${name}` : `Mute ${name}`}
                      className={cn(t.muted && "text-warn")}
                      onClick={() => onOps([{ op: "setTrack", track: t.id, muted: !t.muted }])}
                    />
                  ) : null}
                  {t.kind !== "audio" ? (
                    <IconButton
                      size="sm"
                      icon={t.hidden ? EyeOff : Eye}
                      label={t.hidden ? `Show ${name}` : `Hide ${name}`}
                      className={cn(t.hidden && "text-warn")}
                      onClick={() => onOps([{ op: "setTrack", track: t.id, hidden: !t.hidden }])}
                    />
                  ) : null}
                  <span className="hidden group-hover:inline-flex has-[[data-state=open]]:inline-flex">
                    <Menu
                      trigger={
                        <IconButton size="sm" icon={MoreHorizontal} label={`${name} options`} />
                      }
                      items={[
                        {
                          label: t.clips.length
                            ? `Delete track and its ${t.clips.length} clip${t.clips.length === 1 ? "" : "s"}`
                            : "Delete track",
                          icon: Trash2,
                          danger: true,
                          onSelect: () => onOps([{ op: "removeTrack", track: t.id }]),
                        },
                      ]}
                    />
                  </span>
                </div>
              );
            })}
          </div>
          {/* biome-ignore lint/a11y/noStaticElementInteractions: a drop target for the shelf */}
          <div
            ref={wrap}
            className="relative min-w-0 flex-1 overflow-hidden"
            style={{ height }}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <canvas
              ref={canvas}
              aria-label="Timeline"
              className="block touch-none select-none"
              onPointerDown={onDown}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onPointerLeave={() => {
                if (hover.current) {
                  hover.current = null;
                  dirty.current = true;
                }
              }}
              onWheel={onWheel}
              onDoubleClick={(e) => {
                if (local(e).y < RULER) fitAll();
              }}
            />
            {/* The playhead's head: the time and a cut button. */}
            <div
              ref={head}
              className="pointer-events-none absolute top-[3px] left-0 z-10 flex items-center gap-0.5 rounded-full bg-fg py-0.5 pr-0.5 pl-2 font-mono font-semibold text-2xs text-bg shadow-float"
            >
              <span ref={headTime}>0:00.00</span>
              <button
                type="button"
                title="Cut here (B)"
                aria-label="Cut at the playhead"
                onClick={onSplit}
                className="pointer-events-auto grid size-[18px] place-items-center rounded-full bg-bg text-fg hover:bg-surface-3"
              >
                <Scissors aria-hidden className="size-3" />
              </button>
            </div>
            {/* The picked clip's bar. */}
            <div
              ref={bar}
              style={{ display: "none" }}
              className="absolute z-10 flex items-center gap-0.5 rounded-[var(--radius-card)] border border-line-2 bg-surface/95 p-[3px] shadow-float backdrop-blur-md"
            >
              <BarButton
                icon={Scissors}
                label="Cut"
                title="Cut it at the playhead (B)"
                disabled={!canCut}
                onClick={onSplit}
              />
              {oneKind !== "text" &&
              oneClip?.source.kind !== "compound" &&
              oneClip?.source.kind !== "adjust" ? (
                <BarButton
                  icon={Gauge}
                  label="Speed"
                  title="Speed"
                  onClick={() => ed.setFacet("speed")}
                />
              ) : null}
              {oneKind === "video" &&
              oneClip?.source.kind === "media" &&
              oneClip.source.duration != null ? (
                <BarButton
                  icon={RotateCcw}
                  label={oneClip.reverse ? "Forward" : "Reverse"}
                  title={
                    oneClip.reverse
                      ? "Play it forward again"
                      : "Play it backwards (the sound goes quiet)"
                  }
                  onClick={() =>
                    onOps([
                      { op: "set", clip: oneClip.id, path: "reverse", value: !oneClip.reverse },
                    ])
                  }
                />
              ) : null}
              {oneClip?.source.kind === "compound" ? (
                <BarButton
                  icon={Layers}
                  label="Ungroup"
                  title="Put its clips back on the timeline (⇧⌘G)"
                  onClick={() => {
                    onOps(ungroupOps(doc, oneClip.id));
                    ed.select(new Set());
                  }}
                />
              ) : null}
              {oneKind === "video" && oneClip?.source.kind === "media" ? (
                <BarButton
                  icon={Pause}
                  label="Freeze"
                  title="Hold the picture at the playhead for 2 seconds"
                  onClick={() => one && ed.freeze(one)}
                />
              ) : null}
              {many && canGroup(doc, [...selected]) ? (
                <BarButton
                  icon={Layers}
                  label="Group"
                  title="Join them into one clip (⌘G)"
                  onClick={() => {
                    const [id] = freshIds(doc, 1, "g");
                    if (!id) return;
                    onOps(groupOps(doc, [...selected], id));
                    ed.select(new Set([id]));
                  }}
                />
              ) : null}
              <BarButton
                icon={Copy}
                label="Copy"
                title={
                  many
                    ? "Put a copy of them right after the last one (⌘C and ⌘V copy and paste)"
                    : "Put a copy right after it (⌘C and ⌘V copy and paste)"
                }
                onClick={() => {
                  if (one) {
                    onOps(duplicateOps(doc, one));
                    return;
                  }
                  if (!many) return;
                  const { ops, ids } = pasteOps(
                    doc,
                    copyClips(doc, selected),
                    Math.max(...picked.map(clipEnd)),
                  );
                  if (!ops.length) return;
                  onOps(ops);
                  ed.select(new Set(ids));
                }}
              />
              <FloatDivider />
              <button
                type="button"
                title="Delete (Shift+Delete closes the gap)"
                aria-label="Delete"
                onClick={(e) => onDelete(e.shiftKey)}
                className="grid h-6 w-7 place-items-center rounded-[var(--radius-control)] text-bad hover:bg-surface-3"
              >
                <Trash2 aria-hidden className="size-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
      {picker
        ? createPortal(
            <div
              data-transition-picker
              style={{ left: picker.x, top: picker.y }}
              className="fixed z-50 grid w-56 -translate-x-1/2 gap-1 rounded-[var(--radius-card)] border border-line-2 bg-surface-2 p-2 shadow-float"
            >
              <span className="px-1 font-semibold text-2xs text-faint uppercase tracking-wide">
                Transition
              </span>
              <div className="grid grid-cols-2 gap-1">
                {[null, ...TRANSITIONS].map((k) => (
                  <button
                    key={k ?? "none"}
                    type="button"
                    onClick={() => {
                      onOps(transitionOp(doc, picker.cut.clip, k));
                      setPicker(null);
                    }}
                    className={cn(
                      "h-7 rounded-[var(--radius-control)] px-2 text-left text-xs hover:bg-surface-3",
                      picker.cut.kind === k ? "bg-selected text-fg" : "text-muted",
                    )}
                  >
                    {k ? TRANSITION_NAMES[k] : "None"}
                  </button>
                ))}
              </div>
            </div>,
            document.body,
          )
        : null}
    </Resizable>
  );
}

function BarButton({
  icon: Icon,
  label,
  title,
  onClick,
  disabled,
}: {
  icon: typeof Scissors;
  label: string;
  title: string;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className="inline-flex h-6 items-center gap-1 rounded-[var(--radius-control)] px-2 text-muted text-xs hover:bg-surface-3 hover:text-fg disabled:pointer-events-none disabled:opacity-40"
    >
      <Icon aria-hidden className="size-3.5" />
      {label}
    </button>
  );
}
