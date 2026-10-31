import sharp from 'sharp';
import { outline } from './contour';
import type { RGBA } from './image';
import type { Overlap } from './joints';

const COLORS = ['#ff4d4d', '#4dd2ff', '#ffd24d', '#7dff4d', '#ff4dd2', '#4d7dff', '#ff9a4d', '#4dffb8', '#b84dff', '#d2ff4d'];

/** Assembled character with part outlines, names, overlap joints and a labelled pixel grid. */
export async function writeOverlay(path: string, base: RGBA, parts: { name: string; img: RGBA }[], joints: Overlap[]) {
  const { width: w, height: h } = base;
  const zoom = Math.max(1, Math.min(4, Math.floor(1600 / Math.max(w, h))));
  const W = w * zoom, H = h * zoom;
  const major = w > 1200 ? 200 : 100, minor = major / 2;
  const svg: string[] = [`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">`];
  for (let v = 0; v <= Math.max(w, h); v += minor) {
    const isMajor = v % major === 0, op = isMajor ? 0.45 : 0.18;
    if (v <= w) svg.push(`<line x1="${v * zoom}" y1="0" x2="${v * zoom}" y2="${H}" stroke="#fff" stroke-opacity="${op}"/>`);
    if (v <= h) svg.push(`<line x1="0" y1="${v * zoom}" x2="${W}" y2="${v * zoom}" stroke="#fff" stroke-opacity="${op}"/>`);
    if (isMajor) {
      if (v <= w) svg.push(label(v * zoom + 2, 12, String(v), '#fff', 11));
      if (v <= h && v) svg.push(label(2, v * zoom - 3, String(v), '#fff', 11));
    }
  }
  parts.forEach((p, i) => {
    const c = COLORS[i % COLORS.length];
    const poly = outline(p.img, 1.5, 1e9, 0);
    if (poly.length < 3) return;
    svg.push(`<polygon points="${poly.map(([x, y]) => `${(x + 0.5) * zoom},${(y + 0.5) * zoom}`).join(' ')}" fill="none" stroke="${c}" stroke-width="1.5"/>`);
    const cx = poly.reduce((s, q) => s + q[0], 0) / poly.length, cy = poly.reduce((s, q) => s + q[1], 0) / poly.length;
    svg.push(label(cx * zoom, cy * zoom, p.name, c, 12, true));
  });
  for (const j of joints) {
    const [x, y] = j.centroid;
    svg.push(`<circle cx="${x * zoom}" cy="${y * zoom}" r="4" fill="#fff" stroke="#000"/>`);
    svg.push(label(x * zoom + 6, y * zoom - 6, `${j.parts.join('+')} ${Math.round(x)},${Math.round(y)}`, '#fff', 10));
  }
  svg.push('</svg>');
  const bg = await sharp({ create: { width: W, height: H, channels: 4, background: '#2a2f3a' } }).png().toBuffer();
  const art = await sharp(Buffer.from(base.data), { raw: { width: w, height: h, channels: 4 } }).resize(W, H, { kernel: 'nearest' }).png().toBuffer();
  await sharp(bg).composite([{ input: art }, { input: Buffer.from(svg.join('')) }]).png().toFile(path);
}

function label(x: number, y: number, text: string, color: string, size: number, centre = false) {
  const esc = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return `<text x="${x}" y="${y}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" fill="${color}" stroke="#000" stroke-width="3" paint-order="stroke"${centre ? ' text-anchor="middle"' : ''}>${esc}</text>`;
}
