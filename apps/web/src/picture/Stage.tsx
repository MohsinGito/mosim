import { type ReactNode, useEffect, useRef, useState } from "react";
import type { LayerTransform } from "@/generated/LayerTransform";
import type { PicDoc } from "@/generated/PicDoc";
import type { PicLayer } from "@/generated/PicLayer";
import { cn } from "@/lib/utils";
import { CanvasViewport } from "../areas/shared/canvas/CanvasViewport";
import { boundsOf, corners, type Pt } from "./doc";
import type { PictureEngine, Selection } from "./engine/engine";
import type { Mode, SelectOp, StrokePoint } from "./engine/protocol";
import { PAINT_TOOLS, type Tool, type ToolSettings } from "./tools";

export type Rect = { x: number; y: number; w: number; h: number };

/** What the stage asks the editor to do. */
export interface StageActions {
  /** A layer's place while dragging (`done` once let go). */
  transform: (layer: PicLayer, t: LayerTransform, done: boolean) => void;
  /** Picks the layer drawn at a point. */
  pickLayer: (x: number, y: number) => void;
  select: (op: SelectOp) => void;
  /** A paint stroke starts; false = it can't here (it said why). */
  strokeStart: (pt: StrokePoint) => boolean;
  strokeMove: (pts: StrokePoint[]) => void;
  strokeEnd: (pts: StrokePoint[]) => void;
  /** A click with fill, color picker or a clone source (Alt). */
  click: (x: number, y: number, alt: boolean) => void;
  gradient: (from: Pt, to: Pt) => void;
  /** The text or shape tool placed a box (from one corner to the other; a click = a point). */
  place: (tool: "text" | "shape", from: Pt, to: Pt) => void;
}

const HANDLE = 9;
const SNAP = 6;

function modeOf(e: { shiftKey: boolean; altKey: boolean }, base: Mode): Mode {
  if (e.shiftKey && e.altKey) return "intersect";
  if (e.shiftKey) return "add";
  if (e.altKey) return "subtract";
  return base;
}

function inside(poly: Pt[], p: Pt): boolean {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i] as Pt;
    const b = poly[j] as Pt;
    if (
      a[1] > p[1] !== b[1] > p[1] &&
      p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]
    )
      c = !c;
  }
  return c;
}

const rot = (v: Pt, deg: number): Pt => {
  const r = (deg * Math.PI) / 180;
  return [v[0] * Math.cos(r) - v[1] * Math.sin(r), v[0] * Math.sin(r) + v[1] * Math.cos(r)];
};

/** The layer's handles: corners and edge middles (index into `corners` order), and turn. */
const HANDLES: {
  id: string;
  at: (c: Pt[]) => Pt;
  opp: (c: Pt[]) => Pt;
  sx: boolean;
  sy: boolean;
}[] = (() => {
  const mid = (a: Pt, b: Pt): Pt => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const c = (i: number) => (cs: Pt[]) => cs[i] as Pt;
  const m = (i: number, j: number) => (cs: Pt[]) => mid(cs[i] as Pt, cs[j] as Pt);
  return [
    { id: "nw", at: c(0), opp: c(2), sx: true, sy: true },
    { id: "ne", at: c(1), opp: c(3), sx: true, sy: true },
    { id: "se", at: c(2), opp: c(0), sx: true, sy: true },
    { id: "sw", at: c(3), opp: c(1), sx: true, sy: true },
    { id: "n", at: m(0, 1), opp: m(3, 2), sx: false, sy: true },
    { id: "e", at: m(1, 2), opp: m(0, 3), sx: true, sy: false },
    { id: "s", at: m(3, 2), opp: m(0, 1), sx: false, sy: true },
    { id: "w", at: m(0, 3), opp: m(1, 2), sx: true, sy: false },
  ];
})();

/** Keeps the engine's canvas sharp for the zoom without drawing more pixels than shown. */
function ScaleSync({
  engine,
  z,
  onZoom,
}: {
  engine: PictureEngine;
  z: number;
  onZoom: (z: number) => void;
}) {
  useEffect(() => {
    onZoom(z);
    const want = Math.min(1, z * (window.devicePixelRatio || 1));
    // Steps of an eighth (and halvings below), so a zoom doesn't redraw at every size.
    const q = want >= 0.125 ? Math.ceil(want * 8) / 8 : 2 ** Math.ceil(Math.log2(want));
    engine.setScale(q);
  }, [engine, z, onZoom]);
  return null;
}

/**
 * The picture on the canvas: the engine's drawing, the selection's outline, and the active
 * tool's handles, guides and previews on top. Pointers become the tools' gestures.
 */
export function Stage({
  engine,
  doc,
  fitKey,
  active,
  tool,
  settings,
  selection,
  editable,
  crop,
  onCrop,
  cropAspect,
  cloneFrom,
  before,
  actions,
  info,
  overlay,
  marks,
  palette,
  under,
  over,
  onBox,
}: {
  engine: PictureEngine;
  doc: PicDoc;
  fitKey: string;
  active: PicLayer | null;
  tool: Tool;
  settings: ToolSettings;
  selection: Selection;
  editable: boolean;
  crop: Rect | null;
  onCrop: (r: Rect) => void;
  /** Width / height the crop keeps, if any. */
  cropAspect: number | null;
  cloneFrom: Pt | null;
  /** The saved picture shown over the canvas (compare). */
  before: string | null;
  actions: StageActions;
  info?: ReactNode;
  overlay?: ReactNode;
  /**
   * More marks over the picture, in its pixels (a mode's guides), given how many picture
   * pixels one screen pixel is.
   */
  marks?: ((px: number) => ReactNode) | undefined;
  /** Tools floating top left (an embedded editor's rail). */
  palette?: ReactNode;
  /** Shown under and over the picture, in its pixels (what surrounds it where it is used). */
  under?: ReactNode;
  over?: ReactNode;
  /** The picture's box on screen (document pixels across it). */
  onBox?: (el: HTMLDivElement | null) => void;
}) {
  const W = doc.width;
  const H = doc.height;
  const box = useRef<HTMLDivElement | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const ants = useRef<HTMLCanvasElement>(null);
  const [zoom, setZoom] = useState(1);
  const [hover, setHover] = useState<Pt | null>(null);
  const [drag, setDrag] = useState<
    | { kind: "shape"; tool: Tool; from: Pt; to: Pt }
    | { kind: "lasso"; points: Pt[] }
    | { kind: "line"; from: Pt; to: Pt }
    | null
  >(null);
  const [poly, setPoly] = useState<Pt[]>([]);
  const [guides, setGuides] = useState<{ x: number[]; y: number[] }>({ x: [], y: [] });

  // The engine's canvas lives in the box.
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    el.appendChild(engine.canvas);
    return () => {
      engine.canvas.remove();
    };
  }, [engine]);

  useEffect(() => {
    const c = ants.current;
    if (!c || !selection) return;
    c.width = selection.ants.width;
    c.height = selection.ants.height;
    const x = c.getContext("2d");
    x?.clearRect(0, 0, c.width, c.height);
    x?.drawImage(selection.ants, 0, 0);
  }, [selection]);

  // A point lasso: Enter closes, Esc drops it; leaving the tool drops it.
  useEffect(() => {
    if (tool !== "polygon") setPoly([]);
  }, [tool]);
  useEffect(() => {
    if (!poly.length) return;
    const key = (e: KeyboardEvent) => {
      if (e.key === "Enter" && poly.length > 2) {
        actions.select({
          op: "shape",
          shape: { kind: "path", points: poly },
          mode: modeOf(e, settings.mode),
          feather: settings.feather,
        });
        setPoly([]);
      } else if (e.key === "Escape") setPoly([]);
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", key, true);
    return () => window.removeEventListener("keydown", key, true);
  }, [poly, actions, settings.mode, settings.feather]);

  const at = (e: { clientX: number; clientY: number }): Pt => {
    const r = box.current?.getBoundingClientRect();
    if (!r) return [0, 0];
    return [((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H];
  };

  const follow = (move: (e: PointerEvent) => void, up: (e: PointerEvent) => void) => {
    const m = (e: PointerEvent) => move(e);
    const u = (e: PointerEvent) => {
      window.removeEventListener("pointermove", m);
      window.removeEventListener("pointerup", u);
      window.removeEventListener("pointercancel", u);
      up(e);
    };
    window.addEventListener("pointermove", m);
    window.addEventListener("pointerup", u);
    window.addEventListener("pointercancel", u);
  };

  const pt = (e: PointerEvent | React.PointerEvent): StrokePoint => {
    const [x, y] = at(e);
    return {
      x,
      y,
      p: e.pointerType === "pen" ? Math.max(0.05, e.pressure) : 1,
      t: performance.timeOrigin + e.timeStamp,
    };
  };

  /** Snaps a moved box to the canvas and the other layers (within a few screen pixels). */
  const snap = (b: Rect, layer: string): { dx: number; dy: number; gx: number[]; gy: number[] } => {
    const xs = [0, W / 2, W];
    const ys = [0, H / 2, H];
    for (const l of doc.layers) {
      if (l.id === layer || l.hidden || l.source.kind === "adjust") continue;
      const o = boundsOf(corners(l));
      xs.push(o.x, o.x + o.w / 2, o.x + o.w);
      ys.push(o.y, o.y + o.h / 2, o.y + o.h);
    }
    const near = (mine: number[], all: number[]) => {
      let best: { d: number; at: number } | null = null;
      for (const m of mine)
        for (const a of all) {
          const d = a - m;
          if (Math.abs(d) * zoom <= SNAP && (!best || Math.abs(d) < Math.abs(best.d)))
            best = { d, at: a };
        }
      return best;
    };
    const sx = near([b.x, b.x + b.w / 2, b.x + b.w], xs);
    const sy = near([b.y, b.y + b.h / 2, b.y + b.h], ys);
    return { dx: sx?.d ?? 0, dy: sy?.d ?? 0, gx: sx ? [sx.at] : [], gy: sy ? [sy.at] : [] };
  };

  const moveLayer = (e: React.PointerEvent, l: PicLayer) => {
    const from = at(e);
    const t0 = l.transform;
    const b0 = boundsOf(corners(l));
    let moved = false;
    let last = t0;
    follow(
      (ev) => {
        const p = at(ev);
        let dx = p[0] - from[0];
        let dy = p[1] - from[1];
        if (!moved && Math.hypot(dx, dy) * zoom < 3) return;
        moved = true;
        if (ev.shiftKey) {
          if (Math.abs(dx) > Math.abs(dy)) dy = 0;
          else dx = 0;
        }
        const s = ev.altKey
          ? { dx: 0, dy: 0, gx: [], gy: [] }
          : snap({ ...b0, x: b0.x + dx, y: b0.y + dy }, l.id);
        setGuides({ x: s.gx, y: s.gy });
        last = { ...t0, x: t0.x + dx + s.dx, y: t0.y + dy + s.dy };
        actions.transform(l, last, false);
      },
      (ev) => {
        setGuides({ x: [], y: [] });
        if (moved) actions.transform(l, last, true);
        else {
          const p = at(ev);
          actions.pickLayer(p[0], p[1]);
        }
      },
    );
  };

  const scaleLayer = (l: PicLayer, id: string) => {
    const h = HANDLES.find((x) => x.id === id);
    if (!h) return;
    const cs = corners(l);
    const fixed = h.opp(cs);
    const t0 = l.transform;
    const v0 = rot([h.at(cs)[0] - fixed[0], h.at(cs)[1] - fixed[1]], -t0.rotate);
    let last = t0;
    follow(
      (ev) => {
        const p = at(ev);
        const v = rot([p[0] - fixed[0], p[1] - fixed[1]], -t0.rotate);
        let fx = h.sx && Math.abs(v0[0]) > 1e-6 ? v[0] / v0[0] : 1;
        let fy = h.sy && Math.abs(v0[1]) > 1e-6 ? v[1] / v0[1] : 1;
        if (h.sx && h.sy && !ev.shiftKey) {
          const k = (v[0] * v0[0] + v[1] * v0[1]) / (v0[0] * v0[0] + v0[1] * v0[1]);
          fx = k;
          fy = k;
        }
        fx = Math.max(0.01, fx);
        fy = Math.max(0.01, fy);
        const half = rot([(v0[0] * fx) / 2, (v0[1] * fy) / 2], t0.rotate);
        last = {
          ...t0,
          x: fixed[0] + half[0],
          y: fixed[1] + half[1],
          scaleX: t0.scaleX * fx,
          scaleY: t0.scaleY * fy,
        };
        actions.transform(l, last, false);
      },
      () => actions.transform(l, last, true),
    );
  };

  const turnLayer = (e: React.PointerEvent, l: PicLayer) => {
    const t0 = l.transform;
    const c: Pt = [t0.x, t0.y];
    const a0 = Math.atan2(at(e)[1] - c[1], at(e)[0] - c[0]);
    let last = t0;
    follow(
      (ev) => {
        const p = at(ev);
        let deg = t0.rotate + ((Math.atan2(p[1] - c[1], p[0] - c[0]) - a0) * 180) / Math.PI;
        if (ev.shiftKey) deg = Math.round(deg / 15) * 15;
        deg = ((((deg + 180) % 360) + 360) % 360) - 180;
        last = { ...t0, rotate: Math.round(deg * 100) / 100 };
        actions.transform(l, last, false);
      },
      () => actions.transform(l, last, true),
    );
  };

  const cropDrag = (e: React.PointerEvent, corner: string | undefined) => {
    if (!crop) return;
    const from = at(e);
    const start = crop;
    const clampBox = (r: Rect): Rect => {
      let { x, y, w, h } = r;
      w = Math.max(1, Math.min(W, w));
      h = Math.max(1, Math.min(H, h));
      x = Math.max(0, Math.min(W - w, x));
      y = Math.max(0, Math.min(H - h, y));
      return { x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    };
    const inBox =
      from[0] >= start.x &&
      from[0] <= start.x + start.w &&
      from[1] >= start.y &&
      from[1] <= start.y + start.h;
    follow(
      (ev) => {
        const p = at(ev);
        if (corner) {
          const ax = corner.includes("w") ? start.x + start.w : start.x;
          const ay = corner.includes("n") ? start.y + start.h : start.y;
          let w = Math.abs(p[0] - ax);
          let h = Math.abs(p[1] - ay);
          if (cropAspect) {
            if (w / h > cropAspect) h = w / cropAspect;
            else w = h * cropAspect;
          }
          onCrop(
            clampBox({
              x: corner.includes("w") ? ax - w : ax,
              y: corner.includes("n") ? ay - h : ay,
              w,
              h,
            }),
          );
        } else if (inBox) {
          onCrop(clampBox({ ...start, x: start.x + p[0] - from[0], y: start.y + p[1] - from[1] }));
        } else {
          const w = Math.abs(p[0] - from[0]);
          let h = Math.abs(p[1] - from[1]);
          if (w < 2 || h < 2) return;
          if (cropAspect) h = w / cropAspect;
          onCrop(clampBox({ x: Math.min(from[0], p[0]), y: Math.min(from[1], p[1]), w, h }));
        }
      },
      () => {},
    );
  };

  const down = (e: React.PointerEvent) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const p = at(e);
    const handle = (e.target as Element).closest("[data-handle]")?.getAttribute("data-handle");
    if (tool === "move") {
      if (!editable || !active || active.locked) {
        actions.pickLayer(p[0], p[1]);
        return;
      }
      if (handle === "turn") turnLayer(e, active);
      else if (handle) scaleLayer(active, handle);
      else if (active.source.kind !== "adjust" && inside(corners(active), p)) moveLayer(e, active);
      else actions.pickLayer(p[0], p[1]);
      return;
    }
    if (tool === "crop") {
      cropDrag(e, handle ?? undefined);
      return;
    }
    if (tool === "text" || tool === "shape") {
      if (!editable) return;
      const line = tool === "shape" && (settings.shape === "line" || settings.shape === "arrow");
      const show = (q: Pt) =>
        setDrag(
          line ? { kind: "line", from: p, to: q } : { kind: "shape", tool: "box", from: p, to: q },
        );
      show(p);
      const fix = (ev: PointerEvent): Pt => {
        let q = at(ev);
        if (ev.shiftKey && line) {
          const a =
            Math.round(Math.atan2(q[1] - p[1], q[0] - p[0]) / (Math.PI / 4)) * (Math.PI / 4);
          const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
          q = [p[0] + Math.cos(a) * d, p[1] + Math.sin(a) * d];
        } else if (ev.shiftKey) {
          const s = Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
          q = [p[0] + Math.sign(q[0] - p[0] || 1) * s, p[1] + Math.sign(q[1] - p[1] || 1) * s];
        }
        return q;
      };
      follow(
        (ev) => show(fix(ev)),
        (ev) => {
          setDrag(null);
          const q = fix(ev);
          const tiny = Math.hypot(q[0] - p[0], q[1] - p[1]) * zoom < 4;
          actions.place(tool, p, tiny ? p : q);
        },
      );
      return;
    }
    if (tool === "box" || tool === "ellipse") {
      const mode = modeOf(e, settings.mode);
      setDrag({ kind: "shape", tool, from: p, to: p });
      follow(
        (ev) => {
          let q = at(ev);
          if (ev.shiftKey && !e.shiftKey) {
            const s = Math.max(Math.abs(q[0] - p[0]), Math.abs(q[1] - p[1]));
            q = [p[0] + Math.sign(q[0] - p[0]) * s, p[1] + Math.sign(q[1] - p[1]) * s];
          }
          setDrag({ kind: "shape", tool, from: p, to: q });
        },
        (ev) => {
          setDrag(null);
          const q = at(ev);
          const r = {
            x: Math.min(p[0], q[0]),
            y: Math.min(p[1], q[1]),
            w: Math.abs(q[0] - p[0]),
            h: Math.abs(q[1] - p[1]),
          };
          if (r.w * zoom < 2 || r.h * zoom < 2) {
            if (mode === "replace") actions.select({ op: "none" });
            return;
          }
          actions.select({
            op: "shape",
            shape: { kind: tool === "box" ? "rect" : "ellipse", ...r },
            mode,
            feather: settings.feather,
          });
        },
      );
      return;
    }
    if (tool === "lasso") {
      const mode = modeOf(e, settings.mode);
      const points: Pt[] = [p];
      setDrag({ kind: "lasso", points });
      follow(
        (ev) => {
          points.push(at(ev));
          setDrag({ kind: "lasso", points: [...points] });
        },
        () => {
          setDrag(null);
          if (points.length < 3) {
            if (mode === "replace") actions.select({ op: "none" });
            return;
          }
          actions.select({
            op: "shape",
            shape: { kind: "path", points },
            mode,
            feather: settings.feather,
          });
        },
      );
      return;
    }
    if (tool === "polygon") {
      const first = poly[0];
      if (first && poly.length > 2 && Math.hypot(first[0] - p[0], first[1] - p[1]) * zoom < 8) {
        actions.select({
          op: "shape",
          shape: { kind: "path", points: poly },
          mode: modeOf(e, settings.mode),
          feather: settings.feather,
        });
        setPoly([]);
      } else setPoly([...poly, p]);
      return;
    }
    if (tool === "wand") {
      actions.select({
        op: "wand",
        x: p[0],
        y: p[1],
        tolerance: settings.tolerance,
        contiguous: settings.contiguous,
        mode: modeOf(e, settings.mode),
      });
      return;
    }
    if (
      tool === "fill" ||
      tool === "pick" ||
      ((tool === "clone" || tool === "brush") && e.altKey)
    ) {
      actions.click(p[0], p[1], e.altKey);
      return;
    }
    if (tool === "gradient") {
      setDrag({ kind: "line", from: p, to: p });
      follow(
        (ev) => setDrag({ kind: "line", from: p, to: at(ev) }),
        (ev) => {
          setDrag(null);
          const q = at(ev);
          if (Math.hypot(q[0] - p[0], q[1] - p[1]) * zoom > 3) actions.gradient(p, q);
        },
      );
      return;
    }
    if (PAINT_TOOLS.includes(tool)) {
      if (!actions.strokeStart(pt(e))) return;
      follow(
        (ev) => {
          const list = ev.getCoalescedEvents?.() ?? [];
          actions.strokeMove((list.length ? list : [ev]).map(pt));
          setHover(at(ev));
        },
        (ev) => actions.strokeEnd([pt(ev)]),
      );
    }
  };

  // Painting hides the pointer only over the picture, where the brush ring stands in for it;
  // outside, where nothing can be drawn, the normal pointer shows.
  const painting = PAINT_TOOLS.includes(tool);
  const cursor = tool === "move" || painting ? "cursor-default" : "cursor-crosshair";
  const px = 1 / zoom;
  const showHandles =
    tool === "move" && active && editable && !active.locked && active.source.kind !== "adjust";
  const cs = active ? corners(active) : [];
  const topMid: Pt | null = cs.length
    ? [((cs[0] as Pt)[0] + (cs[1] as Pt)[0]) / 2, ((cs[0] as Pt)[1] + (cs[1] as Pt)[1]) / 2]
    : null;
  const up = active ? rot([0, -1], active.transform.rotate) : ([0, -1] as Pt);
  const turnAt: Pt | null = topMid
    ? [topMid[0] + up[0] * 24 * px, topMid[1] + up[1] * 24 * px]
    : null;

  return (
    <CanvasViewport
      label="Picture"
      fitKey={fitKey}
      unit={1}
      cursor={cursor}
      info={info}
      overlay={overlay}
      palette={palette}
    >
      {(view) => {
        return (
          <div
            ref={(el) => {
              box.current = el;
              onBox?.(el);
            }}
            className={cn(
              "relative shadow-raised",
              !doc.background && "checker",
              painting && "cursor-none",
            )}
            style={{ width: W, height: H }}
            onPointerDown={down}
            onPointerMove={(e) => setHover(at(e))}
            onPointerLeave={() => setHover(null)}
          >
            <ScaleSync engine={engine} z={view.z} onZoom={setZoom} />
            {under}
            <div
              ref={host}
              className="absolute inset-0"
              style={{
                imageRendering: view.z * (window.devicePixelRatio || 1) >= 2 ? "pixelated" : "auto",
              }}
            />
            {over}
            {before ? (
              <img
                src={before}
                alt="Before"
                draggable={false}
                className="absolute inset-0 size-full"
              />
            ) : null}
            {selection ? (
              <canvas
                ref={ants}
                className="pointer-events-none absolute inset-0 size-full mix-blend-difference"
                style={{ imageRendering: "pixelated" }}
              />
            ) : null}
            <svg
              aria-hidden
              className="pointer-events-none absolute inset-0 overflow-visible"
              width={W}
              height={H}
              viewBox={`0 0 ${W} ${H}`}
            >
              {active && tool === "move" && cs.length ? (
                <polygon
                  points={cs.map((c) => c.join(",")).join(" ")}
                  className="fill-none stroke-accent"
                  strokeWidth={1.5 * px}
                />
              ) : null}
              {showHandles && turnAt && topMid ? (
                <>
                  <line
                    x1={topMid[0]}
                    y1={topMid[1]}
                    x2={turnAt[0]}
                    y2={turnAt[1]}
                    className="stroke-accent"
                    strokeWidth={px}
                  />
                  <circle
                    data-handle="turn"
                    cx={turnAt[0]}
                    cy={turnAt[1]}
                    r={5 * px}
                    className="pointer-events-auto cursor-grab fill-surface stroke-accent"
                    strokeWidth={1.5 * px}
                  />
                  {HANDLES.map((h) => {
                    const [hx, hy] = h.at(cs);
                    return (
                      <rect
                        key={h.id}
                        data-handle={h.id}
                        x={hx - (HANDLE * px) / 2}
                        y={hy - (HANDLE * px) / 2}
                        width={HANDLE * px}
                        height={HANDLE * px}
                        rx={2 * px}
                        className="pointer-events-auto cursor-pointer fill-surface stroke-accent"
                        strokeWidth={1.5 * px}
                      />
                    );
                  })}
                </>
              ) : null}
              {guides.x.map((x) => (
                <line
                  key={`gx${x}`}
                  x1={x}
                  y1={-H}
                  x2={x}
                  y2={2 * H}
                  className="stroke-iris"
                  strokeWidth={px}
                />
              ))}
              {guides.y.map((y) => (
                <line
                  key={`gy${y}`}
                  x1={-W}
                  y1={y}
                  x2={2 * W}
                  y2={y}
                  className="stroke-iris"
                  strokeWidth={px}
                />
              ))}
              {drag?.kind === "shape" ? (
                drag.tool === "box" ? (
                  <rect
                    x={Math.min(drag.from[0], drag.to[0])}
                    y={Math.min(drag.from[1], drag.to[1])}
                    width={Math.abs(drag.to[0] - drag.from[0])}
                    height={Math.abs(drag.to[1] - drag.from[1])}
                    className="fill-accent/10 stroke-accent"
                    strokeWidth={px}
                    strokeDasharray={`${4 * px} ${3 * px}`}
                  />
                ) : (
                  <ellipse
                    cx={(drag.from[0] + drag.to[0]) / 2}
                    cy={(drag.from[1] + drag.to[1]) / 2}
                    rx={Math.abs(drag.to[0] - drag.from[0]) / 2}
                    ry={Math.abs(drag.to[1] - drag.from[1]) / 2}
                    className="fill-accent/10 stroke-accent"
                    strokeWidth={px}
                    strokeDasharray={`${4 * px} ${3 * px}`}
                  />
                )
              ) : null}
              {drag?.kind === "lasso" || poly.length ? (
                <polyline
                  points={(drag?.kind === "lasso"
                    ? drag.points
                    : [...poly, ...(hover ? [hover] : [])]
                  )
                    .map((q) => q.join(","))
                    .join(" ")}
                  className="fill-accent/10 stroke-accent"
                  strokeWidth={px}
                  strokeDasharray={`${4 * px} ${3 * px}`}
                />
              ) : null}
              {drag?.kind === "line" ? (
                <line
                  x1={drag.from[0]}
                  y1={drag.from[1]}
                  x2={drag.to[0]}
                  y2={drag.to[1]}
                  className="stroke-accent"
                  strokeWidth={1.5 * px}
                />
              ) : null}
              {tool === "crop" && crop ? <CropBox crop={crop} W={W} H={H} px={px} /> : null}
              {cloneFrom && tool === "clone" ? (
                <g className="stroke-accent" strokeWidth={1.5 * px}>
                  <line
                    x1={cloneFrom[0] - 8 * px}
                    y1={cloneFrom[1]}
                    x2={cloneFrom[0] + 8 * px}
                    y2={cloneFrom[1]}
                  />
                  <line
                    x1={cloneFrom[0]}
                    y1={cloneFrom[1] - 8 * px}
                    x2={cloneFrom[0]}
                    y2={cloneFrom[1] + 8 * px}
                  />
                </g>
              ) : null}
              {hover && PAINT_TOOLS.includes(tool) ? (
                <>
                  <circle
                    cx={hover[0]}
                    cy={hover[1]}
                    r={settings.brush.size / 2}
                    className="fill-none stroke-white"
                    strokeWidth={1.5 * px}
                  />
                  <circle
                    cx={hover[0]}
                    cy={hover[1]}
                    r={settings.brush.size / 2 + px}
                    className="fill-none stroke-black/60"
                    strokeWidth={px}
                  />
                </>
              ) : null}
            </svg>
            {marks?.(px)}
          </div>
        );
      }}
    </CanvasViewport>
  );
}

/** The crop: dimmed outside, thirds inside, corners to drag. */
function CropBox({ crop: c, W, H, px }: { crop: Rect; W: number; H: number; px: number }) {
  const handles: [string, number, number][] = [
    ["nw", c.x, c.y],
    ["ne", c.x + c.w, c.y],
    ["se", c.x + c.w, c.y + c.h],
    ["sw", c.x, c.y + c.h],
  ];
  return (
    <g>
      <path
        d={`M0 0H${W}V${H}H0Z M${c.x} ${c.y}V${c.y + c.h}H${c.x + c.w}V${c.y}Z`}
        fillRule="evenodd"
        className="fill-bg/60"
      />
      <rect
        x={c.x}
        y={c.y}
        width={c.w}
        height={c.h}
        className="fill-none stroke-accent"
        strokeWidth={1.5 * px}
      />
      {[1, 2].map((i) => (
        <g key={i} className="stroke-white/30" strokeWidth={px}>
          <line x1={c.x + (c.w * i) / 3} y1={c.y} x2={c.x + (c.w * i) / 3} y2={c.y + c.h} />
          <line x1={c.x} y1={c.y + (c.h * i) / 3} x2={c.x + c.w} y2={c.y + (c.h * i) / 3} />
        </g>
      ))}
      {handles.map(([id, x, y]) => (
        <rect
          key={id}
          data-handle={id}
          x={x - (HANDLE * px) / 2}
          y={y - (HANDLE * px) / 2}
          width={HANDLE * px}
          height={HANDLE * px}
          rx={2 * px}
          className="pointer-events-auto cursor-pointer fill-surface stroke-accent"
          strokeWidth={1.5 * px}
        />
      ))}
      <text
        x={c.x + 6 * px}
        y={c.y + 16 * px}
        className="fill-fg font-mono"
        style={{ fontSize: 11 * px }}
      >
        {Math.round(c.w)} × {Math.round(c.h)}
      </text>
    </g>
  );
}
