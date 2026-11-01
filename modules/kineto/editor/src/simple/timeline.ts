import type { Timeline } from '../../../engine/doc/data';
import { hiDpi } from '../core/dom';
import { listen } from '../core/host';
import type { App, KeyRef } from '../model/app';
import { moveKeys, timesOf } from '../model/keys';
import { buildRows } from '../model/rows';

const RULER = 26, ROW = 30, LABEL = 168, PAD = 18, HIT = 8;
const C = {
  bg: '#16181c', ruler: '#1c1f24', lane: '#1a1d22', lane2: '#1c1f25', laneSel: '#22344d', laneHover: '#20242b',
  line: '#2c3038', text: '#dfe3ea', dim: '#8d94a3', faint: '#5d6472', accent: '#4c9dff', key: '#9fc7ff', keyAll: '#c9d1e0',
  slot: '#ff8fd0', other: '#e8c547', sel: '#ffc93c', playhead: '#ff5b5b', end: '#0000004d',
};

/** One lane per moving part: the top lane holds every key, so a whole pose can be retimed at once. */
interface Lane { label: string; tls: Timeline[]; kind: 'all' | 'bone' | 'slot' | 'other'; bone?: number; slot?: number }

type Drag = { kind: 'scrub' } | { kind: 'move'; startX: number; frames: number; from: number };

export const pretty = (s: string) => s.replace(/[_-]+/g, ' ').trim();
const title = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** The simple layout's timeline: click anywhere to scrub, click a key to select it, drag keys to retime. */
export class SimpleTimeline {
  private readonly ctx: CanvasRenderingContext2D;
  private lanes: Lane[] = [];
  private scroll = 0;
  private hscroll = 0;
  private drag: Drag | null = null;
  private hover: [number, number] | null = null;
  zoom = 1;
  visible = true;
  /** Double-click on a lane: key that part at the clicked time. */
  onKey: (() => void) | null = null;

  constructor(private readonly app: App, private readonly canvas: HTMLCanvasElement) {
    this.ctx = canvas.getContext('2d')!;
    canvas.addEventListener('mousedown', (e) => this.down(e));
    canvas.addEventListener('dblclick', (e) => this.dbl(e));
    canvas.addEventListener('mousemove', (e) => { this.hover = this.local(e); });
    canvas.addEventListener('mouseleave', () => { this.hover = null; });
    listen(window, 'mousemove', (e) => this.move(e));
    listen(window, 'mouseup', () => this.up());
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) this.zoomBy(Math.exp(-e.deltaY * 0.003));
      else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) this.hscroll = Math.max(0, this.hscroll + (e.deltaX || e.deltaY));
      else this.scroll = Math.max(0, Math.min(this.scroll + e.deltaY, Math.max(0, this.lanes.length * ROW - (canvas.clientHeight - RULER))));
    }, { passive: false });
  }

  zoomBy(f: number) {
    this.zoom = Math.min(20, Math.max(0.5, this.zoom * f));
    if (this.zoom <= 1) this.hscroll = 0;
  }

  // At least a second, so a fresh clip has room for its next key.
  private get span() { return Math.max(this.app.player.duration, 1); }
  private pps() { return ((this.canvas.clientWidth - LABEL - PAD * 2) / this.span) * this.zoom; }
  private tx(t: number) { return LABEL + PAD + t * this.pps() - this.hscroll; }
  private xt(x: number) { return (x - LABEL - PAD + this.hscroll) / this.pps(); }

  private local(e: MouseEvent): [number, number] {
    const r = this.canvas.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }

  private laneAt(y: number) { return y < RULER ? undefined : this.lanes[Math.floor((y - RULER + this.scroll) / ROW)]; }

  private keyAt(x: number, y: number): { lane: Lane; time: number; refs: KeyRef[] } | null {
    const lane = this.laneAt(y);
    if (!lane) return null;
    let best: number | null = null;
    for (const tl of lane.tls) for (const t of timesOf(tl)) {
      const d = Math.abs(this.tx(t) - x);
      if (d <= HIT && (best === null || d < Math.abs(this.tx(best) - x))) best = t;
    }
    if (best === null) return null;
    const refs: KeyRef[] = [];
    for (const tl of lane.tls) timesOf(tl).forEach((t, i) => { if (Math.abs(t - best!) < 1e-4) refs.push({ tl, i }); });
    return { lane, time: best, refs };
  }

  private isSel(tl: Timeline, i: number) { return this.app.selectedKeys.some((k) => k.tl === tl && k.i === i); }

  private selectLane(lane: Lane | undefined) {
    const app = this.app;
    if (lane?.bone !== undefined) app.select({ kind: 'bone', name: app.data.bones[lane.bone].name });
    else if (lane?.slot !== undefined) app.select({ kind: 'slot', name: app.data.slots[lane.slot].name });
  }

  private down(e: MouseEvent) {
    const app = this.app, [x, y] = this.local(e);
    if (!app.docAnim() || e.button !== 0) return;
    if (x < LABEL) {
      this.selectLane(this.laneAt(y));
      return;
    }
    const hit = y >= RULER ? this.keyAt(x, y) : null;
    if (!hit) {
      // Empty space acts like a video editor's track: it moves the playhead.
      if (!e.shiftKey && app.selectedKeys.length) { app.selectedKeys = []; app.emit('keys'); }
      if (y >= RULER) this.selectLane(this.laneAt(y));
      this.drag = { kind: 'scrub' };
      app.player.playing = false;
      app.emit('play');
      this.scrubTo(x);
      return;
    }
    const already = hit.refs.every((r) => this.isSel(r.tl, r.i));
    if (e.shiftKey) {
      app.selectedKeys = already
        ? app.selectedKeys.filter((k) => !hit.refs.some((r) => r.tl === k.tl && r.i === k.i))
        : [...app.selectedKeys, ...hit.refs];
    } else if (!already) app.selectedKeys = hit.refs;
    this.selectLane(hit.lane);
    app.player.playing = false;
    app.player.seek(hit.time);
    app.session.checkpoint();
    this.drag = { kind: 'move', startX: x, frames: 0, from: hit.time };
    app.emit('keys', 'time', 'play');
  }

  private dbl(e: MouseEvent) {
    const [x, y] = this.local(e);
    const lane = this.laneAt(y);
    if (x < LABEL || !lane || lane.kind !== 'bone' || this.keyAt(x, y)) return;
    this.scrubTo(x);
    this.selectLane(lane);
    this.onKey?.();
  }

  // The playhead can go past the last key: that's where the next key goes, and keying there makes the clip longer.
  private scrubTo(x: number) {
    const p = this.app.player;
    p.seek(Math.min(Math.max(0, p.snap(this.xt(x))), p.snap(this.xt(this.canvas.clientWidth - PAD))));
    this.app.emit('time');
  }

  private move(e: MouseEvent) {
    const d = this.drag;
    if (!d) return;
    const [x] = this.local(e);
    if (d.kind === 'scrub') { this.scrubTo(x); return; }
    const app = this.app, fps = app.player.fps;
    const frames = Math.round(((x - d.startX) / this.pps()) * fps);
    const step = frames - d.frames;
    if (!step || !app.selectedKeys.length) return;
    const minT = Math.min(...app.selectedKeys.map((k) => timesOf(k.tl)[k.i]));
    if (minT + step / fps < -1e-6) return;
    app.selectedKeys = moveKeys(app.selectedKeys, step / fps);
    d.frames = frames;
    app.player.seek(Math.max(0, d.from + frames / fps));
    app.edited(true, 'keys', 'time');
  }

  private up() { this.drag = null; }

  private buildLanes() {
    const app = this.app, anim = app.docAnim();
    if (!anim) return [];
    const bone = app.selectedBone()?.data.index ?? -1;
    const lanes: Lane[] = anim.timelines.length ? [{ label: 'Whole pose', tls: anim.timelines, kind: 'all' }] : [];
    for (const r of buildRows(app.doc!, anim, bone)) {
      if (r.depth !== 0) continue;
      if (r.bone !== undefined) lanes.push({ label: pretty(app.data.bones[r.bone].name), tls: r.tls, kind: 'bone', bone: r.bone });
      else if (r.slot !== undefined) lanes.push({ label: pretty(app.data.slots[r.slot].name), tls: r.tls, kind: 'slot', slot: r.slot });
      else lanes.push({ label: r.label, tls: r.tls, kind: 'other' });
    }
    return lanes;
  }

  draw() {
    if (!this.visible) return;
    const app = this.app, c = this.ctx, p = app.player;
    const dpr = hiDpi(this.canvas);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = this.canvas.clientWidth, H = this.canvas.clientHeight;
    c.fillStyle = C.bg;
    c.fillRect(0, 0, W, H);
    const anim = app.docAnim();
    this.lanes = this.buildLanes();
    if (!anim) { this.empty(c, W, H, emptyText(app)); return; }
    this.ruler(c, W);
    c.save();
    c.beginPath(); c.rect(0, RULER, W, H - RULER); c.clip();
    const bone = app.selectedBone()?.data.index ?? -1;
    const hoverLane = this.hover ? this.laneAt(this.hover[1]) : undefined;
    this.lanes.forEach((lane, i) => this.lane(c, lane, i, W, H, lane.bone !== undefined && lane.bone === bone, lane === hoverLane));
    if (this.lanes.length <= 1) {
      c.fillStyle = C.faint;
      c.font = '12px Inter, system-ui, sans-serif';
      c.textBaseline = 'middle';
      c.fillText('No keys yet. Drag a part on the stage: a key lands at the playhead.', LABEL + PAD, RULER + ROW * (this.lanes.length + 0.6));
    }
    c.restore();
    const endX = this.tx(p.duration);
    c.fillStyle = C.end;
    if (endX < W) c.fillRect(Math.max(endX, LABEL), RULER, W - Math.max(endX, LABEL), H - RULER);
    c.strokeStyle = C.line;
    c.beginPath(); c.moveTo(LABEL + 0.5, 0); c.lineTo(LABEL + 0.5, H); c.moveTo(0, RULER + 0.5); c.lineTo(W, RULER + 0.5); c.stroke();
    this.playhead(c, H);
    this.cursor();
  }

  private cursor() {
    const h = this.hover;
    let cur = 'default';
    if (h && h[0] >= LABEL) cur = h[1] >= RULER && this.keyAt(h[0], h[1]) ? (this.drag ? 'grabbing' : 'grab') : 'text';
    else if (h && this.laneAt(h[1])) cur = 'pointer';
    if (this.drag?.kind === 'scrub') cur = 'ew-resize';
    if (this.canvas.style.cursor !== cur) this.canvas.style.cursor = cur;
  }

  private empty(c: CanvasRenderingContext2D, W: number, H: number, msg: string) {
    c.fillStyle = C.dim;
    c.font = '13px Inter, system-ui, sans-serif';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    c.fillText(msg, W / 2, H / 2);
    c.textAlign = 'left';
  }

  /** Seconds along the top, with frame ticks once they are far enough apart. */
  private ruler(c: CanvasRenderingContext2D, W: number) {
    const p = this.app.player, pps = this.pps();
    c.fillStyle = C.ruler;
    c.fillRect(0, 0, W, RULER);
    c.fillStyle = C.faint;
    c.font = '600 10px Inter, system-ui, sans-serif';
    c.textBaseline = 'middle';
    c.fillText('PARTS', 12, RULER / 2);
    const every = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10].find((s) => s * pps >= 64) ?? 20;
    const fpx = pps / p.fps;
    const t0 = Math.max(0, this.xt(LABEL)), t1 = this.xt(W);
    if (fpx >= 6) {
      c.strokeStyle = '#272b33';
      for (let f = Math.ceil(t0 * p.fps); f / p.fps <= t1; f++) {
        const x = Math.round(this.tx(f / p.fps)) + 0.5;
        c.beginPath(); c.moveTo(x, RULER - 5); c.lineTo(x, RULER); c.stroke();
      }
    }
    for (let i = Math.ceil(t0 / every); i * every <= t1 + 1e-6; i++) {
      const t = i * every, x = Math.round(this.tx(t)) + 0.5;
      if (x < LABEL) continue;
      c.strokeStyle = '#30343d';
      c.beginPath(); c.moveTo(x, RULER - 10); c.lineTo(x, RULER); c.stroke();
      c.fillStyle = C.dim;
      c.font = '10px Inter, system-ui, sans-serif';
      c.fillText(`${+t.toFixed(2)}s`, x + 4, RULER / 2 - 1);
    }
  }

  private lane(c: CanvasRenderingContext2D, lane: Lane, i: number, W: number, H: number, sel: boolean, hover: boolean) {
    const y = RULER + i * ROW - this.scroll;
    if (y + ROW < RULER || y > H) return;
    c.fillStyle = sel ? C.laneSel : hover ? C.laneHover : lane.kind === 'all' ? '#1e2228' : i % 2 ? C.lane : C.lane2;
    c.fillRect(0, y, W, ROW);
    if (sel) { c.fillStyle = C.accent; c.fillRect(0, y, 3, ROW); }
    c.strokeStyle = '#ffffff08';
    c.beginPath(); c.moveTo(0, y + ROW - 0.5); c.lineTo(W, y + ROW - 0.5); c.stroke();
    c.fillStyle = lane.kind === 'all' ? C.text : sel ? '#fff' : C.dim;
    c.font = `${lane.kind === 'all' || sel ? 600 : 500} 12px Inter, system-ui, sans-serif`;
    c.textBaseline = 'middle';
    const label = title(lane.label.length > 22 ? `${lane.label.slice(0, 21)}…` : lane.label);
    c.fillText(label, 14, y + ROW / 2);
    // Faint bar between a lane's first and last key reads as "this part moves here".
    const times = lane.tls.flatMap(timesOf);
    if (times.length > 1 && lane.kind !== 'all') {
      const a = this.tx(Math.min(...times)), b = this.tx(Math.max(...times));
      c.fillStyle = sel ? '#4c9dff33' : '#ffffff0d';
      c.fillRect(Math.max(a, LABEL), y + ROW / 2 - 3, Math.max(0, b - Math.max(a, LABEL)), 6);
    }
    const color = lane.kind === 'all' ? C.keyAll : lane.kind === 'slot' ? C.slot : lane.kind === 'other' ? C.other : C.key;
    const drawn = new Set<number>();
    for (const tl of lane.tls) timesOf(tl).forEach((t, k) => {
      const x = this.tx(t), key = Math.round(t * 1000);
      if (x < LABEL - 6 || x > W + 6) return;
      const on = this.isSel(tl, k);
      if (drawn.has(key) && !on) return;
      drawn.add(key);
      const s = lane.kind === 'all' ? 5.5 : 6.5, cy = y + ROW / 2;
      c.beginPath();
      c.moveTo(x, cy - s); c.lineTo(x + s, cy); c.lineTo(x, cy + s); c.lineTo(x - s, cy); c.closePath();
      c.fillStyle = on ? C.sel : color;
      c.fill();
      c.lineWidth = on ? 2 : 1;
      c.strokeStyle = on ? '#fff' : '#000000aa';
      c.stroke();
      c.lineWidth = 1;
    });
  }

  private playhead(c: CanvasRenderingContext2D, H: number) {
    const p = this.app.player, x = Math.round(this.tx(p.time)) + 0.5;
    if (x < LABEL) return;
    c.strokeStyle = C.playhead;
    c.lineWidth = 2;
    c.beginPath(); c.moveTo(x, RULER - 2); c.lineTo(x, H); c.stroke();
    c.lineWidth = 1;
    c.fillStyle = C.playhead;
    c.beginPath(); c.moveTo(x - 6, 3); c.lineTo(x + 6, 3); c.lineTo(x + 6, RULER - 9); c.lineTo(x, RULER - 3); c.lineTo(x - 6, RULER - 9); c.closePath(); c.fill();
  }
}

function emptyText(app: App) {
  if (!app.doc) return `View only (${app.session.viewOnly}). Play and scrub here; keys can't be edited.`;
  if (!app.data.animations.length) return 'No clips yet. Ask the animator for one, or start a blank clip on the left.';
  return 'Pick a clip on the left to edit it.';
}
