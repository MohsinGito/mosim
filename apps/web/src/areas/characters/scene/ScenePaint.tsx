import { type MutableRefObject, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { rpc } from "@/data/core";
import { blobBase64 } from "@/lib/image";
import { cn } from "@/lib/utils";
import { toPicture, trimShift } from "./paint";
import { alphaBounds, type ScenePiece } from "./scene";

type Pt = [number, number];
type Rect = { x: number; y: number; w: number; h: number };

/** The tools that change a piece's picture, right on the Scene canvas. */
export type PaintTool = "cut" | "crop" | "draw" | "erase" | "restore";
/** The tools that paint with a round tip. */
export type BrushTool = Extract<PaintTool, "draw" | "erase" | "restore">;
export const isBrush = (t: PaintTool | null): t is BrushTool =>
  t === "draw" || t === "erase" || t === "restore";
/** The biggest brush, in canvas pixels. */
export const MAX_BRUSH = 1000;

/** A brush's settings (each brush tool keeps its own). */
export interface BrushSettings {
  /** Canvas pixels across. */
  size: number;
  /** 0–100: how sharp its edge is. */
  hardness: number;
  /** 0–100: how strongly a stroke shows. */
  opacity: number;
}

/** What the Scene asks of the open picture. */
export interface PaintControl {
  /**
   * Keeps the changes (a pending crop first) and saves the piece's next picture; false when it
   * couldn't (nothing would be left, or the save failed).
   */
  done: () => Promise<boolean>;
  undo: () => void;
  redo: () => void;
}

/** How many steps Undo can take back while a picture is open. */
const STEPS = 30;

/** A round brush tip, `d` pixels across, solid out to `hardness` of its radius. */
function tip(d: number, hardness: number, color: string): HTMLCanvasElement {
  const c = document.createElement("canvas");
  const size = Math.max(1, Math.ceil(d));
  c.width = size;
  c.height = size;
  const g = c.getContext("2d");
  if (!g) return c;
  const r = size / 2;
  // The soft edge is shaped in white first, then filled with the colour: fading straight to
  // "transparent" (clear black) would blend the edge through black and darken the paint.
  const grad = g.createRadialGradient(r, r, 0, r, r, r);
  const solid = Math.min(0.99, hardness / 100);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(solid, "rgba(255,255,255,1)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  g.globalCompositeOperation = "source-in";
  g.fillStyle = color;
  g.fillRect(0, 0, size, size);
  return c;
}

/**
 * A piece's picture opened for editing in place: drawn over the piece where it sits on the Scene
 * canvas, with the rest of the character around it. The brush and eraser paint on it, the
 * restore brush paints back the picture as it was opened (and the Reference under it), the cut
 * keeps what a drawn loop holds, and the crop keeps what its box holds (drag its edges, corners
 * or middle). Done trims it to what's drawn, saves it as the piece's next picture and moves the
 * piece so nothing shifts.
 */
export function ScenePaint({
  project,
  character,
  piece,
  natural,
  src,
  reference,
  canvasSize,
  tool,
  brush,
  color,
  zoom,
  world,
  control,
  onHistory,
  onSaved,
}: {
  project: string;
  character: string;
  piece: ScenePiece & { image: string; x: number; y: number };
  natural: Pt;
  /** The piece's picture URL. */
  src: string;
  /** The Reference's URL: it spans the canvas, `canvasSize` pixels. */
  reference: string;
  canvasSize: Pt;
  tool: PaintTool;
  /** The settings of the brush tool in use. */
  brush: BrushSettings;
  color: string;
  zoom: number;
  /** Screen → canvas pixels. */
  world: (e: { clientX: number; clientY: number }) => Pt;
  control: MutableRefObject<PaintControl | null>;
  /** How many steps can be taken back and redone. */
  onHistory: (undo: number, redo: number) => void;
  /** Saved: the piece's new picture (character-relative) and how far it moves. */
  onSaved: (image: string, shift: Pt) => void;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  /** What the restore brush paints: the Reference under the piece, the picture as opened over it. */
  const source = useRef<HTMLCanvasElement | null>(null);
  const past = useRef<ImageData[]>([]);
  const future = useRef<ImageData[]>([]);
  const busy = useRef(false);
  const [ready, setReady] = useState(false);
  /** The loop being drawn (cut), in picture pixels. */
  const [loop, setLoop] = useState<Pt[] | null>(null);
  /** Where the pointer is over the canvas (canvas pixels), for the brush's circle. */
  const [hover, setHover] = useState<Pt | null>(null);
  /** The crop box, in picture pixels (the whole picture until moved). */
  const whole: Rect = { x: 0, y: 0, w: natural[0], h: natural[1] };
  const [crop, setCrop] = useState<Rect>(whole);
  const cropRef = useRef(crop);
  cropRef.current = crop;

  // The picture, drawn into the canvas once (cross-origin, so it can be saved).
  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once per picture
  useEffect(() => {
    let gone = false;
    const load = (url: string) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.src = url;
      return img.decode().then(() => img);
    };
    const under = load(reference).catch(() => null);
    load(src)
      .then(async (img) => {
        const c = ref.current;
        const ctx = c?.getContext("2d");
        if (gone || !c || !ctx) return;
        ctx.clearRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        past.current = [];
        future.current = [];
        told();
        setReady(true);
        const back = await under;
        if (gone) return;
        source.current = restoreSource(img, back);
      })
      .catch(() => {
        if (!gone) toast.error("This picture can't be opened for editing.");
      });
    return () => {
      gone = true;
    };
  }, [src]);

  /** The Reference drawn into the picture's pixels (the piece's place undone), the picture over it. */
  const restoreSource = (img: HTMLImageElement, back: HTMLImageElement | null) => {
    const out = document.createElement("canvas");
    out.width = natural[0];
    out.height = natural[1];
    const g = out.getContext("2d");
    if (!g) return out;
    if (back) {
      const s = piece.scale ?? 1;
      g.save();
      g.translate(natural[0] / 2, natural[1] / 2);
      g.scale(1 / s, 1 / s);
      if (piece.flip) g.scale(-1, 1);
      g.rotate((-(piece.rotate ?? 0) * Math.PI) / 180);
      g.translate(-piece.x, -piece.y);
      g.drawImage(back, 0, 0, canvasSize[0], canvasSize[1]);
      g.restore();
    }
    g.drawImage(img, 0, 0, natural[0], natural[1]);
    return out;
  };

  // A new crop starts from the whole picture; leaving the crop for another tool applies it.
  const lastTool = useRef(tool);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the tool changes
  useEffect(() => {
    if (lastTool.current === "crop" && tool !== "crop" && cropMoved()) {
      const r = cropRef.current;
      keepInside((g) => g.rect(r.x, r.y, r.w, r.h));
    }
    lastTool.current = tool;
    if (tool === "crop") setCrop({ x: 0, y: 0, w: natural[0], h: natural[1] });
  }, [tool]);

  const ctx = () => ref.current?.getContext("2d", { willReadFrequently: true }) ?? null;
  const told = () => onHistory(past.current.length, future.current.length);
  const snapshot = () => {
    const c = ref.current;
    const g = ctx();
    return c && g ? g.getImageData(0, 0, c.width, c.height) : null;
  };

  const remember = () => {
    const now = snapshot();
    if (!now) return;
    past.current.push(now);
    if (past.current.length > STEPS) past.current.shift();
    future.current = [];
    told();
  };

  const undo = () => {
    const last = past.current.pop();
    const now = snapshot();
    if (!last || !now) return;
    future.current.push(now);
    ctx()?.putImageData(last, 0, 0);
    told();
  };

  const redo = () => {
    const next = future.current.pop();
    const now = snapshot();
    if (!next || !now) return;
    past.current.push(now);
    ctx()?.putImageData(next, 0, 0);
    told();
  };

  /** Keeps only what the path holds. */
  const keepInside = (path: (g: CanvasRenderingContext2D) => void) => {
    const g = ctx();
    if (!g) return;
    remember();
    g.save();
    g.globalCompositeOperation = "destination-in";
    g.beginPath();
    path(g);
    g.fill();
    g.restore();
  };

  const at = (e: { clientX: number; clientY: number }): Pt => {
    const [x, y] = world(e);
    return toPicture(piece, natural, x, y);
  };

  const drag = (move: (p: Pt) => void, end: () => void) => {
    const m = (ev: PointerEvent) => move(at(ev));
    const up = () => {
      window.removeEventListener("pointermove", m);
      window.removeEventListener("pointerup", up);
      end();
    };
    window.addEventListener("pointermove", m);
    window.addEventListener("pointerup", up);
  };

  /**
   * A brush stroke: dabs onto its own layer, laid over the picture at its opacity. The eraser's
   * layer rubs out; the restore brush's layer is a mask over what it brings back.
   */
  const stroke = (start: Pt) => {
    const c = ref.current;
    const g = ctx();
    if (!c || !g) return;
    remember();
    const base = document.createElement("canvas");
    base.width = c.width;
    base.height = c.height;
    base.getContext("2d")?.drawImage(c, 0, 0);
    const layer = document.createElement("canvas");
    layer.width = c.width;
    layer.height = c.height;
    const lg = layer.getContext("2d");
    if (!lg) return;
    const d = Math.max(1, brush.size / (piece.scale ?? 1));
    const stamp = tip(d, brush.hardness, tool === "draw" ? color : "white");
    const from = tool === "restore" ? source.current : null;
    const mix = from ? document.createElement("canvas") : null;
    if (mix) {
      mix.width = c.width;
      mix.height = c.height;
    }
    const mg = mix?.getContext("2d");
    const gap = Math.max(0.5, d * 0.12);
    const dab = (p: Pt) => lg.drawImage(stamp, p[0] - d / 2, p[1] - d / 2, d, d);
    const show = () => {
      g.save();
      g.clearRect(0, 0, c.width, c.height);
      g.drawImage(base, 0, 0);
      g.globalAlpha = brush.opacity / 100;
      g.globalCompositeOperation = tool === "erase" ? "destination-out" : "source-over";
      if (from && mix && mg) {
        mg.globalCompositeOperation = "source-over";
        mg.clearRect(0, 0, c.width, c.height);
        mg.drawImage(layer, 0, 0);
        mg.globalCompositeOperation = "source-in";
        mg.drawImage(from, 0, 0);
        g.drawImage(mix, 0, 0);
      } else if (tool !== "restore") g.drawImage(layer, 0, 0);
      g.restore();
    };
    let frame = 0;
    const soon = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        show();
      });
    };
    dab(start);
    show();
    let last = start;
    let left = 0;
    drag(
      (p) => {
        const dist = Math.hypot(p[0] - last[0], p[1] - last[1]);
        let t = gap - left;
        while (t <= dist) {
          const k = t / dist;
          dab([last[0] + (p[0] - last[0]) * k, last[1] + (p[1] - last[1]) * k]);
          t += gap;
        }
        left = dist - (t - gap);
        last = p;
        soon();
      },
      () => {
        cancelAnimationFrame(frame);
        show();
      },
    );
  };

  const onDown = (e: React.PointerEvent) => {
    if (e.button !== 0 || !ready || busy.current) return;
    e.stopPropagation();
    e.preventDefault();
    const start = at(e);
    if (isBrush(tool)) stroke(start);
    else if (tool === "cut") {
      const pts: Pt[] = [start];
      setLoop([start]);
      drag(
        (p) => {
          const prev = pts[pts.length - 1] as Pt;
          if (Math.hypot(p[0] - prev[0], p[1] - prev[1]) < 2) return;
          pts.push(p);
          setLoop([...pts]);
        },
        () => {
          setLoop(null);
          if (pts.length < 3) return;
          keepInside((g) => {
            g.moveTo(pts[0]?.[0] ?? 0, pts[0]?.[1] ?? 0);
            for (const p of pts.slice(1)) g.lineTo(p[0], p[1]);
            g.closePath();
          });
        },
      );
    } else {
      // Crop: dragging outside the box draws a new one.
      drag(
        (p) => setCrop(boxOf(start, p)),
        () => {
          if (cropRef.current.w < 2 || cropRef.current.h < 2) setCrop(whole);
        },
      );
    }
  };

  const boxOf = (a: Pt, b: Pt): Rect => {
    const x0 = Math.max(0, Math.min(a[0], b[0]));
    const y0 = Math.max(0, Math.min(a[1], b[1]));
    const x1 = Math.min(natural[0], Math.max(a[0], b[0]));
    const y1 = Math.min(natural[1], Math.max(a[1], b[1]));
    return { x: x0, y: y0, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) };
  };

  /** Drags an edge, a corner (`dx`, `dy` say which: -1 left/top, 1 right/bottom) or the middle. */
  const onCropDown = (e: React.PointerEvent, dx: -1 | 0 | 1, dy: -1 | 0 | 1) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    const from = at(e);
    const r0 = cropRef.current;
    const min = 4;
    drag(
      (p) => {
        const mx = p[0] - from[0];
        const my = p[1] - from[1];
        if (dx === 0 && dy === 0) {
          const x = Math.max(0, Math.min(natural[0] - r0.w, r0.x + mx));
          const y = Math.max(0, Math.min(natural[1] - r0.h, r0.y + my));
          setCrop({ ...r0, x, y });
          return;
        }
        let { x, y, w, h } = r0;
        if (dx === -1) {
          const nx = Math.max(0, Math.min(r0.x + r0.w - min, r0.x + mx));
          w = r0.x + r0.w - nx;
          x = nx;
        } else if (dx === 1) w = Math.max(min, Math.min(natural[0] - r0.x, r0.w + mx));
        if (dy === -1) {
          const ny = Math.max(0, Math.min(r0.y + r0.h - min, r0.y + my));
          h = r0.y + r0.h - ny;
          y = ny;
        } else if (dy === 1) h = Math.max(min, Math.min(natural[1] - r0.y, r0.h + my));
        setCrop({ x, y, w, h });
      },
      () => {},
    );
  };

  const cropMoved = () => {
    const r = cropRef.current;
    return r.x > 0.5 || r.y > 0.5 || r.w < natural[0] - 0.5 || r.h < natural[1] - 0.5;
  };

  const done = async () => {
    const c = ref.current;
    const g = ctx();
    if (busy.current || !c || !g) return false;
    if (tool === "crop" && cropMoved()) {
      const r = cropRef.current;
      keepInside((x) => x.rect(r.x, r.y, r.w, r.h));
      setCrop(whole);
    }
    if (!past.current.length) return true;
    const box = alphaBounds(g.getImageData(0, 0, c.width, c.height));
    if (!box) {
      toast.error("Nothing would be left of this layer. Undo to bring it back.");
      return false;
    }
    busy.current = true;
    try {
      const out = document.createElement("canvas");
      out.width = box.w;
      out.height = box.h;
      out.getContext("2d")?.drawImage(c, box.x, box.y, box.w, box.h, 0, 0, box.w, box.h);
      const blob = await new Promise<Blob | null>((ok) => out.toBlob(ok, "image/png"));
      if (!blob) throw new Error("the picture couldn't be made");
      const rel = await rpc("anim.piece.image", {
        project,
        id: character,
        piece: piece.name,
        data: await blobBase64(blob),
      });
      onSaved(rel, trimShift(piece, natural, box));
      return true;
    } catch (e) {
      toast.error(`The layer wasn't saved: ${(e as Error).message}`);
      return false;
    } finally {
      busy.current = false;
    }
  };

  control.current = { done, undo, redo };
  useEffect(
    () => () => {
      control.current = null;
    },
    [control],
  );

  const s = piece.scale ?? 1;
  const box: React.CSSProperties = {
    left: piece.x - (natural[0] * s) / 2,
    top: piece.y - (natural[1] * s) / 2,
    width: natural[0] * s,
    height: natural[1] * s,
    transform: `rotate(${piece.rotate ?? 0}deg)${piece.flip ? " scaleX(-1)" : ""}`,
  };
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  const cropBox: React.CSSProperties = {
    left: pct(crop.x, natural[0]),
    top: pct(crop.y, natural[1]),
    width: pct(crop.w, natural[0]),
    height: pct(crop.h, natural[1]),
  };
  const inv = `scale(${1 / zoom})`;
  const handle = "absolute size-2.5 rounded-[2px] border border-accent bg-surface shadow-raised";
  const HANDLES: [-1 | 0 | 1, -1 | 0 | 1, string][] = [
    [-1, -1, "cursor-nwse-resize"],
    [0, -1, "cursor-ns-resize"],
    [1, -1, "cursor-nesw-resize"],
    [1, 0, "cursor-ew-resize"],
    [1, 1, "cursor-nwse-resize"],
    [0, 1, "cursor-ns-resize"],
    [-1, 1, "cursor-nesw-resize"],
    [-1, 0, "cursor-ew-resize"],
  ];

  const painting = isBrush(tool);

  return (
    <div
      data-paint
      className={cn(
        "absolute inset-0 z-10",
        tool === "crop" ? "cursor-default" : painting ? "cursor-none" : "cursor-crosshair",
      )}
      onPointerDown={onDown}
      onPointerMove={(e) => {
        if (painting) setHover(world(e));
      }}
      onPointerLeave={() => setHover(null)}
    >
      <canvas
        ref={ref}
        width={natural[0]}
        height={natural[1]}
        className={cn(
          "pointer-events-none absolute max-w-none",
          tool !== "crop" && "outline-1 outline-accent/50 outline-dashed",
        )}
        style={box}
      />
      {tool === "crop" ? (
        <div className="pointer-events-none absolute" style={box}>
          {/* What the crop drops, dimmed. */}
          <div className="absolute inset-0 overflow-hidden">
            <div className="absolute shadow-[0_0_0_100000px_var(--scrim)]" style={cropBox} />
          </div>
          <div
            className="pointer-events-auto absolute cursor-move outline-accent outline-solid"
            style={{ ...cropBox, outlineWidth: 1.5 / zoom }}
            onPointerDown={(e) => onCropDown(e, 0, 0)}
          >
            {/* Thirds, like a camera's grid. */}
            <div className="pointer-events-none absolute inset-0 grid grid-cols-3 grid-rows-3">
              {Array.from({ length: 9 }, (_, i) => (
                <span
                  // biome-ignore lint/suspicious/noArrayIndexKey: fixed grid cells
                  key={i}
                  className="border-surface/40 border-r border-b border-dashed"
                  style={{ borderWidth: `0 ${1 / zoom}px ${1 / zoom}px 0` }}
                />
              ))}
            </div>
            {HANDLES.map(([hx, hy, cur]) => (
              <span
                key={`${hx}${hy}`}
                onPointerDown={(e) => onCropDown(e, hx, hy)}
                className={cn(handle, cur)}
                style={{
                  left: `${(hx + 1) * 50}%`,
                  top: `${(hy + 1) * 50}%`,
                  transform: `${inv} translate(-50%, -50%)`,
                  transformOrigin: "0 0",
                }}
              />
            ))}
          </div>
        </div>
      ) : null}
      {painting && hover ? (
        // The brush: its size, and (dashed) where its soft edge starts.
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-full"
          style={{
            left: hover[0] - brush.size / 2,
            top: hover[1] - brush.size / 2,
            width: brush.size,
            height: brush.size,
            border: `${1 / zoom}px solid var(--fg)`,
            boxShadow: `0 0 0 ${1 / zoom}px var(--bg), inset 0 0 0 ${1 / zoom}px var(--bg)`,
          }}
        >
          {brush.hardness < 100 ? (
            <span
              className="absolute top-1/2 left-1/2 rounded-full border-fg/70 border-dashed"
              style={{
                width: `${Math.max(brush.hardness, 2)}%`,
                height: `${Math.max(brush.hardness, 2)}%`,
                borderWidth: 1 / zoom,
                transform: "translate(-50%, -50%)",
              }}
            />
          ) : null}
          <span
            className="absolute top-1/2 left-1/2 rounded-full bg-fg"
            style={{
              width: 2 / zoom,
              height: 2 / zoom,
              transform: "translate(-50%, -50%)",
            }}
          />
        </div>
      ) : null}
      {loop?.length ? (
        <svg
          aria-hidden
          viewBox={`0 0 ${natural[0]} ${natural[1]}`}
          className="pointer-events-none absolute overflow-visible text-accent"
          style={box}
        >
          <polyline
            points={loop.map((p) => p.join(",")).join(" ")}
            fill="currentColor"
            fillOpacity={0.12}
            stroke="currentColor"
            strokeWidth={1.5}
            strokeDasharray="4 3"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
      ) : null}
    </div>
  );
}
