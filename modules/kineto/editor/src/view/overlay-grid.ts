import type { View2D } from './camera';

const MIN_CELL_PX = 48;

function niceStep(units: number) {
  const p = Math.pow(10, Math.floor(Math.log10(units)));
  const m = units / p;
  return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
}

/** World grid with a brighter ground line (y = 0) and origin axis. */
export function drawGrid(ctx: CanvasRenderingContext2D, v: View2D) {
  const step = niceStep(MIN_CELL_PX / v.zoom);
  const [x0, y1] = v.toWorld(0, 0), [x1, y0] = v.toWorld(v.width, v.height);
  if (![step, x0, x1, y0, y1].every(Number.isFinite)) return;
  ctx.lineWidth = 1;
  ctx.strokeStyle = '#ffffff0d';
  ctx.beginPath();
  for (let x = Math.ceil(x0 / step) * step; x <= x1; x += step) {
    const sx = Math.round(v.toScreen(x, 0)[0]) + 0.5;
    ctx.moveTo(sx, 0); ctx.lineTo(sx, v.height);
  }
  for (let y = Math.ceil(y0 / step) * step; y <= y1; y += step) {
    const sy = Math.round(v.toScreen(0, y)[1]) + 0.5;
    ctx.moveTo(0, sy); ctx.lineTo(v.width, sy);
  }
  ctx.stroke();
  const [ox, oy] = v.toScreen(0, 0);
  ctx.strokeStyle = '#ffffff2e';
  ctx.beginPath(); ctx.moveTo(0, Math.round(oy) + 0.5); ctx.lineTo(v.width, Math.round(oy) + 0.5); ctx.stroke();
  ctx.strokeStyle = '#ffffff17';
  ctx.beginPath(); ctx.moveTo(Math.round(ox) + 0.5, 0); ctx.lineTo(Math.round(ox) + 0.5, v.height); ctx.stroke();
}

/** Path of a bone tip over the animation; one dot per frame shows spacing. */
export function drawTrail(ctx: CanvasRenderingContext2D, v: View2D, pts: Float32Array, current: number) {
  if (pts.length < 4) return;
  ctx.strokeStyle = '#57d38caa';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < pts.length; i += 2) {
    const [x, y] = v.toScreen(pts[i], pts[i + 1]);
    if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
  }
  ctx.stroke();
  ctx.lineWidth = 1;
  for (let i = 0; i < pts.length; i += 2) {
    const [x, y] = v.toScreen(pts[i], pts[i + 1]);
    const cur = i / 2 === current;
    ctx.fillStyle = cur ? '#ffc93c' : '#57d38c';
    ctx.beginPath(); ctx.arc(x, y, cur ? 4 : 2, 0, Math.PI * 2); ctx.fill();
  }
}
