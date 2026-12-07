import {
  type DrawCommand,
  drawBounds,
  drawList,
  type Pt,
  type ResolveRegion,
  type Rig,
  RigRenderer,
  type View,
  type XrayLine,
  xrayList,
} from "@mosim/runtime/rig";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

export interface StageApi {
  /** Rig space → CSS pixels inside the stage. */
  toScreen(p: Pt): Pt;
  /** CSS pixels inside the stage → rig space. */
  toRig(x: number, y: number): Pt;
  /** CSS pixels per rig unit. */
  zoom: number;
}

export interface StageLayer {
  list: DrawCommand[];
  silhouette?: [number, number, number, number] | null;
}

/** X-ray line colours by kind, as token classes. */
const XRAY_STROKE: Record<XrayLine["kind"], string> = {
  joint: "stroke-bad",
  region: "stroke-iris opacity-60",
  hull: "stroke-warn",
  triangles: "stroke-warn opacity-30",
  box: "stroke-ok",
  path: "stroke-accent",
  point: "stroke-iris",
  clip: "stroke-accent opacity-70",
};

/** The x-ray over a stage: joints, hulls, triangles, paths, hit shapes, points and masks. */
function Xray({ rig, api }: { rig: Rig; api: StageApi }) {
  const lines = xrayList(rig);
  return (
    <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
      {lines.map((l, i) => {
        const pts: string[] = [];
        for (let k = 0; k + 1 < l.points.length; k += 2) {
          const [x, y] = api.toScreen([l.points[k] ?? 0, l.points[k + 1] ?? 0]);
          pts.push(`${x.toFixed(1)},${y.toFixed(1)}`);
        }
        const Shape = l.closed ? "polygon" : "polyline";
        return (
          <Shape
            // biome-ignore lint/suspicious/noArrayIndexKey: lines are rebuilt every frame
            key={i}
            points={pts.join(" ")}
            className={cn("fill-none", XRAY_STROKE[l.kind])}
            strokeWidth={l.kind === "joint" ? 2 : 1}
          />
        );
      })}
    </svg>
  );
}

/**
 * A value read every animation frame while `on` (a playhead, a clock): only the caller re-renders
 * when it changes, not the screen around it. Off, it is read on each render.
 */
export function useLive<T>(read: () => T, on: boolean): T {
  const reader = useRef(read);
  reader.current = read;
  const [value, setValue] = useState(read);
  useEffect(() => {
    if (!on) return;
    let raf = 0;
    const loop = () => {
      const v = reader.current();
      setValue((old) => (Object.is(old, v) ? old : v));
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [on]);
  return on ? value : read();
}

/**
 * A rig on a WebGL canvas. `tick(dt)` runs before drawing (advance a player, pose a frame);
 * `layers()` are drawn behind (onion skins); `overlay` is SVG/HTML in screen space built from the
 * stage's transform, rebuilt when the rig is posed again (with `liveOverlay`) or the view moves.
 * Off screen, nothing is drawn. Wheel zooms, Alt/middle-drag (or any drag with `panning`) pans,
 * F refits.
 *
 * With `live` (the default) it poses and draws every animation frame. With `live` off (a paused
 * editor) it poses only after the inputs change, and a zoom or pan just redraws the last pose:
 * a big character costs nothing while idle, and the view stays smooth.
 */
export function RigStage({
  rig,
  resolve,
  pageSource,
  tick,
  animate = true,
  live = true,
  version = 0,
  bounds,
  layers,
  silhouette = false,
  xray = false,
  overlay,
  liveOverlay = true,
  panning = false,
  className,
  background,
  fitKey,
}: {
  rig: Rig | null;
  resolve: ResolveRegion;
  /** The image for a texture page (loaded by the caller), or null while loading. */
  pageSource: (page: string) => TexImageSource | null;
  tick?: ((dt: number) => void) | undefined;
  animate?: boolean;
  /** Pose every frame (playing, physics); off, pose only when the inputs change. */
  live?: boolean;
  /** Bump to redraw when not animating. */
  version?: number;
  /** What to fit in view (rig space); defaults to the first frame's bounds. */
  bounds?: { x: number; y: number; width: number; height: number } | null | undefined;
  layers?: (() => StageLayer[]) | undefined;
  silhouette?: boolean;
  /** Draw joints, mesh hulls, paths, hit shapes, points and masks over the rig. */
  xray?: boolean;
  overlay?: ((api: StageApi) => ReactNode) | undefined;
  /** The hand tool: a plain drag pans the view, and the overlay lets the pointer through. */
  panning?: boolean;
  /** Rebuild the overlay every frame (it follows the moving rig); off, only when the view moves. */
  liveOverlay?: boolean;
  className?: string;
  background?: string;
  /** Change to refit the view. */
  fitKey?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const renderer = useRef<RigRenderer | null>(null);
  const [error, setError] = useState<string | null>(null);
  const view = useRef<View | null>(null);
  const [, setFrame] = useState(0);
  /** What the next frame must redo: pose the rig (inputs changed), or only draw (view moved). */
  const dirty = useRef({ pose: true, view: true });
  const props = useRef({
    rig,
    resolve,
    pageSource,
    tick,
    layers,
    silhouette,
    bounds,
    animate,
    overlay,
    liveOverlay,
    xray,
    live,
  });
  // A parent render hands new inputs (its tick and layers close over the new state): pose again.
  // The stage's own overlay refresh re-renders with the same inputs and doesn't count.
  const was = props.current;
  if (
    was.tick !== tick ||
    was.layers !== layers ||
    was.rig !== rig ||
    was.silhouette !== silhouette ||
    was.resolve !== resolve ||
    was.live !== live
  )
    dirty.current.pose = true;
  props.current = {
    rig,
    resolve,
    pageSource,
    tick,
    layers,
    silhouette,
    bounds,
    animate,
    overlay,
    liveOverlay,
    xray,
    live,
  };
  const redraw = useRef<() => void>(() => {});

  // biome-ignore lint/correctness/useExhaustiveDependencies: refit when the key changes
  useEffect(() => {
    view.current = null;
    dirty.current.pose = true;
    redraw.current();
  }, [fitKey]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    try {
      renderer.current = new RigRenderer(c);
    } catch (e) {
      setError((e as Error).message);
      return;
    }
    const r = renderer.current;
    let raf = 0;
    let last = performance.now();
    let visible = true;
    let shown = "";
    // The picture each page was uploaded from: a page whose source hands out a different picture
    // (another character with the same page name, a replaced part image) is uploaded again.
    const uploaded = new Map<string, TexImageSource | null>();
    const sync = (list: DrawCommand[], pageSource: (page: string) => TexImageSource | null) => {
      for (const cmd of list) {
        if (cmd.kind !== "draw") continue;
        const src = pageSource(cmd.page);
        if (uploaded.has(cmd.page) && uploaded.get(cmd.page) === src) continue;
        if (src) r.setTexture(cmd.page, src);
        else r.deleteTexture(cmd.page);
        uploaded.set(cmd.page, src);
      }
    };
    // The last pose's draw lists, redrawn as they are when only the view moves.
    let list: DrawCommand[] = [];
    let extra: StageLayer[] = [];
    let posed = false;
    // The canvas's CSS size, kept by the ResizeObserver (not read per frame: that forces layout).
    let css = { w: c.clientWidth || 300, h: c.clientHeight || 150 };
    const draw = (dt: number) => {
      const p = props.current;
      if (!p.rig) return;
      const pose = p.live || dirty.current.pose || !posed;
      dirty.current.pose = false;
      dirty.current.view = false;
      if (pose) {
        p.tick?.(dt);
        list = drawList(p.rig, p.resolve);
        sync(list, p.pageSource);
        extra = p.layers?.() ?? [];
        for (const layer of extra) sync(layer.list, p.pageSource);
        posed = true;
      }
      const { width, height } = r.fit(css.w, css.h);
      const dpr = globalThis.devicePixelRatio || 1;
      if (!view.current) {
        const b = p.bounds ?? drawBounds(list);
        if (b && b.width > 0 && b.height > 0) {
          const zoom = Math.min(width / (b.width * 1.25), height / (b.height * 1.2));
          view.current = { x: b.x + b.width / 2, y: b.y + b.height / 2, zoom };
        } else if (b) view.current = { x: b.x, y: b.y, zoom: dpr };
      }
      const v = view.current ?? { x: 0, y: 0, zoom: dpr };
      let first = true;
      for (const layer of extra) {
        r.render(layer.list, v, { keep: !first, silhouette: layer.silhouette ?? null });
        first = false;
      }
      r.render(list, v, {
        keep: !first,
        silhouette: p.silhouette ? [0.06, 0.06, 0.08, 1] : null,
      });
      // Re-render the overlay only when it must follow the rig, or the view itself moved.
      const seen = `${v.x},${v.y},${v.zoom},${width},${height}`;
      const follow = p.xray || (p.overlay && p.liveOverlay);
      if ((pose && follow) || ((p.overlay || p.xray) && seen !== shown)) {
        shown = seen;
        setFrame((f) => (f + 1) % 1_000_000);
      }
    };
    // Animating stages draw on the next frame (many wheel events in one frame make one draw);
    // still ones draw at once.
    redraw.current = () => {
      if (props.current.animate) dirty.current.view = true;
      else draw(0);
    };
    const loop = (now: number) => {
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      const p = props.current;
      // Out of sight, a still stage keeps up with new inputs (rare: they change when its pictures
      // load or the body changes), so it is ready, pictures on the GPU, the moment it is shown.
      const due = visible
        ? p.live || dirty.current.pose || dirty.current.view
        : !p.live && (dirty.current.pose || !posed);
      if (p.animate && due) draw(dt);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    // A hidden stage (a step kept loaded behind another) reports 0×0: keep the last size, so
    // showing it again doesn't reallocate the canvas and re-upload everything.
    const ro = new ResizeObserver(([entry]) => {
      const w = entry?.contentRect.width ?? 0;
      const h = entry?.contentRect.height ?? 0;
      if (w < 1 || h < 1) return;
      css = { w, h };
      redraw.current();
    });
    ro.observe(c);
    // Stages scrolled out of view (a gallery of reels) stop drawing until they come back.
    const io = new IntersectionObserver(([entry]) => {
      visible = entry?.isIntersecting ?? true;
    });
    io.observe(c);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      io.disconnect();
      r.dispose();
      renderer.current = null;
      // Hand the context back once the canvas is really gone (not on a remount of the same one):
      // browsers keep ~16 live and drop the oldest past that, often the thumbnail canvas.
      setTimeout(() => {
        if (!c.isConnected)
          c.getContext("webgl2")?.getExtension("WEBGL_lose_context")?.loseContext();
      });
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: redraw when inputs change while paused
  useEffect(() => {
    if (animate) return;
    dirty.current.pose = true;
    redraw.current();
  }, [version, rig, silhouette, xray, animate]);

  const dpr = globalThis.devicePixelRatio || 1;
  const api: StageApi = {
    toScreen: ([x, y]) => {
      const v = view.current ?? { x: 0, y: 0, zoom: dpr };
      const w = (host.current?.clientWidth ?? 0) / 2;
      const h = (host.current?.clientHeight ?? 0) / 2;
      return [((x - v.x) * v.zoom) / dpr + w, h - ((y - v.y) * v.zoom) / dpr];
    },
    toRig: (sx, sy) => {
      const v = view.current ?? { x: 0, y: 0, zoom: dpr };
      const w = (host.current?.clientWidth ?? 0) / 2;
      const h = (host.current?.clientHeight ?? 0) / 2;
      return [((sx - w) * dpr) / v.zoom + v.x, ((h - sy) * dpr) / v.zoom + v.y];
    },
    zoom: (view.current?.zoom ?? dpr) / dpr,
  };

  const pan = useRef<{ x: number; y: number } | null>(null);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: wheel zoom and drag pan on a canvas
    <div
      ref={host}
      className={cn(
        "relative h-full w-full overflow-hidden",
        panning && "cursor-grab active:cursor-grabbing",
        !background && "dot-grid bg-bg",
        className,
      )}
      style={background ? { background } : undefined}
      onWheel={(e) => {
        const v = view.current;
        if (!v) return;
        const before = api.toRig(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
        v.zoom *= Math.exp(-e.deltaY * 0.0015);
        const after = api.toRig(e.nativeEvent.offsetX, e.nativeEvent.offsetY);
        v.x += before[0] - after[0];
        v.y += before[1] - after[1];
        redraw.current();
      }}
      onPointerDown={(e) => {
        if (e.button === 1 || e.altKey || (panning && e.button === 0)) {
          e.currentTarget.setPointerCapture(e.pointerId);
          pan.current = { x: e.clientX, y: e.clientY };
        }
      }}
      onPointerMove={(e) => {
        const v = view.current;
        if (!pan.current || !v) return;
        v.x -= ((e.clientX - pan.current.x) * dpr) / v.zoom;
        v.y += ((e.clientY - pan.current.y) * dpr) / v.zoom;
        pan.current = { x: e.clientX, y: e.clientY };
        redraw.current();
      }}
      onPointerUp={() => {
        pan.current = null;
      }}
      onKeyDown={(e) => {
        if (e.key === "f" || e.key === "F") {
          view.current = null;
          dirty.current.pose = true;
          redraw.current();
        }
      }}
    >
      <canvas ref={canvas} className="absolute inset-0 h-full w-full" />
      {xray && rig ? <Xray rig={rig} api={api} /> : null}
      {overlay ? (
        <div className={cn("absolute inset-0", panning && "pointer-events-none")}>
          {overlay(api)}
        </div>
      ) : null}
      {error ? (
        <p className="absolute bottom-3 left-3 font-mono text-xs text-bad">{error}</p>
      ) : null}
    </div>
  );
}
