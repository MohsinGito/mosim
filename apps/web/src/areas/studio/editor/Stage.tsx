import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconButton, Menu, Segmented, Spinner } from "@/kit";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  ChevronDown,
  Gauge,
  Grid3x3,
  MaximizeIcon,
  MinimizeIcon,
  Pause,
  Play,
  SlidersIcon,
  Volume2,
  VolumeX,
} from "@/kit/icons";
import { cn } from "@/lib/utils";
import { Engine } from "../engine/engine";
import { applyAll, docDuration } from "../engine/ops";
import type { ScopeKind } from "../engine/scopes";
import { clipAt, timecode } from "../engine/time";
import { QUALITIES, SHAPES, setFrameOps, shapeOfSettings, shapeSettings } from "./actions";
import { useEditor, useEngineState } from "./context";

/*
 * The stage: the picture is the star, fitted to the space, with its shape and quality on chips
 * above and the play deck floating under it. Drag the picked clip on the picture to move it;
 * a click plays or pauses.
 */

export function Stage({
  onEngine,
  toolbar,
  simple = false,
}: {
  onEngine: (e: Engine | null) => void;
  /** Where the view buttons go (the editor's top bar). */
  toolbar: HTMLElement | null;
  /** The quick editor's stage: just the picture and the play deck (its shape is a tool). */
  simple?: boolean;
}) {
  const ed = useEditor();
  const { doc, engine, project } = ed;
  const section = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [safe, setSafe] = useState(false);
  const [scope, setScope] = useState<ScopeKind | null>(null);
  const [full, setFull] = useState(false);
  const [moving, setMoving] = useState<{ x: number; y: number } | null>(null);
  useEngineState(engine);
  const { width, height } = doc.settings;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const refit = () => {
      const s = Math.min(el.clientWidth / width, el.clientHeight / height);
      setSize({ w: Math.floor(width * s), h: Math.floor(height * s) });
    };
    const ro = new ResizeObserver(refit);
    ro.observe(el);
    refit();
    return () => ro.disconnect();
  }, [width, height]);

  // A canvas can be handed to a worker once: each engine gets a new one.
  useEffect(() => {
    const host = holder.current;
    if (!host) return;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-label", "Video");
    canvas.className = "block size-full";
    host.append(canvas);
    const e = new Engine(canvas, project);
    onEngine(e);
    return () => {
      e.destroy();
      canvas.remove();
      onEngine(null);
    };
  }, [project, onEngine]);

  useEffect(() => {
    const on = () => setFull(document.fullscreenElement === section.current);
    document.addEventListener("fullscreenchange", on);
    return () => document.removeEventListener("fullscreenchange", on);
  }, []);

  // The picked clip, when it's a picture on screen now (it can be dragged).
  const one = ed.selected.size === 1 ? [...ed.selected][0] : undefined;
  const movable = () => {
    if (!one || !engine) return undefined;
    for (const t of doc.tracks) {
      if (t.kind === "audio") continue;
      const c = clipAt(t.clips, engine.time);
      if (c?.id === one) return c;
    }
    return undefined;
  };

  const drag = useRef<{
    x: number;
    y: number;
    moved: boolean;
    id?: string;
    tx: number;
    ty: number;
  } | null>(null);
  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const c = movable();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    drag.current = {
      x: e.clientX,
      y: e.clientY,
      moved: false,
      ...(c ? { id: c.id, tx: c.transform.x, ty: c.transform.y } : { tx: 0, ty: 0 }),
    };
  };
  const delta = (e: React.PointerEvent, d = drag.current) => {
    if (!d || !size.w) return { x: 0, y: 0 };
    const k = width / size.w;
    return {
      x: Math.round(d.tx + (e.clientX - d.x) * k),
      y: Math.round(d.ty + (e.clientY - d.y) * k),
    };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d?.id) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 3) return;
    d.moved = true;
    const p = delta(e);
    setMoving(p);
    const c = doc.tracks.flatMap((t) => t.clips).find((x) => x.id === d.id);
    if (c && engine) {
      try {
        engine.setDoc(
          applyAll(doc, [
            ...setFrameOps(c, "transform.x", p.x, height),
            ...setFrameOps(
              { ...c, transform: { ...c.transform, x: p.x } },
              "transform.y",
              p.y,
              height,
            ),
          ]),
        );
      } catch {
        // Out of range while dragging: keep the last good picture.
      }
    }
  };
  const onUp = (e: React.PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setMoving(null);
    if (!d) return;
    if (!d.moved) {
      engine?.toggle();
      return;
    }
    const c = doc.tracks.flatMap((t) => t.clips).find((x) => x.id === d.id);
    if (!c) return;
    const p = delta(e, d);
    const moved = { ...c, transform: { ...c.transform, x: p.x } };
    ed.apply([
      ...setFrameOps(c, "transform.x", p.x, height),
      ...setFrameOps(moved, "transform.y", p.y, height),
    ]);
  };

  const shape = shapeOfSettings(doc.settings);
  const short = Math.min(width, height);
  const setShape = (id: (typeof SHAPES)[number]["id"], q = short) =>
    ed.apply([{ op: "settings", settings: shapeSettings(doc.settings, id, q) }]);
  const problems = engine ? [...new Set(engine.problems.values())] : [];
  const quality = engine?.previewQuality ?? 1;

  return (
    <section ref={section} className="relative flex min-h-0 min-w-0 flex-1 flex-col bg-bg-2">
      {simple ? null : (
        <div className="pointer-events-none absolute inset-x-3 top-2.5 z-10 flex items-center gap-2">
          <Menu
            align="start"
            trigger={
              <button
                type="button"
                className="pointer-events-auto inline-flex h-[26px] shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-line-2 bg-surface/85 px-2.5 text-muted text-xs backdrop-blur-md hover:text-fg"
              >
                <b className="font-semibold text-fg">{shape ?? `${width}×${height}`}</b>
                {short}p · {doc.settings.fps} fps
                <ChevronDown aria-hidden className="size-3" />
              </button>
            }
            items={[
              ...SHAPES.map((x) => ({
                id: x.id,
                label: `${x.id} · ${x.hint}`,
                checked: shape === x.id,
                onSelect: () => setShape(x.id),
              })),
              "separator" as const,
              ...QUALITIES.map((q) => ({
                id: `q${q}`,
                label: q === 2160 ? "4K (2160p)" : `${q}p`,
                checked: short === q,
                onSelect: () => setShape(shape ?? "16:9", q),
              })),
              "separator" as const,
              ...[30, 60].map((f) => ({
                id: `f${f}`,
                label: `${f} frames a second`,
                checked: doc.settings.fps === f,
                onSelect: () =>
                  ed.apply([{ op: "settings", settings: { ...doc.settings, fps: f } }]),
              })),
            ]}
          />
        </div>
      )}
      {toolbar
        ? createPortal(
            <>
              <IconButton
                icon={Grid3x3}
                label="Safe areas"
                active={safe}
                onClick={() => setSafe(!safe)}
              />
              <IconButton
                icon={Gauge}
                label={quality === 1 ? "Full quality preview" : "Half quality preview"}
                active={quality !== 1}
                onClick={() => engine?.setQuality(quality === 1 ? 0.5 : 1)}
              />
              {ed.pro ? (
                <IconButton
                  icon={Activity}
                  label="Color scopes"
                  active={!!scope}
                  onClick={() => setScope(scope ? null : "waveform")}
                />
              ) : null}
              {ed.pro ? (
                <IconButton
                  icon={SlidersIcon}
                  label="Mixer"
                  active={ed.mixer}
                  onClick={() => ed.setMixer(!ed.mixer)}
                />
              ) : null}
            </>,
            toolbar,
          )
        : null}
      {ed.pro && scope ? <ScopePanel kind={scope} onKind={setScope} engine={engine} /> : null}

      <div className={cn("min-h-0 flex-1 px-7 pb-16", simple ? "pt-6" : "pt-12")}>
        <div ref={box} className="grid size-full place-items-center">
          <div
            ref={holder}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            style={{ width: size.w, height: size.h }}
            className={cn(
              "relative overflow-hidden rounded-[6px] bg-bg shadow-float outline outline-1 outline-line",
              moving ? "cursor-grabbing" : one ? "cursor-move" : "cursor-pointer",
            )}
          >
            {safe ? (
              <>
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-[3.5%] z-[1] border border-[var(--stage-frame)] border-dashed"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-[5%] z-[1] border border-[var(--stage-frame)]"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-1/2 z-[1] h-4 w-px -translate-y-1/2 bg-[var(--stage-frame)]"
                />
                <span
                  aria-hidden
                  className="pointer-events-none absolute top-1/2 left-1/2 z-[1] h-px w-4 -translate-x-1/2 bg-[var(--stage-frame)]"
                />
              </>
            ) : null}
          </div>
        </div>
      </div>

      {engine?.notes.size ? (
        <div className="absolute top-14 left-3 flex max-w-md items-center gap-2 rounded-[var(--radius-control)] bg-scrim px-2.5 py-1.5 text-fg text-xs">
          <Spinner className="size-3.5" />
          <span>{[...engine.notes.values()].join(" ")}</span>
        </div>
      ) : null}
      {problems.length ? (
        <div className="absolute bottom-16 left-3 flex max-w-md items-start gap-2 rounded-[var(--radius-control)] bg-scrim px-2.5 py-1.5 text-fg text-xs">
          <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0 text-warn" />
          <span>{problems.join(" ")}</span>
        </div>
      ) : null}
      <Deck
        full={full}
        onFull={() => {
          if (document.fullscreenElement) void document.exitFullscreen();
          else void section.current?.requestFullscreen();
        }}
      />
    </section>
  );
}

/** Play controls floating under the picture; the time updates every frame without re-rendering. */
function Deck({ full, onFull }: { full: boolean; onFull: () => void }) {
  const ed = useEditor();
  const { engine, doc } = ed;
  useEngineState(engine);
  const time = useRef<HTMLSpanElement>(null);
  const fps = doc.settings.fps;
  useEffect(() => {
    if (!engine) return;
    return engine.watch(() => {
      if (time.current) time.current.textContent = timecode(engine.time, fps);
    });
  }, [engine, fps]);
  const playing = engine?.isPlaying ?? false;
  const muted = engine?.isMuted ?? false;
  const step = (n: number) => engine?.seek(engine.time + (n * 1e6) / fps);
  const btn =
    "grid size-7 place-items-center rounded-full text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-40";
  return (
    <div className="absolute bottom-3.5 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-line-2 bg-surface/90 py-1 pr-1.5 pl-3 shadow-float backdrop-blur-md">
      <span className="whitespace-nowrap px-1.5 font-mono text-fg text-xs tabular-nums">
        <span ref={time}>0:00.00</span>
        <span className="text-faint"> / {timecode(docDuration(doc), fps)}</span>
      </span>
      <button
        type="button"
        className={btn}
        title="Back one frame (←)"
        aria-label="Back one frame"
        onClick={() => step(-1)}
      >
        <ArrowLeft aria-hidden className="size-3.5" />
      </button>
      <button
        type="button"
        title={playing ? "Pause (Space)" : "Play (Space)"}
        aria-label={playing ? "Pause" : "Play"}
        disabled={!engine}
        onClick={() => engine?.toggle()}
        className="grid size-[34px] place-items-center rounded-full bg-fg text-bg"
      >
        {playing ? (
          <Pause aria-hidden className="size-3.5" />
        ) : (
          <Play aria-hidden className="size-3.5" />
        )}
      </button>
      <button
        type="button"
        className={btn}
        title="Forward one frame (→)"
        aria-label="Forward one frame"
        onClick={() => step(1)}
      >
        <ArrowRight aria-hidden className="size-3.5" />
      </button>
      <span aria-hidden className="mx-1 h-4 w-px bg-line-2" />
      <button
        type="button"
        className={btn}
        title="Save this frame to Studio as a picture"
        aria-label="Save this frame as a picture"
        onClick={ed.saveFrame}
      >
        <Camera aria-hidden className="size-3.5" />
      </button>
      <button
        type="button"
        className={btn}
        title={muted ? "Sound on" : "Sound off (only here; the edit keeps its sound)"}
        aria-label={muted ? "Sound on" : "Sound off"}
        onClick={() => engine?.setMuted(!muted)}
      >
        {muted ? (
          <VolumeX aria-hidden className="size-3.5" />
        ) : (
          <Volume2 aria-hidden className="size-3.5" />
        )}
      </button>
      <button
        type="button"
        className={btn}
        title={full ? "Leave full screen" : "Full screen"}
        aria-label={full ? "Leave full screen" : "Full screen"}
        onClick={onFull}
      >
        {full ? (
          <MinimizeIcon aria-hidden className="size-3.5" />
        ) : (
          <MaximizeIcon aria-hidden className="size-3.5" />
        )}
      </button>
    </div>
  );
}

const SCOPES: { value: ScopeKind; label: string }[] = [
  { value: "waveform", label: "Waveform" },
  { value: "parade", label: "Parade" },
  { value: "vector", label: "Vector" },
];

/** Color scopes of the picture (pro tools), drawn by the engine on the GPU into its own canvas. */
function ScopePanel({
  kind,
  onKind,
  engine,
}: {
  kind: ScopeKind;
  onKind: (k: ScopeKind | null) => void;
  engine: Engine | null;
}) {
  const holder = useRef<HTMLDivElement>(null);
  // A fresh canvas each time: the engine takes a canvas over for good, so one can't be handed
  // over twice (a kind change, or React running the effect again).
  useEffect(() => {
    const box = holder.current;
    if (!engine || !box) return;
    const c = document.createElement("canvas");
    c.width = 480;
    c.height = 300;
    c.className = "block size-full";
    c.setAttribute("aria-label", `${kind} scope`);
    box.replaceChildren(c);
    engine.setScopes(c, kind);
    return () => {
      engine.setScopes(null, kind);
      c.remove();
    };
  }, [engine, kind]);
  return (
    <div className="absolute top-3 right-3 z-10 grid w-60 gap-1.5 rounded-[var(--radius-card)] border border-line-2 bg-surface/95 p-1.5 shadow-float backdrop-blur-md">
      <Segmented
        size="sm"
        label="Scope"
        value={kind}
        onChange={(k) => onKind(k)}
        options={SCOPES}
      />
      <div
        ref={holder}
        className="aspect-[480/300] w-full overflow-hidden rounded-[var(--radius-control)]"
      />
    </div>
  );
}
