import { useEffect, useRef, useState } from "react";
import { useStudio } from "@/data/project";
import type { ClipLook } from "@/generated/ClipLook";
import type { EditClip } from "@/generated/EditClip";
import type { EditDoc } from "@/generated/EditDoc";
import type { EditOp } from "@/generated/EditOp";
import type { StudioMedia } from "@/generated/StudioMedia";
import { SliderField } from "@/kit";
import {
  CropFrameIcon,
  Gauge,
  Palette,
  RotateCw,
  Scissors,
  SlidersIcon,
  Volume2,
  VolumeX,
} from "@/kit/icons";
import { clipLen } from "../engine/ops";
import { clock } from "../items";
import { AdjustSliders, LookStrip, QuickButton, QuickFoot, type QuickMode } from "../quick/parts";
import { lookOps, SHAPES, type ShapeId, shapeOfSettings, shapeSettings, speedOps } from "./actions";
import { useEditor } from "./context";
import { useClipStill } from "./still";

/*
 * The quick video editor's tools (a recording or video opened from Studio's files), like a
 * phone's: trim its ends, a look, four color sliders, speed, sound and shape. They change the
 * one clip the video is; the full editor (timeline, shelf, inspector) is for work made in Studio.
 */

type Mode = "trim" | "looks" | "adjust" | "speed" | "sound" | "shape";

const MODES: QuickMode<Mode>[] = [
  { id: "trim", label: "Trim", icon: Scissors },
  { id: "looks", label: "Looks", icon: Palette },
  { id: "adjust", label: "Adjust", icon: SlidersIcon },
  { id: "speed", label: "Speed", icon: Gauge },
  { id: "sound", label: "Sound", icon: Volume2 },
  { id: "shape", label: "Shape", icon: CropFrameIcon },
];

const SPEEDS = [0.25, 0.5, 1, 1.5, 2, 4];

/** A recording's marked moments (seconds into the file). */
export interface QuickMark {
  t: number;
  label: string;
}

/** The video the quick editor changes: the first file on the first picture track. */
export function mainClip(doc: EditDoc): EditClip | undefined {
  for (const t of doc.tracks) {
    if (t.kind !== "video") continue;
    const c = t.clips.find((x) => x.source.kind === "media");
    if (c) return c;
  }
  return undefined;
}

/** How much a clip of `a` (width ÷ height) grows to fill a frame of `f` with no bars. */
export function fillScale(a: number, f: number): number {
  return Math.max(a / f, f / a);
}

export function QuickBar({ marks }: { marks: readonly QuickMark[] }) {
  const ed = useEditor();
  const [mode, setMode] = useState<Mode>("trim");
  const clip = mainClip(ed.doc);
  return (
    <QuickFoot modes={MODES} mode={mode} onMode={setMode}>
      {clip ? (
        <Controls mode={mode} clip={clip} marks={marks} />
      ) : (
        <span className="text-faint text-xs">This video has no clip to change.</span>
      )}
    </QuickFoot>
  );
}

function Controls({
  mode,
  clip,
  marks,
}: {
  mode: Mode;
  clip: EditClip;
  marks: readonly QuickMark[];
}) {
  const ed = useEditor();
  const studio = useStudio();
  const still = useClipStill(ed.engine, mode === "looks" ? clip : undefined);
  const path = clip.source.kind === "media" ? clip.source.path : "";
  const media: StudioMedia | undefined = studio
    ?.flatMap((s) => s.media)
    .find((m) => m.path === path);

  if (mode === "trim") return <Trim clip={clip} marks={marks} />;
  if (mode === "looks")
    return <LookStrip still={still} look={clip.look} onPick={(l) => ed.apply(lookOps(clip, l))} />;
  if (mode === "adjust")
    return (
      <AdjustSliders
        look={clip.look}
        onChange={(l: ClipLook) => ed.preview(lookOps(clip, l))}
        onCommit={(l: ClipLook) => {
          ed.preview(null);
          ed.apply(lookOps(clip, l));
        }}
      />
    );
  if (mode === "speed")
    return (
      <>
        {SPEEDS.map((s) => (
          <QuickButton
            key={s}
            label={s === 1 ? "Normal" : `${s}×`}
            on={clip.speed === s}
            onClick={() => ed.apply(speedOps(ed.doc, clip.id, s))}
          >
            <span className="font-medium text-xs tabular-nums">{s}×</span>
          </QuickButton>
        ))}
      </>
    );
  if (mode === "sound") {
    if (media?.hasAudio === false)
      return <span className="text-faint text-xs">This video has no sound.</span>;
    const set = (v: number): EditOp[] => [{ op: "set", clip: clip.id, path: "volume", value: v }];
    const muted = clip.volume === 0;
    return (
      <>
        <QuickButton
          icon={muted ? VolumeX : Volume2}
          label={muted ? "Muted" : "Mute"}
          on={muted}
          onClick={() => ed.apply(set(muted ? 1 : 0))}
        />
        <div className="grid w-72 gap-1">
          <span className="text-2xs text-muted">Volume</span>
          <SliderField
            label="Volume"
            value={Math.round(clip.volume * 100)}
            min={0}
            max={200}
            suffix="%"
            onChange={(v) => ed.preview(set(v / 100))}
            onCommit={(v) => {
              ed.preview(null);
              ed.apply(set(v / 100));
            }}
          />
        </div>
      </>
    );
  }
  return <Shape clip={clip} media={media} />;
}

/** The frame's shape (the video filling it), and turning the video. */
function Shape({ clip, media }: { clip: EditClip; media: StudioMedia | undefined }) {
  const ed = useEditor();
  const s = ed.doc.settings;
  const shape = shapeOfSettings(s);
  const turned = Math.abs(clip.transform.rotate % 180) === 90;
  const w = media?.width ?? s.width;
  const h = media?.height ?? s.height;
  // The video's own shape as it shows (turned on its side, it's the other way round).
  const own = turned ? h / w : w / h;
  const original = Math.abs(s.width / s.height - own) < 0.01;
  /** Fill the new frame (no bars), as a phone crops. */
  const fill = (frame: number): EditOp => ({
    op: "set",
    clip: clip.id,
    path: "transform.scale",
    value: Math.abs(frame - own) < 0.01 ? 1 : Math.round(fillScale(own, frame) * 1000) / 1000,
  });
  const to = (id: ShapeId) => {
    const next = shapeSettings(s, id, Math.min(s.width, s.height));
    ed.apply([{ op: "settings", settings: next }, fill(next.width / next.height)]);
  };
  const toOriginal = () => {
    const short = Math.min(s.width, s.height);
    const even = (n: number) => Math.max(16, Math.round(n / 2) * 2);
    const next =
      own >= 1
        ? { ...s, width: even(short * own), height: even(short) }
        : { ...s, width: even(short), height: even(short / own) };
    ed.apply([{ op: "settings", settings: next }, fill(next.width / next.height)]);
  };
  const outline = (rw: number, rh: number) => {
    const k = 18 / Math.max(rw, rh);
    return (
      <span
        aria-hidden
        className="rounded-[2px] border-[1.5px] border-current"
        style={{ width: rw * k, height: rh * k }}
      />
    );
  };
  return (
    <>
      <QuickButton label="Original" on={original} onClick={toOriginal}>
        {outline(own >= 1 ? 16 : 16 * own, own >= 1 ? 16 / own : 16)}
      </QuickButton>
      {SHAPES.map((x) => (
        <QuickButton
          key={x.id}
          label={x.id}
          on={!original && shape === x.id}
          onClick={() => to(x.id)}
        >
          {outline(x.w, x.h)}
        </QuickButton>
      ))}
      <span aria-hidden className="h-10 w-px bg-line" />
      <QuickButton
        icon={RotateCw}
        label="Turn"
        onClick={() => {
          const rotate = (clip.transform.rotate + 90) % 360;
          const sideways = Math.abs(rotate % 180) === 90;
          const a = sideways ? h / w : w / h;
          const frame = s.width / s.height;
          ed.apply([
            { op: "set", clip: clip.id, path: "transform.rotate", value: rotate },
            {
              op: "set",
              clip: clip.id,
              path: "transform.scale",
              value: Math.abs(frame - a) < 0.01 ? 1 : Math.round(fillScale(a, frame) * 1000) / 1000,
            },
          ]);
        }}
      />
    </>
  );
}

const MIN_LENGTH = 100_000;

/**
 * The whole file as a bar: the part kept between two handles, the playhead and the recording's
 * marked moments on it. Dragging a handle shows that frame.
 */
function Trim({ clip, marks }: { clip: EditClip; marks: readonly QuickMark[] }) {
  const ed = useEditor();
  const { engine } = ed;
  const bar = useRef<HTMLDivElement>(null);
  const head = useRef<HTMLSpanElement>(null);
  const [drag, setDrag] = useState<{ in: number; out: number } | null>(null);
  const total =
    clip.source.kind === "media" && clip.source.duration !== null ? clip.source.duration : clip.out;
  const cur = drag ?? { in: clip.in, out: clip.out };
  const pct = (t: number) => `${(Math.min(total, Math.max(0, t)) / total) * 100}%`;

  // The playhead, in file time, every frame (no re-render).
  useEffect(() => {
    if (!engine) return;
    return engine.watch(() => {
      const el = head.current;
      if (!el) return;
      const t = clip.in + (engine.time - clip.start) * clip.speed;
      el.style.left = pct(Math.min(clip.out, Math.max(clip.in, t)));
    });
  });

  const at = (x: number) => {
    const r = bar.current?.getBoundingClientRect();
    if (!r) return 0;
    return Math.round(Math.min(1, Math.max(0, (x - r.left) / r.width)) * total);
  };
  const opsFor = (r: { in: number; out: number }): EditOp[] => [
    { op: "set", clip: clip.id, path: "in", value: r.in },
    { op: "set", clip: clip.id, path: "out", value: r.out },
  ];
  const handle = (edge: "in" | "out") => ({
    onPointerDown: (e: React.PointerEvent) => {
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      engine?.pause();
      setDrag({ in: clip.in, out: clip.out });
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (!drag) return;
      const t = at(e.clientX);
      const next =
        edge === "in"
          ? { ...drag, in: Math.min(t, drag.out - MIN_LENGTH) }
          : { ...drag, out: Math.max(t, drag.in + MIN_LENGTH) };
      next.in = Math.max(0, next.in);
      next.out = Math.min(total, next.out);
      setDrag(next);
      ed.preview(opsFor(next));
      const len = (next.out - next.in) / clip.speed;
      engine?.seek(edge === "in" ? clip.start : clip.start + len - 1);
    },
    onPointerUp: () => {
      if (!drag) return;
      const r = drag;
      setDrag(null);
      ed.preview(null);
      if (r.in !== clip.in || r.out !== clip.out) ed.apply(opsFor(r));
    },
  });
  /** Seek to a moment of the file, if it's in the part kept. */
  const seekFile = (t: number) => {
    if (!engine || t < clip.in || t > clip.out) return;
    engine.seek(clip.start + (t - clip.in) / clip.speed);
  };
  const length = drag ? (drag.out - drag.in) / clip.speed : clipLen(clip);

  return (
    <div className="grid w-full max-w-3xl gap-1.5">
      <div className="flex items-center justify-between text-2xs text-muted tabular-nums">
        <span>{clock(cur.in / 1000)}</span>
        <span className="text-fg">{clock(length / 1000)} kept</span>
        <span>{clock(cur.out / 1000)}</span>
      </div>
      <div
        ref={bar}
        role="presentation"
        onPointerDown={(e) => {
          if (e.target === e.currentTarget) seekFile(at(e.clientX));
        }}
        className="relative h-10 rounded-[var(--radius-control)] bg-surface-2"
      >
        <span
          className="pointer-events-none absolute inset-y-0 rounded-[var(--radius-control)] border-2 border-accent bg-selected"
          style={{ left: pct(cur.in), width: `calc(${pct(cur.out)} - ${pct(cur.in)})` }}
        />
        {marks.map((m) => (
          <button
            key={`${m.t}-${m.label}`}
            type="button"
            title={m.label}
            aria-label={`Go to ${m.label}`}
            onClick={() => seekFile(Math.round(m.t * 1e6))}
            className="absolute bottom-1 size-2 -translate-x-1/2 rounded-full bg-fg/70 hover:bg-fg"
            style={{ left: pct(m.t * 1e6) }}
          />
        ))}
        <span
          ref={head}
          aria-hidden
          className="pointer-events-none absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-fg"
        />
        {(["in", "out"] as const).map((edge) => (
          <span
            key={edge}
            role="slider"
            tabIndex={0}
            aria-label={edge === "in" ? "Start" : "End"}
            aria-valuemin={0}
            aria-valuemax={Math.round(total / 1000)}
            aria-valuenow={Math.round(cur[edge] / 1000)}
            {...handle(edge)}
            className="absolute inset-y-0 z-[1] grid w-3 -translate-x-1/2 cursor-ew-resize place-items-center rounded-[var(--radius-small)] bg-accent touch-none"
            style={{ left: pct(cur[edge]) }}
          >
            <span aria-hidden className="h-4 w-0.5 rounded-full bg-accent-fg" />
          </span>
        ))}
      </div>
    </div>
  );
}
