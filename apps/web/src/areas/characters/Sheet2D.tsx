import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { type Clip, frameAt } from "./model";

/**
 * Plays a 2D clip from a sprite sheet on a canvas. The parent owns the time (`t`, seconds) so
 * it can scrub; while `playing`, `onTick(dt)` advances it every frame.
 */
export function Sheet2D({
  src,
  frame,
  clip,
  fps,
  t,
  playing,
  onTick,
  flip = false,
  onion = false,
  background,
  className,
}: {
  src: string;
  frame: { w: number; h: number };
  clip: Clip | undefined;
  fps: number;
  t: number;
  playing: boolean;
  onTick?: (dt: number) => void;
  flip?: boolean;
  onion?: boolean;
  background?: string;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [failed, setFailed] = useState(false);
  const tick = useRef(onTick);
  tick.current = onTick;

  useEffect(() => {
    setFailed(false);
    const i = new Image();
    i.onload = () => setImg(i);
    i.onerror = () => setFailed(true);
    i.src = src;
  }, [src]);

  useEffect(() => {
    if (!playing) return;
    let raf = 0;
    let last = performance.now();
    const loop = (now: number) => {
      tick.current?.(Math.min(0.1, (now - last) / 1000));
      last = now;
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [playing]);

  useEffect(() => {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx || !img || !clip) return;
    const cols = Math.max(1, Math.floor(img.width / frame.w));
    const draw = (index: number, alpha: number) => {
      const sx = (index % cols) * frame.w;
      const sy = Math.floor(index / cols) * frame.h;
      ctx.globalAlpha = alpha;
      ctx.drawImage(img, sx, sy, frame.w, frame.h, 0, 0, frame.w, frame.h);
    };
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    if (background) {
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, c.width, c.height);
    }
    ctx.imageSmoothingEnabled = false;
    if (flip) ctx.setTransform(-1, 0, 0, 1, frame.w, 0);
    const current = frameAt(clip, fps, t);
    if (onion) {
      const [a, b] = clip.frames ?? [current, current];
      const prev = current - 1 < a ? b : current - 1;
      const next = current + 1 > b ? a : current + 1;
      if (prev !== current) draw(prev, 0.25);
      if (next !== current) draw(next, 0.15);
    }
    draw(current, 1);
    ctx.globalAlpha = 1;
  }, [img, clip, fps, t, flip, onion, background, frame.w, frame.h]);

  if (failed) {
    return (
      <div className={cn("grid place-items-center text-center text-xs text-bad", className)}>
        Can't load the sheet
      </div>
    );
  }
  return (
    <canvas
      ref={canvas}
      width={frame.w}
      height={frame.h}
      className={cn("[image-rendering:pixelated]", className)}
      style={{ aspectRatio: `${frame.w} / ${frame.h}` }}
    />
  );
}
