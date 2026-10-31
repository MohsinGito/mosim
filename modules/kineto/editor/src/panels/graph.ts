import { listen } from '../core/host';
import { curveValue } from '../../../engine/doc/curves';
import type { CurveTimeline } from '../../../engine/doc/data';
import { el, hiDpi } from '../core/dom';
import type { App } from '../model/app';
import { editFrames, isCurve } from '../model/keys';
import { COLORS as UI, drawEmpty } from './timeline-draw';

const PAD_L = 46, PAD = 14, TOP = 44, COLORS = ['#ff6b6b', '#57d38c', '#4fa3ff', '#e8c547', '#c084fc', '#ffa94d'];

export const PRESETS: Record<string, number[] | 'linear' | 'stepped'> = {
  linear: 'linear', stepped: 'stepped',
  'ease in': [0.42, 0, 1, 1], 'ease out': [0, 0, 0.58, 1], 'ease in-out': [0.42, 0, 0.58, 1],
  overshoot: [0.34, 1.56, 0.64, 1], anticipate: [0.36, -0.45, 0.66, 1],
};

type Hit = { kind: 'key'; i: number; v: number } | { kind: 'handle'; i: number; v: number; h: 0 | 1 };

export class GraphEditor {
  private ctx: CanvasRenderingContext2D;
  private range = { t0: 0, t1: 1, v0: -1, v1: 1 };
  private drag: Hit | null = null;
  visible = false;
  readonly tools: HTMLElement;

  constructor(private readonly app: App, private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    this.tools = el('div', { class: 'graph-tools' }, ...Object.keys(PRESETS).map((name) =>
      el('button', { class: 'btn', onclick: () => this.applyPreset(name), title: `Set selected segments to ${name}` }, name)));
    canvas.addEventListener('mousedown', (e) => this.down(e));
    listen(window, 'mousemove', (e) => this.move(e));
    listen(window, 'mouseup', () => { if (this.drag) { this.drag = null; this.app.emit('keys'); } });
  }

  timeline(): CurveTimeline | null {
    const anim = this.app.docAnim(), g = this.app.graphTimeline, bone = this.app.selectedBone();
    if (!anim) return null;
    if (g && isCurve(g) && anim.timelines.includes(g)) return g;
    if (!bone) return null;
    const idx = bone.data.index;
    const tls = anim.timelines.filter((t): t is CurveTimeline => isCurve(t) && t.target === idx && /^(rotate|translate|scale|shear)/.test(t.kind));
    return tls.find((t) => t.kind === 'rotate') ?? tls[0] ?? null;
  }

  private sx(t: number) { const r = this.range; return PAD_L + ((t - r.t0) / (r.t1 - r.t0 || 1)) * (this.canvas.clientWidth - PAD_L - PAD); }
  private sy(v: number) { const r = this.range; return this.canvas.clientHeight - PAD - ((v - r.v0) / (r.v1 - r.v0 || 1)) * (this.canvas.clientHeight - PAD - TOP); }
  private ts(x: number) { const r = this.range; return r.t0 + ((x - PAD_L) / (this.canvas.clientWidth - PAD_L - PAD)) * (r.t1 - r.t0); }
  private vs(y: number) { const r = this.range; return r.v0 + ((this.canvas.clientHeight - PAD - y) / (this.canvas.clientHeight - PAD - TOP)) * (r.v1 - r.v0); }

  private fitRange(tl: CurveTimeline) {
    if (this.drag) return;
    let lo = Infinity, hi = -Infinity;
    for (const v of tl.values) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    for (const c of tl.curves) if (Array.isArray(c)) for (let o = 0; o < c.length; o += 2) { lo = Math.min(lo, c[o + 1]); hi = Math.max(hi, c[o + 1]); }
    if (hi - lo < 1e-6) { lo -= 1; hi += 1; }
    const m = (hi - lo) * 0.1;
    this.range = { t0: 0, t1: Math.max(this.app.player.duration, 0.5), v0: lo - m, v1: hi + m };
  }

  private handles(tl: CurveTimeline, i: number, v: number): [[number, number], [number, number]] {
    const t0 = tl.times[i], t1 = tl.times[i + 1], a = tl.values[i * tl.stride + v], b = tl.values[(i + 1) * tl.stride + v];
    const c = tl.curves[i];
    if (Array.isArray(c)) return [[c[v * 4], c[v * 4 + 1]], [c[v * 4 + 2], c[v * 4 + 3]]];
    return [[t0 + (t1 - t0) / 3, a + (b - a) / 3], [t0 + ((t1 - t0) * 2) / 3, a + ((b - a) * 2) / 3]];
  }

  private local(e: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private down(e: MouseEvent) {
    const tl = this.timeline();
    if (!tl) return;
    const [x, y] = this.local(e);
    let best: Hit | null = null, bestD = 8;
    for (let v = 0; v < tl.stride; v++) {
      for (let i = 0; i < tl.times.length; i++) {
        const d = Math.hypot(this.sx(tl.times[i]) - x, this.sy(tl.values[i * tl.stride + v]) - y);
        if (d < bestD) { bestD = d; best = { kind: 'key', i, v }; }
        if (i + 1 < tl.times.length && tl.curves[i] !== 'stepped') {
          this.handles(tl, i, v).forEach(([ht, hv], h) => {
            const dh = Math.hypot(this.sx(ht) - x, this.sy(hv) - y);
            if (dh < bestD) { bestD = dh; best = { kind: 'handle', i, v, h: h as 0 | 1 }; }
          });
        }
      }
    }
    if (!best) return;
    this.app.session.checkpoint();
    this.drag = best;
    const hit = best as Hit;
    this.app.selectedKeys = [{ tl, i: hit.i }];
    this.app.emit('keys');
  }

  private move(e: MouseEvent) {
    const d = this.drag, tl = this.timeline();
    if (!d || !tl) return;
    const [x, y] = this.local(e);
    const t = this.ts(x), val = this.vs(y);
    if (d.kind === 'handle') {
      const i = d.i;
      if (!Array.isArray(tl.curves[i])) {
        const c: number[] = [];
        for (let v = 0; v < tl.stride; v++) { const [h0, h1] = this.handles(tl, i, v); c.push(h0[0], h0[1], h1[0], h1[1]); }
        tl.curves[i] = c;
      }
      const c = tl.curves[i] as number[], o = d.v * 4 + d.h * 2;
      const t0 = tl.times[i], t1 = tl.times[i + 1];
      c[o] = Math.min(t1, Math.max(t0, t));
      c[o + 1] = val;
    } else {
      const newT = Math.max(0, this.app.player.snap(t));
      const clash = tl.times.some((x2, j) => j !== d.i && Math.abs(x2 - newT) < 1e-4);
      editFrames(tl, (frames) => {
        const f = frames[d.i];
        f.data.values[d.v] = val;
        if (!clash) f.time = newT;
      });
      d.i = tl.times.findIndex((x2) => Math.abs(x2 - (clash ? tl.times[d.i] : newT)) < 1e-4);
      if (d.i < 0) d.i = 0;
      this.app.selectedKeys = [{ tl, i: d.i }];
    }
    this.app.edited(true, 'keys');
  }

  applyPreset(name: string) {
    const tl = this.timeline();
    if (!tl) return;
    const p = PRESETS[name];
    const sel = this.app.selectedKeys.filter((k) => k.tl === tl).map((k) => k.i);
    const idx = sel.length ? sel : tl.times.map((_, i) => i);
    this.app.session.checkpoint();
    for (const i of idx) {
      if (i + 1 >= tl.times.length) continue;
      if (p === 'linear' || p === 'stepped') { tl.curves[i] = p; continue; }
      const t0 = tl.times[i], t1 = tl.times[i + 1], c: number[] = [];
      for (let v = 0; v < tl.stride; v++) {
        const a = tl.values[i * tl.stride + v], b = tl.values[(i + 1) * tl.stride + v];
        c.push(t0 + p[0] * (t1 - t0), a + p[1] * (b - a), t0 + p[2] * (t1 - t0), a + p[3] * (b - a));
      }
      tl.curves[i] = c;
    }
    this.app.edited(true, 'keys');
  }

  draw() {
    if (!this.visible) return;
    const c = this.ctx, app = this.app, p = app.player;
    const dpr = hiDpi(this.canvas);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    c.fillStyle = UI.bg;
    c.fillRect(0, 0, W, H);
    const tl = this.timeline();
    c.font = '11px sans-serif';
    if (!tl) {
      drawEmpty(c, app.docAnim() ? 'Select a bone with keys, or a channel row in the dopesheet.' : 'No editable animation.');
      return;
    }
    this.fitRange(tl);
    const r = this.range;
    c.strokeStyle = '#21252d';
    c.fillStyle = '#8b92a3';
    const step = niceStep((r.v1 - r.v0) / 5);
    for (let v = Math.ceil(r.v0 / step) * step; v <= r.v1; v += step) {
      const y = Math.round(this.sy(v)) + 0.5;
      c.beginPath(); c.moveTo(PAD_L, y); c.lineTo(W, y); c.stroke();
      c.fillText(String(+v.toFixed(3)), 4, y + 3);
    }
    const frames = Math.round(r.t1 * p.fps);
    const fstep = [1, 2, 5, 10, 15, 30, 60].find((n) => (this.sx(n / p.fps) - this.sx(0)) > 30) ?? 120;
    for (let f = 0; f <= frames; f += fstep) {
      const x = Math.round(this.sx(f / p.fps)) + 0.5;
      c.beginPath(); c.moveTo(x, TOP - 10); c.lineTo(x, H); c.stroke();
      c.fillText(String(f), x + 2, TOP - 2);
    }
    const name = (app.doc!.bones[tl.target]?.name ?? '') + ' · ' + tl.kind;
    c.fillStyle = '#d7dbe3';
    c.font = 'bold 11px sans-serif';
    c.fillText(name, PAD_L, 14);
    for (let v = 0; v < tl.stride; v++) {
      const col = COLORS[v % COLORS.length];
      c.strokeStyle = col;
      c.lineWidth = 1.6;
      c.beginPath();
      const x0 = this.sx(tl.times[0]), xN = this.sx(tl.times[tl.times.length - 1]);
      for (let x = Math.max(PAD_L, x0); x <= Math.min(W, xN); x += 2) {
        const t = this.ts(x);
        const y = this.sy(valueAt(tl, v, t));
        if (x === Math.max(PAD_L, x0)) c.moveTo(x, y); else c.lineTo(x, y);
      }
      c.stroke();
      c.lineWidth = 1;
      for (let i = 0; i < tl.times.length; i++) {
        const kx = this.sx(tl.times[i]), ky = this.sy(tl.values[i * tl.stride + v]);
        const sel = app.selectedKeys.some((k) => k.tl === tl && k.i === i);
        if (i + 1 < tl.times.length && tl.curves[i] !== 'stepped' && (sel || Array.isArray(tl.curves[i]))) {
          const [h0, h1] = this.handles(tl, i, v);
          const nx = this.sx(tl.times[i + 1]), ny = this.sy(tl.values[(i + 1) * tl.stride + v]);
          c.strokeStyle = Array.isArray(tl.curves[i]) ? '#ffffff66' : '#ffffff26';
          c.beginPath(); c.moveTo(kx, ky); c.lineTo(this.sx(h0[0]), this.sy(h0[1])); c.moveTo(nx, ny); c.lineTo(this.sx(h1[0]), this.sy(h1[1])); c.stroke();
          c.fillStyle = '#fff';
          for (const h of [h0, h1]) { c.beginPath(); c.arc(this.sx(h[0]), this.sy(h[1]), 3, 0, Math.PI * 2); c.fill(); }
        }
        c.fillStyle = sel ? '#ffcf4a' : col;
        c.fillRect(kx - 4, ky - 4, 8, 8);
        c.strokeStyle = '#000';
        c.strokeRect(kx - 4, ky - 4, 8, 8);
      }
    }
    const px = Math.round(this.sx(p.time)) + 0.5;
    c.strokeStyle = '#ff5d5d';
    c.beginPath(); c.moveTo(px, TOP - 10); c.lineTo(px, H); c.stroke();
  }
}

function valueAt(tl: CurveTimeline, v: number, t: number) {
  let i = 0;
  while (i + 1 < tl.times.length && tl.times[i + 1] <= t) i++;
  if (i + 1 >= tl.times.length || t < tl.times[0]) return tl.values[(t < tl.times[0] ? 0 : i) * tl.stride + v];
  return curveValue(tl.curves[i], v, tl.times[i], tl.values[i * tl.stride + v], tl.times[i + 1], tl.values[(i + 1) * tl.stride + v], t);
}

function niceStep(x: number) {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(x, 1e-6))));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

