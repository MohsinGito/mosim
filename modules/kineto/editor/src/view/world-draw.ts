import type { View2D } from './camera';

/** Simple overlay drawing in world units (y up), for examples: ground lines, crosshairs, labels, effects. */
export class WorldDraw {
  constructor(private readonly ctx: CanvasRenderingContext2D, private readonly view: View2D) {}

  line(x0: number, y0: number, x1: number, y1: number, color = '#ffffff88', width = 1.5) {
    const [a, b] = this.view.toScreen(x0, y0), [c, d] = this.view.toScreen(x1, y1);
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = width;
    this.ctx.lineCap = 'round';
    this.ctx.beginPath(); this.ctx.moveTo(a, b); this.ctx.lineTo(c, d); this.ctx.stroke();
  }

  /** Polyline through x,y pairs. */
  path(pts: ArrayLike<number>, color = '#ffffff88', width = 1.5, fill?: string) {
    const ctx = this.ctx;
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 2) {
      const [x, y] = this.view.toScreen(pts[i], pts[i + 1]);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.stroke();
  }

  /** Filled polygon through x,y pairs, no outline. */
  fill(pts: ArrayLike<number>, color: string, additive = false) {
    const ctx = this.ctx;
    ctx.save();
    if (additive) ctx.globalCompositeOperation = 'lighter';
    ctx.beginPath();
    for (let i = 0; i < pts.length; i += 2) {
      const [x, y] = this.view.toScreen(pts[i], pts[i + 1]);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    }
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  /** Circle with a radius in screen pixels. */
  circle(x: number, y: number, rPx: number, color = '#ffffff', fill?: string) {
    const [sx, sy] = this.view.toScreen(x, y);
    this.ctx.beginPath(); this.ctx.arc(sx, sy, rPx, 0, Math.PI * 2);
    if (fill) { this.ctx.fillStyle = fill; this.ctx.fill(); }
    this.ctx.strokeStyle = color;
    this.ctx.lineWidth = 1.5;
    this.ctx.stroke();
  }

  crosshair(x: number, y: number, color = '#ff5d5d') {
    const [sx, sy] = this.view.toScreen(x, y), ctx = this.ctx;
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(sx, sy, 10, 0, Math.PI * 2);
    ctx.moveTo(sx - 16, sy); ctx.lineTo(sx - 4, sy); ctx.moveTo(sx + 4, sy); ctx.lineTo(sx + 16, sy);
    ctx.moveTo(sx, sy - 16); ctx.lineTo(sx, sy - 4); ctx.moveTo(sx, sy + 4); ctx.lineTo(sx, sy + 16);
    ctx.stroke();
  }

  text(x: number, y: number, s: string, color = '#e6eaf2') {
    const [sx, sy] = this.view.toScreen(x, y);
    this.ctx.font = '11px Inter, system-ui, sans-serif';
    this.ctx.fillStyle = color;
    this.ctx.fillText(s, sx, sy);
  }

  /** Soft additive glow: radius in world units, `rgb` like '255,170,60'. */
  glow(x: number, y: number, r: number, rgb: string, alpha: number) {
    const [sx, sy] = this.view.toScreen(x, y), rs = Math.max(0.5, r * this.view.zoom), ctx = this.ctx;
    const g = ctx.createRadialGradient(sx, sy, 0, sx, sy, rs);
    g.addColorStop(0, `rgba(${rgb},${alpha})`);
    g.addColorStop(1, `rgba(${rgb},0)`);
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    ctx.fillStyle = g;
    ctx.fillRect(sx - rs, sy - rs, rs * 2, rs * 2);
    ctx.restore();
  }

  /**
   * Image with its `pivot` (image px from top-left) on a world point. `scale` in world units per image px,
   * `rotation` in degrees counter-clockwise.
   */
  image(img: CanvasImageSource, x: number, y: number, pivot: [number, number], scale: number, rotation: number,
    alpha = 1, additive = false) {
    const [sx, sy] = this.view.toScreen(x, y), ctx = this.ctx;
    ctx.save();
    if (additive) ctx.globalCompositeOperation = 'lighter';
    ctx.globalAlpha = alpha;
    ctx.translate(sx, sy);
    ctx.rotate((-rotation * Math.PI) / 180);
    ctx.scale(scale * this.view.zoom, scale * this.view.zoom);
    ctx.drawImage(img, -pivot[0], -pivot[1]);
    ctx.restore();
  }
}
