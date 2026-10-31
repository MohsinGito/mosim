import type { Bone } from '../../../engine/core/Bone';
import type { Skeleton } from '../../../engine/core/Skeleton';
import type { View2D } from './camera';
import { tip } from './verts';

export const SEL = '#ffc93c';
const BONE_FILL = '#c9d1e033';

function boneColor(b: Bone) {
  const c = b.data.color;
  // Unset or the default grey (0x989898) shows as the editor's neutral.
  if (c.a === 0 || (Math.abs(c.r - 0.6) < 0.02 && Math.abs(c.g - 0.6) < 0.02 && Math.abs(c.b - 0.6) < 0.02)) return '#c9d1e0';
  return `rgb(${(c.r * 255) | 0},${(c.g * 255) | 0},${(c.b * 255) | 0})`;
}

export function drawBones(ctx: CanvasRenderingContext2D, v: View2D, sk: Skeleton, selected: Bone | null, names: boolean) {
  for (const b of sk.bones) if (b.active && b !== selected) drawBone(ctx, v, b, false);
  if (selected?.active) drawBone(ctx, v, selected, true);
  if (!names) return;
  ctx.font = '10px Inter, system-ui, sans-serif';
  ctx.textBaseline = 'bottom';
  for (const b of sk.bones) {
    if (!b.active) continue;
    const [x, y] = v.toScreen(b.appliedPose.worldX, b.appliedPose.worldY);
    ctx.fillStyle = '#000a';
    ctx.fillText(b.data.name, x + 5, y - 3);
    ctx.fillStyle = b === selected ? SEL : '#e6eaf2';
    ctx.fillText(b.data.name, x + 4, y - 4);
  }
}

function drawBone(ctx: CanvasRenderingContext2D, v: View2D, b: Bone, sel: boolean) {
  const w = b.appliedPose;
  const [x, y] = v.toScreen(w.worldX, w.worldY);
  const [twx, twy] = tip(b);
  const [tx, ty] = v.toScreen(twx, twy);
  const color = sel ? SEL : boneColor(b);
  const len = Math.hypot(tx - x, ty - y);
  ctx.lineWidth = sel ? 1.6 : 1;
  ctx.strokeStyle = color;
  if (len < 6) {
    ctx.beginPath(); ctx.arc(x, y, 5, 0, Math.PI * 2); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(x - 8, y); ctx.lineTo(x + 8, y); ctx.moveTo(x, y - 8); ctx.lineTo(x, y + 8); ctx.stroke();
    return;
  }
  const ux = (tx - x) / len, uy = (ty - y) / len;
  const wdt = Math.min(Math.max(len * 0.09, 2.5), 7);
  const mx = x + ux * Math.min(len * 0.2, 14), my = y + uy * Math.min(len * 0.2, 14);
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(mx - uy * wdt, my + ux * wdt);
  ctx.lineTo(tx, ty);
  ctx.lineTo(mx + uy * wdt, my - ux * wdt);
  ctx.closePath();
  ctx.fillStyle = sel ? '#ffc93c55' : BONE_FILL;
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.arc(x, y, sel ? 3.5 : 2.5, 0, Math.PI * 2); ctx.fill();
}
