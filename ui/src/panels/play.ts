import { panZoom } from '../lib/panzoom';
import { api, esc, icon, toast } from '../ui.js';

type Kind = 'fill' | 'desktop' | 'phone' | 'tablet';
type Device = { id: string; name: string; w: number; h: number; kind: Kind; dpr: number; cut?: 'island' | 'punch' | 'home' };
type Status = { configured: boolean; url: string; port: number; live: boolean; starting: boolean; failed: boolean; log: string; servers: { name: string; cmd: string; up: boolean }[] };
type Saved = { id: string; w: number; h: number; land: boolean; frame: boolean; multi: boolean; set: string[] };
// One device on the stage: its frame, its own copy of the game, and where it sits in the world.
type View = { item: HTMLElement; dev: HTMLElement; frame: HTMLIFrameElement; loading: HTMLElement; d: Device; w: number; h: number; pad: number[]; ow: number; oh: number };

// CSS-pixel viewports of real devices; dpr is shown so art can be checked against the real buffer size.
const DEVICES: [string, Device[]][] = [
  ['Desktop', [
    { id: 'fill', name: 'Responsive', w: 0, h: 0, kind: 'fill', dpr: 1 },
    { id: 'fhd', name: 'Full HD', w: 1920, h: 1080, kind: 'desktop', dpr: 1 },
    { id: 'laptop', name: 'Laptop', w: 1440, h: 900, kind: 'desktop', dpr: 2 },
    { id: 'hd', name: 'HD', w: 1280, h: 720, kind: 'desktop', dpr: 1 },
  ]],
  ['Phone', [
    { id: 'ip16pm', name: 'iPhone 16 Pro Max', w: 440, h: 956, kind: 'phone', dpr: 3, cut: 'island' },
    { id: 'ip16p', name: 'iPhone 16 Pro', w: 402, h: 874, kind: 'phone', dpr: 3, cut: 'island' },
    { id: 'ip15', name: 'iPhone 15', w: 393, h: 852, kind: 'phone', dpr: 3, cut: 'island' },
    { id: 'ipse', name: 'iPhone SE', w: 375, h: 667, kind: 'phone', dpr: 2, cut: 'home' },
    { id: 'px9', name: 'Pixel 9', w: 412, h: 923, kind: 'phone', dpr: 2.625, cut: 'punch' },
    { id: 's24', name: 'Galaxy S24', w: 360, h: 780, kind: 'phone', dpr: 3, cut: 'punch' },
  ]],
  ['Tablet', [
    { id: 'ipmini', name: 'iPad mini', w: 744, h: 1133, kind: 'tablet', dpr: 2 },
    { id: 'ipair', name: 'iPad Air 11″', w: 820, h: 1180, kind: 'tablet', dpr: 2 },
    { id: 'ippro', name: 'iPad Pro 13″', w: 1032, h: 1376, kind: 'tablet', dpr: 2 },
    { id: 'tabs9', name: 'Galaxy Tab S9', w: 800, h: 1280, kind: 'tablet', dpr: 2 },
  ]],
];
const ALL = DEVICES.flatMap(([, d]) => d);
// Every device runs its own copy of the game; past a handful the machine, not the layout, is the limit.
const MAX = 6;
const GAP = 72;
// Room under each device for its name, in screen pixels at the fitted zoom.
const LABEL = 40;
const KEY = 'klin.play';
const DEFAULT: Saved = { id: 'ip15', w: 1280, h: 720, land: false, frame: true, multi: false, set: ['ip15', 'px9', 'ipmini', 'laptop'] };

// Bezel around the screen per kind: [top, right, bottom, left] in CSS px, before rotation.
function bezel(d: Device, frame: boolean): number[] {
  if (!frame) return [0, 0, 0, 0];
  if (d.kind === 'desktop') return [34, 0, 0, 0];
  if (d.kind === 'tablet') return [20, 20, 20, 20];
  if (d.cut === 'home') return [72, 14, 72, 14];
  return [14, 14, 14, 14];
}

// Rows for the multi view: try every row count, keep the one that shows the devices biggest.
function arrange(sizes: { ow: number; oh: number }[], sw: number, sh: number, label: number) {
  let best = { k: 0, rows: [sizes.map((_, i) => i)] };
  for (let r = 1; r <= sizes.length; r++) {
    const per = Math.ceil(sizes.length / r);
    const rows = Array.from({ length: Math.ceil(sizes.length / per) }, (_, i) => sizes.map((_, j) => j).slice(i * per, i * per + per));
    const W = Math.max(...rows.map((row) => row.reduce((a, i) => a + sizes[i].ow, 0) + GAP * (row.length - 1)));
    const H = rows.reduce((a, row) => a + Math.max(...row.map((i) => sizes[i].oh)) + label, 0) + GAP * (rows.length - 1);
    const k = Math.min((sw - 48) / W, (sh - 48) / H);
    if (k > best.k) best = { k, rows };
  }
  return best.rows;
}

// The game's dev page, live in device frames. A frame is only resized, never reloaded, so the game keeps its state.
export function playPanel(el: HTMLElement) {
  el.classList.add('pl');
  let s: Saved = { ...DEFAULT };
  try { s = { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch {}
  s.set = s.set.filter((id) => ALL.some((d) => d.id === id && d.kind !== 'fill')).slice(0, MAX);
  let st: Status | null = null;
  let wasLive = false;
  let busy = false;
  let shown = false;
  // The world's place on the stage. Fitted follows the panel size; any pan or zoom takes over until Fit.
  const cam = { x: 0, y: 0, k: 1, fitted: true };
  const views = new Map<string, View>();

  el.innerHTML = `
    <header class="pl-bar">
      <div class="pl-status" data-status><span class="dot"></span><b>Checking</b><span class="mono" data-url></span></div>
      <span class="pl-sep"></span>
      <div class="pl-seg" role="group" aria-label="View">
        <button data-mode="single" title="One device">${icon('smartphone', 14)}</button>
        <button data-mode="multi" title="Several devices side by side">${icon('grid', 14)}</button>
      </div>
      <label class="select-wrap sm pl-device-pick pl-single" title="Device"><span class="sr-only">Device</span><select data-device>
        ${DEVICES.map(([g, list]) => `<optgroup label="${g}">${list.map((d) => `<option value="${d.id}">${esc(d.name)}${d.w ? ` · ${d.w}×${d.h}` : ''}</option>`).join('')}</optgroup>`).join('')}
        <optgroup label="Other"><option value="custom">Custom size</option></optgroup>
      </select></label>
      <div class="pl-size pl-single" title="Viewport in CSS pixels">
        <input class="mono" data-w inputmode="numeric" aria-label="Width" /><span>×</span><input class="mono" data-h inputmode="numeric" aria-label="Height" />
      </div>
      <div class="pl-pick pl-multi">
        <button class="btn pl-pick-btn" data-pick aria-expanded="false">${icon('layers', 13)}<span data-pick-label></span>${icon('down', 12)}</button>
        <div class="pl-pop" data-pop hidden>
          ${DEVICES.map(([g, list]) => `<div class="pl-pop-g">${g}</div>${list.filter((d) => d.kind !== 'fill').map((d) => `
            <label class="pl-pop-row"><input type="checkbox" value="${d.id}" /><span>${esc(d.name)}</span><em class="mono">${d.w}×${d.h}</em></label>`).join('')}`).join('')}
          <div class="pl-pop-foot">Each device runs its own copy of the game · up to ${MAX}</div>
        </div>
      </div>
      <button class="icon-btn" data-rotate title="Rotate">${icon('rotate', 15)}</button>
      <button class="icon-btn" data-frame title="Device frames">${icon('smartphone', 15)}</button>
      <span class="pl-sep"></span>
      <div class="pl-zoom">
        <button class="icon-btn" data-pz="-" title="Zoom out">${icon('zoomOut', 15)}</button>
        <button class="zoom-label" data-pz="fit" title="Fit to panel"></button>
        <button class="icon-btn" data-pz="+" title="Zoom in">${icon('zoomIn', 15)}</button>
      </div>
      <span class="spacer"></span>
      <button class="icon-btn" data-reload title="Reload game">${icon('refresh', 15)}</button>
      <a class="icon-btn" data-open target="_blank" rel="noopener" title="Open in a new tab">${icon('external', 15)}</a>
      <button class="icon-btn" data-full title="Fullscreen">${icon('expand', 15)}</button>
      <button class="btn pl-power" data-power></button>
    </header>
    <div class="pl-stage" data-stage>
      <div class="pl-world" data-world></div>
      <div class="pl-empty"><p>No devices picked.</p><button class="btn" data-pick>${icon('plus', 14)}Add devices</button></div>
      <div class="pl-hint">Click to play · scroll or pinch to zoom · drag the background to move</div>
      <div class="pl-overlay" data-overlay hidden></div>
    </div>
    <footer class="pl-foot"><span data-info></span><span class="spacer"></span><span data-buffer></span></footer>`;

  const q = <T extends HTMLElement>(sel: string) => el.querySelector(sel) as T;
  const stage = q<HTMLElement>('[data-stage]');
  const world = q<HTMLElement>('[data-world]');
  const overlay = q<HTMLElement>('[data-overlay]');
  const pick = q<HTMLSelectElement>('[data-device]');
  const pop = q<HTMLElement>('[data-pop]');
  const inW = q<HTMLInputElement>('[data-w]');
  const inH = q<HTMLInputElement>('[data-h]');

  const single = (): Device => s.id === 'custom'
    ? { id: 'custom', name: 'Custom', w: s.w, h: s.h, kind: 'desktop', dpr: 1 }
    : ALL.find((d) => d.id === s.id) ?? ALL[0];
  // Single mode is the one-device case of the same stage; its key stays put so changing device never reloads the game.
  const wanted = (): [string, Device][] => s.multi
    ? s.set.map((id) => [id, ALL.find((d) => d.id === id)!])
    : [['single', single()]];
  const isFill = () => !s.multi && single().kind === 'fill';
  // Rotate turns handhelds (and custom sizes); a desktop window stays landscape.
  const turns = (d: Device) => s.land && (d.kind !== 'desktop' || d.id === 'custom');
  const save = () => localStorage.setItem(KEY, JSON.stringify(s));

  function src() {
    return st?.url ? `${st.url}${st.url.includes('?') ? '&' : '?'}klin=${Date.now()}` : '';
  }

  function makeView(): View {
    const item = document.createElement('div');
    item.className = 'pl-item';
    item.innerHTML = `<div class="pl-dev">
        <div class="pl-chrome"><i></i><i></i><i></i><span class="mono">${esc(st?.url ?? '')}</span></div>
        <div class="pl-screen"><iframe title="Game" allow="autoplay; fullscreen; gamepad; accelerometer; gyroscope; clipboard-write"></iframe><div class="pl-shield"></div><div class="pl-loading"><span class="spin">${icon('loader', 22)}</span></div></div>
      </div>
      <div class="pl-label"><b></b><span class="mono"></span><button class="pl-x" title="Remove">${icon('x', 12)}</button></div>`;
    const frame = item.querySelector('iframe')!;
    const loading = item.querySelector<HTMLElement>('.pl-loading')!;
    frame.addEventListener('load', () => (loading.hidden = true));
    // A cross-origin game swallows every wheel and pinch over it. The shield takes them until a click hands the
    // pointer to that game; leaving the screen gives them back. Keys stay with the game either way.
    item.querySelector('.pl-shield')!.addEventListener('pointerdown', (e) => {
      if ((e as PointerEvent).button !== 0) return;
      item.classList.add('engaged');
      frame.focus();
    });
    return { item, dev: item.querySelector('.pl-dev')!, frame, loading, d: ALL[0], w: 0, h: 0, pad: [0, 0, 0, 0], ow: 0, oh: 0 };
  }

  function load(v: View, delay = 0) {
    v.loading.hidden = false;
    // Staggered so several copies don't all hit the dev server in the same instant.
    setTimeout(() => st?.live && (v.frame.src = src()), delay);
  }

  const drop = (v: View) => (v.frame.removeAttribute('src'), v.item.remove());
  // In the order they're laid out.
  const order = () => wanted().map(([k]) => views.get(k)!).filter(Boolean);

  // Adds and removes devices; ones that stay keep their running game. Items are never moved in the DOM:
  // moving an iframe reloads it.
  function sync() {
    // Switching mode hands the running game to the matching device instead of starting another.
    const one = views.get('single');
    if (s.multi && one) {
      views.delete('single');
      if (s.set.includes(s.id) && !views.has(s.id)) views.set(s.id, one);
      else drop(one);
    }
    if (!s.multi && !one && views.has(s.id)) {
      views.set('single', views.get(s.id)!);
      views.delete(s.id);
    }
    const want = wanted();
    const keys = new Set(want.map(([k]) => k));
    for (const [k, v] of [...views]) if (!keys.has(k)) (views.delete(k), drop(v));
    let n = 0;
    for (const [k, d] of want) {
      let v = views.get(k);
      if (!v) {
        v = makeView();
        views.set(k, v);
        world.append(v.item);
        if (st?.live) load(v, n++ * 150);
      }
      v.d = d;
      v.item.dataset.key = k;
    }
  }

  // Size and scale only: cheap enough to run on every resize and every gesture frame.
  function layout() {
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    if (!sw || !sh) return;
    const fill = isFill();
    stage.classList.toggle('fill', fill);
    for (const v of views.values()) {
      let w = fill ? sw : v.d.w;
      let h = fill ? sh : v.d.h;
      let pad = bezel(v.d, s.frame && !fill);
      if (turns(v.d) && !fill) {
        [w, h] = [h, w];
        if (v.d.kind !== 'desktop') pad = [pad[3], pad[0], pad[1], pad[2]];
      }
      Object.assign(v, { w, h, pad, ow: w + pad[1] + pad[3], oh: h + pad[0] + pad[2] });
    }
    const list = order();
    el.classList.toggle('pl-none', !list.length);
    if (!list.length) {
      q('[data-info]').innerHTML = '<b>No devices</b>';
      q('[data-buffer]').textContent = '';
      return;
    }
    if (fill) {
      world.style.cssText = '';
      list[0].item.style.cssText = '';
      list[0].dev.style.cssText = '';
    } else {
      // Rows, devices bottom-aligned on a shared floor per row, each row centred.
      // Labels are drawn at the fitted zoom's scale, so their room in the world depends on that zoom: settle it in two
      // passes. Spacing never follows the live zoom, so nothing drifts while zooming.
      let label = s.multi ? LABEL : 0;
      let rows = [[0]];
      let fitK = 1;
      for (let pass = 0; pass < (s.multi ? 2 : 1); pass++) {
        if (s.multi) rows = arrange(list, sw, sh, label);
        const w0 = Math.max(...rows.map((row) => row.reduce((a, i) => a + list[i].ow, 0) + GAP * (row.length - 1)));
        const h0 = rows.reduce((a, row) => a + Math.max(...row.map((i) => list[i].oh)) + label, 0) + GAP * (rows.length - 1);
        fitK = Math.min(1, (sw - 48) / w0, (sh - 48) / h0);
        if (s.multi) label = LABEL / fitK;
      }
      const W = Math.max(...rows.map((row) => row.reduce((a, i) => a + list[i].ow, 0) + GAP * (row.length - 1)));
      let y = 0;
      for (const row of rows) {
        const rh = Math.max(...row.map((i) => list[i].oh));
        let x = (W - (row.reduce((a, i) => a + list[i].ow, 0) + GAP * (row.length - 1))) / 2;
        for (const i of row) {
          const v = list[i];
          v.item.style.cssText = `left:${x}px;top:${y + rh - v.oh}px`;
          v.dev.style.cssText = `width:${v.ow}px;height:${v.oh}px;padding:${v.pad.map((p) => `${p}px`).join(' ')}`;
          x += v.ow + GAP;
        }
        y += rh + label + GAP;
      }
      const H = y - GAP;
      if (cam.fitted) {
        cam.k = Math.min(fitK, (sw - 48) / W, (sh - 48) / H);
        cam.x = (sw - W * cam.k) / 2;
        cam.y = (sh - H * cam.k) / 2;
      }
      world.style.cssText = `width:${W}px;height:${H}px;--k:${fitK};transform:translate(${cam.x}px,${cam.y}px) scale(${cam.k})`;
    }
    for (const v of list) {
      v.item.querySelector('.pl-label b')!.textContent = v.d.name;
      v.item.querySelector('.pl-label span')!.textContent = `${v.w} × ${v.h}`;
    }
    const v = list[0];
    if (!s.multi) {
      if (document.activeElement !== inW) inW.value = String(v.w);
      if (document.activeElement !== inH) inH.value = String(v.h);
    }
    q('[data-pz="fit"]').textContent = fill ? '100%' : `${cam.fitted ? 'Fit · ' : ''}${Math.round(cam.k * 100)}%`;
    q('[data-info]').innerHTML = s.multi
      ? `<b>${list.length} device${list.length === 1 ? '' : 's'}</b><span>${s.land ? 'Landscape' : 'Portrait'}</span>`
      : `<b>${esc(v.d.name)}</b><span>${v.w} × ${v.h}</span>${fill ? '' : `<span>${v.w > v.h ? 'Landscape' : 'Portrait'}</span>`}`;
    q('[data-buffer]').innerHTML = s.multi
      ? '<span>Each device runs its own copy of the game</span>'
      : `<span title="Device pixels the game renders at on this device">${Math.round(v.w * v.d.dpr)} × ${Math.round(v.h * v.d.dpr)} @${v.d.dpr}x</span>`;
  }

  // Everything that only changes with settings.
  function paint() {
    sync();
    const fill = isFill();
    el.classList.toggle('pl-is-multi', s.multi);
    el.classList.toggle('pl-free', fill);
    el.querySelectorAll<HTMLElement>('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', String((b.dataset.mode === 'multi') === s.multi)));
    pick.value = s.id;
    q('[data-pick-label]').textContent = `${s.set.length} device${s.set.length === 1 ? '' : 's'}`;
    pop.querySelectorAll<HTMLInputElement>('input').forEach((c) => {
      c.checked = s.set.includes(c.value);
      c.disabled = !c.checked && s.set.length >= MAX;
    });
    for (const v of views.values()) Object.assign(v.dev.dataset, { kind: v.d.kind, cut: v.d.cut ?? '', land: String(turns(v.d) && !fill), frame: String(s.frame && !fill) });
    q<HTMLButtonElement>('[data-rotate]').disabled = fill || (!s.multi && single().kind === 'desktop' && s.id !== 'custom');
    q<HTMLButtonElement>('[data-frame]').disabled = fill;
    q('[data-frame]').setAttribute('aria-pressed', String(s.frame));
    el.querySelectorAll<HTMLButtonElement>('[data-pz]').forEach((b) => (b.disabled = fill));
    inW.disabled = inH.disabled = fill;
    layout();
  }

  function paintStatus() {
    const pill = q('[data-status]');
    const state = !st ? 'wait' : !st.configured ? 'none' : st.live ? 'live' : st.starting ? 'busy' : st.failed ? 'bad' : 'off';
    pill.dataset.state = state;
    pill.querySelector('b')!.textContent = { wait: 'Checking', none: 'Not set up', live: 'Live', busy: 'Starting', bad: 'Failed', off: 'Stopped' }[state];
    q('[data-url]').textContent = st?.url ? st.url.replace(/^https?:\/\/|\/$/g, '') : '';
    el.querySelectorAll('.pl-chrome span').forEach((c) => (c.textContent = st?.url ?? ''));
    q<HTMLAnchorElement>('[data-open]').href = st?.url || '#';
    const power = q<HTMLButtonElement>('[data-power]');
    power.hidden = !st?.configured;
    power.disabled = busy;
    power.className = `btn pl-power ${st?.live || st?.starting ? 'btn-ghost' : 'btn-brand'}`;
    power.innerHTML = st?.live || st?.starting ? `${icon('stop', 13)}Stop` : `${icon('play', 13)}Run game`;
    q<HTMLButtonElement>('[data-reload]').disabled = !st?.live;
    q<HTMLButtonElement>('[data-full]').disabled = !st?.live;

    const cmd = st?.servers.map((x) => x.cmd).join(' · ') ?? '';
    const card = (ic: string, h: string, p: string, extra = '') => `<div class="pl-card">${ic}<h3>${h}</h3><p>${p}</p>${extra}</div>`;
    overlay.hidden = !!st?.live || !st;
    if (!st || st.live) return;
    overlay.innerHTML = !st.configured
      ? card(icon('gamepad', 28), 'No game server set', 'Add <code>dev.client</code> with <code>cmd</code> and <code>port</code> to the game’s <code>klin.json</code>, then reopen this tab.')
      : st.starting
        ? card(`<span class="spin">${icon('loader', 26)}</span>`, 'Starting the game…', `<code>${esc(cmd)}</code>`, st.log ? `<pre class="code">${esc(st.log.split('\n').slice(-6).join('\n'))}</pre>` : '')
        : st.failed
          ? card(icon('alert', 28), 'The game didn’t start', `<code>${esc(cmd)}</code>`, `${st.log ? `<pre class="code">${esc(st.log)}</pre>` : ''}<button class="btn btn-brand" data-power>${icon('refresh', 14)}Try again</button>`)
          : card(icon('gamepad', 28), 'The game isn’t running', `Klin runs <code>${esc(cmd)}</code> and shows it here, live.`, `<button class="btn btn-brand" data-power>${icon('play', 14)}Run game</button>`);
  }

  const loadAll = () => order().forEach((v, i) => load(v, i * 150));

  let timer = 0;
  async function poll() {
    clearTimeout(timer);
    // Hidden tab or page: don't probe ports for nobody.
    if (stage.clientWidth && !document.hidden) {
      try {
        st = await api('/api/play');
      } catch {
        st = null;
      }
      // A server that comes back (restart, crash) gets fresh pages; a live one is never touched.
      if (st?.live && !wasLive) loadAll();
      if (!st?.live && wasLive) views.forEach((v) => v.frame.removeAttribute('src'));
      wasLive = !!st?.live;
      paintStatus();
    }
    timer = window.setTimeout(poll, st?.starting || busy ? 1200 : 4000);
  }

  async function power() {
    if (busy || !st) return;
    busy = true;
    paintStatus();
    try {
      st = await api(st.live || st.starting ? '/api/play/stop' : '/api/play/start', {});
    } catch (e) {
      toast((e as Error).message, 'error');
    }
    busy = false;
    void poll();
  }

  // Same gestures as the Versions board and Kineto. Responsive mode has nothing to move.
  const pz = panZoom(stage, {
    zoomAt(sx, sy, f) {
      if (isFill()) return;
      const k = Math.min(4, Math.max(0.05, cam.k * f));
      cam.x = sx - ((sx - cam.x) * k) / cam.k;
      cam.y = sy - ((sy - cam.y) * k) / cam.k;
      cam.k = k;
      cam.fitted = false;
    },
    panBy(dx, dy) {
      if (isFill()) return;
      cam.x += dx;
      cam.y += dy;
      cam.fitted = false;
    },
  }, { onChange: layout, drag: (e) => !isFill() && !(e.target as HTMLElement).closest('.pl-screen, .pl-overlay, .pl-x') });
  const refit = () => ((cam.fitted = true), layout());
  const setZoom = (dir: '+' | '-' | 'fit') => (dir === 'fit' ? refit() : pz.zoomCenter(dir === '+' ? 1.25 : 1 / 1.25));
  stage.addEventListener('pointermove', () => el.querySelectorAll('.pl-item.engaged').forEach((i) => i.classList.remove('engaged')));

  const change = (f: () => void) => (f(), (cam.fitted = true), save(), paint());
  const togglePop = (open = pop.hidden) => {
    pop.hidden = !open;
    q('[data-pick]').setAttribute('aria-expanded', String(open));
  };
  el.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (!t.closest('.pl-pick')) togglePop(false);
    const z = t.closest<HTMLElement>('[data-pz]');
    if (z) return setZoom(z.dataset.pz as '+' | '-' | 'fit');
    const m = t.closest<HTMLElement>('[data-mode]');
    if (m) return change(() => (s.multi = m.dataset.mode === 'multi'));
    if (t.closest('[data-pick]')) return togglePop();
    const x = t.closest('.pl-x');
    if (x) return change(() => (s.set = s.set.filter((id) => id !== x.closest<HTMLElement>('.pl-item')!.dataset.key)));
    if (t.closest('[data-power]')) return void power();
    if (t.closest('[data-reload]')) return loadAll();
    if (t.closest('[data-full]')) {
      const target = s.multi ? stage : views.get('single')?.frame;
      return void target?.requestFullscreen?.().catch(() => {});
    }
    if (t.closest('[data-rotate]')) return change(() => (s.land = !s.land));
    if (t.closest('[data-frame]')) return change(() => (s.frame = !s.frame));
  });
  pop.addEventListener('change', (e) => {
    const c = e.target as HTMLInputElement;
    change(() => (s.set = c.checked ? [...s.set, c.value].slice(0, MAX) : s.set.filter((id) => id !== c.value)));
  });
  pick.addEventListener('change', () => change(() => ((s.id = pick.value), (s.land = false))));
  const custom = () => {
    const clamp = (v: string, d: number) => Math.max(200, Math.min(4096, Math.round(Number(v)) || d));
    change(() => (s = { ...s, id: 'custom', w: clamp(inW.value, s.w), h: clamp(inH.value, s.h), land: false }));
  };
  for (const i of [inW, inH]) {
    i.addEventListener('change', custom);
    i.addEventListener('keydown', (e) => e.key === 'Enter' && i.blur());
  }

  // Dockview hides a background tab rather than detaching it: coming back into view is a resize from zero.
  const ro = new ResizeObserver(() => {
    const was = shown;
    shown = stage.clientWidth > 0;
    if (shown && !was) void poll();
    layout();
  });
  ro.observe(stage);
  const wake = () => !document.hidden && void poll();
  document.addEventListener('visibilitychange', wake);
  // The Feel tab plays sequences in every device's copy of the game; a game with klin-feel.js answers back.
  const feelPlay = (e: Event) => new Set(views.values()).forEach((v) => v.frame.contentWindow?.postMessage({ klinFeel: (e as CustomEvent).detail }, '*'));
  const feelAck = (e: MessageEvent) => e.data?.klinFeelAck && [...views.values()].some((v) => v.frame.contentWindow === e.source) && window.dispatchEvent(new CustomEvent('klin:feel-ack'));
  window.addEventListener('klin:feel-play', feelPlay);
  window.addEventListener('message', feelAck);
  paint();
  paintStatus();
  void poll();
  return {
    show: () => void poll(),
    dispose: () => {
      clearTimeout(timer);
      pz.dispose();
      ro.disconnect();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('klin:feel-play', feelPlay);
      window.removeEventListener('message', feelAck);
      views.forEach((v) => v.frame.removeAttribute('src'));
    },
  };
}
