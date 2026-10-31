import { listen } from '../core/host';
import type { Timeline } from '../../../engine/doc/data';
import { hiDpi } from '../core/dom';
import type { App, KeyRef } from '../model/app';
import { moveKeys, timesOf } from '../model/keys';
import { buildRows, type Row } from '../model/rows';
import { COLORS, drawEmpty, drawPlayhead, drawRuler, keyColor } from './timeline-draw';

const RULER = 22, ROW = 20, LABEL = 180, PAD = 12;
type Drag = { kind: 'scrub' } | { kind: 'move'; startX: number; frames: number }
  | { kind: 'box'; x0: number; y0: number; x1: number; y1: number; add: boolean };

/** Keys per bone/slot/constraint row: scrub, select (click, Shift, box), drag to retime. */
export class Dopesheet {
  private readonly ctx: CanvasRenderingContext2D;
  private rows: Row[] = [];
  private scroll = 0;
  private zoom = 1;
  private hscroll = 0;
  private drag: Drag | null = null;
  visible = true;

  constructor(private readonly app: App, private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('mousedown', (e) => this.down(e));
    listen(window, 'mousemove', (e) => this.move(e));
    listen(window, 'mouseup', () => this.up());
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoom = Math.min(20, Math.max(0.25, this.zoom * Math.exp(-e.deltaY * 0.002)));
      else if (e.shiftKey) this.hscroll = Math.max(0, this.hscroll + e.deltaY);
      else this.scroll = Math.max(0, Math.min(this.scroll + e.deltaY, Math.max(0, this.rows.length * ROW - (canvas.clientHeight - RULER))));
    }, { passive: false });
  }

  private get span() { return Math.max(this.app.player.duration, 0.5); }
  private pxPerSec() { return ((this.canvas.clientWidth - LABEL - PAD * 2) / this.span) * this.zoom; }
  private tx(t: number) { return LABEL + PAD + t * this.pxPerSec() - this.hscroll; }
  private xt(x: number) { return (x - LABEL - PAD + this.hscroll) / this.pxPerSec(); }

  private local(e: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private rowAt(y: number) { return this.rows[Math.floor((y - RULER + this.scroll) / ROW)]; }

  private keyAt(x: number, y: number): { row: Row; refs: KeyRef[] } | null {
    const row = this.rowAt(y);
    if (!row) return null;
    let best: number | null = null;
    for (const tl of row.tls) for (const t of timesOf(tl)) {
      const d = Math.abs(this.tx(t) - x);
      if (d <= 6 && (best === null || d < Math.abs(this.tx(best) - x))) best = t;
    }
    if (best === null) return null;
    const refs: KeyRef[] = [];
    for (const tl of row.tls) timesOf(tl).forEach((t, i) => { if (Math.abs(t - best!) < 1e-4) refs.push({ tl, i }); });
    return { row, refs };
  }

  private isSel(tl: Timeline, i: number) { return this.app.selectedKeys.some((k) => k.tl === tl && k.i === i); }

  private down(e: MouseEvent) {
    const app = this.app, [x, y] = this.local(e);
    if (!app.docAnim()) return;
    if (y < RULER && x > LABEL) {
      this.drag = { kind: 'scrub' };
      app.player.playing = false;
      app.emit('play');
      this.scrubTo(x);
      return;
    }
    if (x < LABEL) {
      const row = this.rowAt(y);
      if (!row) return;
      if (row.bone !== undefined) app.select({ kind: 'bone', name: app.data.bones[row.bone].name });
      if (row.slot !== undefined) app.select({ kind: 'slot', name: app.data.slots[row.slot].name });
      if (!row.header && row.tls[0]) app.graphTimeline = row.tls[0];
      app.emit('keys');
      return;
    }
    const hit = this.keyAt(x, y);
    if (!hit) { this.drag = { kind: 'box', x0: x, y0: y, x1: x, y1: y, add: e.shiftKey }; return; }
    const already = hit.refs.every((r) => this.isSel(r.tl, r.i));
    if (e.shiftKey) {
      app.selectedKeys = already
        ? app.selectedKeys.filter((k) => !hit.refs.some((r) => r.tl === k.tl && r.i === k.i))
        : [...app.selectedKeys, ...hit.refs];
    } else if (!already) app.selectedKeys = hit.refs;
    if (!hit.row.header && hit.row.tls[0]) app.graphTimeline = hit.row.tls[0];
    app.session.checkpoint();
    this.drag = { kind: 'move', startX: x, frames: 0 };
    app.emit('keys');
  }

  private scrubTo(x: number) {
    const p = this.app.player;
    p.seek(Math.min(Math.max(0, p.snap(this.xt(x))), p.duration));
    this.app.emit('time');
  }

  private move(e: MouseEvent) {
    const d = this.drag;
    if (!d) return;
    const [x, y] = this.local(e);
    if (d.kind === 'scrub') { this.scrubTo(x); return; }
    if (d.kind === 'box') { d.x1 = x; d.y1 = y; return; }
    const app = this.app, fps = app.player.fps;
    const frames = Math.round(((x - d.startX) / this.pxPerSec()) * fps);
    const step = frames - d.frames;
    if (!step || !app.selectedKeys.length) return;
    const minT = Math.min(...app.selectedKeys.map((k) => timesOf(k.tl)[k.i]));
    if (minT + step / fps < -1e-6) return;
    app.selectedKeys = moveKeys(app.selectedKeys, step / fps);
    d.frames = frames;
    app.edited(true, 'keys');
  }

  private up() {
    const d = this.drag;
    this.drag = null;
    if (!d || d.kind !== 'box') return;
    const app = this.app;
    const [x0, x1] = [Math.min(d.x0, d.x1), Math.max(d.x0, d.x1)], [y0, y1] = [Math.min(d.y0, d.y1), Math.max(d.y0, d.y1)];
    const picked: KeyRef[] = d.add ? [...app.selectedKeys] : [];
    if (x1 - x0 >= 3 || y1 - y0 >= 3) {
      this.rows.forEach((row, ri) => {
        const ry = RULER + ri * ROW - this.scroll + ROW / 2;
        if (ry < y0 || ry > y1 || row.header) return;
        for (const tl of row.tls) timesOf(tl).forEach((t, i) => {
          const kx = this.tx(t);
          if (kx >= x0 && kx <= x1 && !picked.some((k) => k.tl === tl && k.i === i)) picked.push({ tl, i });
        });
      });
    }
    app.selectedKeys = picked;
    app.emit('keys');
  }

  draw() {
    if (!this.visible) return;
    const app = this.app, c = this.ctx, p = app.player;
    const dpr = hiDpi(this.canvas);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    const anim = app.docAnim();
    const bone = app.selectedBone();
    this.rows = anim ? buildRows(app.doc!, anim, bone?.data.index ?? -1) : [];
    c.fillStyle = COLORS.bg;
    c.fillRect(0, 0, W, H);
    if (!anim) { drawEmpty(c, emptyMessage(app)); return; }
    drawRuler(c, W, H, RULER, LABEL, p.fps, this.span, (t) => this.tx(t), this.pxPerSec());
    const endX = this.tx(p.duration);
    c.fillStyle = '#0000004d';
    if (endX < W) c.fillRect(endX, RULER, W - endX, H);
    c.save();
    c.beginPath(); c.rect(0, RULER, W, H - RULER); c.clip();
    this.rows.forEach((row, ri) => this.drawRow(row, ri, W, H, bone?.data.index ?? -1));
    c.restore();
    c.strokeStyle = COLORS.line;
    c.beginPath(); c.moveTo(LABEL + 0.5, 0); c.lineTo(LABEL + 0.5, H); c.moveTo(0, RULER + 0.5); c.lineTo(W, RULER + 0.5); c.stroke();
    drawPlayhead(c, this.tx(p.time), H, Math.round(p.time * p.fps));
    if (this.drag?.kind === 'box') {
      const d = this.drag;
      c.strokeStyle = COLORS.accent;
      c.fillStyle = '#4c9dff22';
      c.fillRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
      c.strokeRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
    }
  }

  private drawRow(row: Row, ri: number, W: number, H: number, selBone: number) {
    const c = this.ctx, y = RULER + ri * ROW - this.scroll;
    if (y + ROW < RULER || y > H) return;
    const g = this.app.graphTimeline;
    const sel = (row.header && row.bone !== undefined && row.bone === selBone) || (!row.header && row.tls.length === 1 && row.tls[0] === g);
    c.fillStyle = sel ? COLORS.selRow : row.header ? COLORS.header : ri % 2 ? COLORS.row1 : COLORS.row2;
    c.fillRect(0, y, W, ROW);
    c.fillStyle = row.header ? COLORS.text : COLORS.dim;
    c.font = `${row.header ? 600 : 400} 11px Inter, system-ui, sans-serif`;
    c.textBaseline = 'middle';
    c.fillText(row.label, 10 + row.depth * 14, y + ROW / 2);
    for (const tl of row.tls) timesOf(tl).forEach((t, i) => {
      const x = this.tx(t), cy = y + ROW / 2, s = row.header ? 4 : 5;
      if (x < LABEL - 6 || x > W + 6) return;
      c.beginPath();
      c.moveTo(x, cy - s); c.lineTo(x + s, cy); c.lineTo(x, cy + s); c.lineTo(x - s, cy); c.closePath();
      c.fillStyle = this.isSel(tl, i) ? COLORS.selKey : row.header ? '#9aa4b8' : keyColor(tl.kind);
      c.fill();
      c.strokeStyle = '#000000aa';
      c.stroke();
    });
  }
}

export function emptyMessage(app: App) {
  const p = app.player;
  if (!app.doc) return `View only (${app.session.viewOnly}): play and scrub here, layer animations in Tracks. Keys can't be edited.`;
  if (p.mode === 'setup') return 'Setup mode. Switch to Animate (Tab) to edit keys.';
  if (p.preview) return 'Tracks preview is driving the skeleton. Open Dopesheet to edit keys.';
  return 'No animation. Pick one in the tree or create one.';
}
