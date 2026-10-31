import { phaseCost, usd } from './cost.js';
import { planNode, planView, startPlan } from './plan.js';
import { qaNode, qaView, runQa, testerNode } from './qa.js';
import { $, api, artUrl, confirmBox, esc, icon, store, title, toast } from '../ui.js';

const COL = 330;
const TOP = 60;
const HEAD = 34;
const X0 = 40;
const W = { plan: 290, phase: 290, art: 290, qa: 300, tester: 300, release: 230 };

const LABEL = { done: 'Done', active: 'Running', wait: 'Paused', failed: 'Failed', todo: 'To do', skip: 'None', ready: 'Ready', locked: 'Locked' };

function artState(art) {
  if (!art.length) return 'skip';
  const all = art.flatMap((a) => [a, ...a.redos.map((r) => r.art)]);
  if (all.some((a) => a.status === 'generating' || a.status === 'queued')) return 'active';
  if (art.some((a) => a.status === 'failed')) return 'failed';
  return 'done';
}

// Each phase runs build (session, art inside) → gate → done; the runner's live.json says which is moving.
export function phaseView(p, d) {
  const live = d.runner?.live;
  const here = !!d.runner && live?.phase === p.n;
  const art = artState(p.art);
  // The runner saves state.json after the first step, so a live phase can still read "todo".
  if (here && p.step === 'todo') p = { ...p, step: 'phase' };
  const v = { here, build: 'todo', art: p.step === 'todo' ? (p.art.length ? 'todo' : 'skip') : art, gate: 'todo', status: 'todo', gateLabel: 'Gate' };
  if (p.step === 'phase') {
    v.build = here ? 'active' : p.session ? 'wait' : 'todo';
    v.status = here ? 'active' : 'wait';
  } else if (p.step !== 'todo') {
    v.build = 'done';
  }
  if (p.step === 'gate') {
    v.gate = here ? 'active' : 'wait';
    v.status = here ? 'active' : 'wait';
    if (here && live?.step === 'fix') v.gateLabel = 'Fixing';
  }
  if (p.step === 'failed') v.gate = v.status = 'failed';
  if (p.step === 'done') v.gate = v.status = 'done';
  if (p.step === 'done' && art === 'active') v.status = 'active';
  return v;
}

function action(p, v, d) {
  if (v.here) return null;
  if (p.step === 'todo') return { act: 'run', label: 'Run', icon: 'play' };
  if (p.step === 'phase') return { act: 'run', label: p.session ? 'Continue' : 'Run', icon: 'play' };
  if (p.step === 'gate') return { act: 'run', label: 'Run gate', icon: 'shield' };
  if (p.step === 'failed') return { act: 'run', label: 'Retry gate', icon: 'refresh' };
  return { act: 'gate', label: 'Re-run gate', icon: 'shield' };
}

const tstep = (name, state, ic, step) => `<button class="tstep t-${state}" data-step="${step}" title="${name}: ${LABEL[state] ?? state}. Click for cost">${icon(ic, 12)}<span>${name}</span></button>`;

function phaseHtml(p, d) {
  const v = phaseView(p, d);
  const s = p.sessions;
  const turns = s.reduce((a, x) => a + x.turns, 0);
  const tools = s.reduce((a, x) => a + x.tools, 0);
  const errors = s.reduce((a, x) => a + x.errors, 0);
  const a = action(p, v, d);
  const live = v.here ? d.runner.live : null;
  return {
    cls: `node node-phase s-${v.status}${store.selected === p.n ? ' sel' : ''}`,
    html: `
    <span class="port port-in"></span><span class="port port-out"></span>
    <div class="node-head">
      <span class="node-icon">${icon(v.status === 'done' ? 'check' : v.status === 'failed' ? 'alert' : 'layers', 15)}</span>
      <div class="node-titles"><div class="eyebrow">Stage 2 · Phase ${p.n}</div><div class="node-title">${esc(title(p.name))}</div></div>
      <span class="chip chip-${v.status}">${v.status === 'active' ? icon('loader', 11, 'spin') : ''}${LABEL[v.status]}</span>
    </div>
    ${s.length ? `<button class="node-cost" data-step="all" title="Phase cost">${icon('coins', 12)}<span class="mono">${usd(phaseCost(p))}</span></button>` : ''}
    <div class="track">${tstep('Build', v.build, 'code', 'build')}${tstep('Art', v.art, 'sparkles', 'art')}${tstep(v.gateLabel, v.gate, 'shield', 'gate')}</div>
    ${s.length ? `<div class="node-meta"><span>${s.length} session${s.length > 1 ? 's' : ''}</span><span>${turns} turns</span><span>${tools} tools</span>${errors ? `<span class="warn">${errors} errors</span>` : ''}</div>` : `<div class="node-meta faint">No agent has run yet</div>`}
    ${live ? `<div class="node-live">${icon('bot', 13)}<span>${esc(live.last || live.step)}</span></div>` : ''}
    ${p.note ? `<div class="node-note">${icon('alert', 13)}<span>${esc(p.note)}</span></div>` : ''}
    <div class="node-foot">
      <button class="mini" data-act="chat" data-n="${p.n}">${icon('chat', 13)}Agent</button>
      ${a ? `<button class="mini mini-go" data-act="${a.act}" data-n="${p.n}" ${d.runner || d.agentBusy ? 'disabled' : ''}>${icon(a.icon, 13)}${a.label}</button>` : ''}
    </div>`,
  };
}

function artHtml(p, a) {
  const imgs = a.images;
  const shown = imgs.filter((i) => i.path).slice(0, 4);
  const approved = imgs.filter((i) => i.review?.status === 'approved').length;
  const changes = imgs.filter((i) => ['changes', 'redoing'].includes(i.review?.status)).length;
  const toReview = imgs.filter((i) => i.path && !i.review).length;
  const st = { done: 'done', warning: 'done', generating: 'active', queued: 'wait', failed: 'failed' }[a.status];
  const redoing = a.redos.some((r) => ['generating', 'queued'].includes(r.art.status));
  return {
    cls: `node node-art s-${st}`,
    html: `
    <span class="port port-top"></span>
    <div class="node-head">
      <span class="node-icon">${icon('image', 15)}</span>
      <div class="node-titles"><div class="eyebrow mono">${esc(a.slug)}</div><div class="node-title">${esc(a.title)}</div></div>
      <span class="chip chip-${st}">${st === 'active' ? icon('loader', 11, 'spin') : ''}${a.status === 'generating' ? 'Generating' : title(a.status)}</span>
    </div>
    <div class="mosaic">${shown.map((i) => `<div class="mthumb"><img src="${artUrl(a.slug, i.path, a.ended ?? '')}" alt="" loading="lazy"/></div>`).join('')}${
      shown.length < 4 ? Array.from({ length: 4 - shown.length }, () => `<div class="mthumb blank">${a.status === 'generating' ? icon('loader', 14, 'spin') : ''}</div>`).join('') : ''
    }</div>
    <div class="node-meta"><span>${imgs.length} images</span>${toReview ? `<span class="info">${toReview} to review</span>` : ''}${approved ? `<span class="ok">${approved} approved</span>` : ''}${changes ? `<span class="warn">${changes} changes</span>` : ''}${redoing ? `<span class="info">${icon('loader', 11, 'spin')} redo</span>` : ''}</div>`,
  };
}

let els = new Map();
let view = { x: 0, y: 0, k: 1 };
let fitted = '';

function put(key, { cls, html }, x, y, w) {
  let el = els.get(key);
  if (!el) {
    el = document.createElement('div');
    el.dataset.key = key;
    $('#nodes').append(el);
    els.set(key, el);
  }
  if (el.className !== cls) el.className = cls;
  if (el._html !== html) {
    el.innerHTML = html;
    el._html = html;
  }
  el.style.cssText = `left:${x}px;top:${y}px;width:${w}px`;
  el._seen = true;
  return el;
}

const edge = (x1, y1, x2, y2, cls) => {
  const dx = Math.max(40, Math.abs(x2 - x1) / 2);
  const dy = Math.max(30, Math.abs(y2 - y1) / 2);
  const d = y1 === y2 ? `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}` : `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`;
  return `<path class="edge ${cls}" d="${d}"/>`;
};

const cls = (st) => (st === 'done' ? 'e-done' : st === 'active' ? 'e-active' : st === 'failed' ? 'e-failed' : 'e-todo');
// An edge lights up once the node it leaves is done, and flows while the next one runs.
const link = (from, to) => cls(from === 'done' ? (to === 'active' ? 'active' : 'done') : 'todo');

function releaseHtml(d, st) {
  const label = { done: 'Ready', wait: 'After QA', todo: 'Locked' }[st];
  const sub = st === 'done' ? 'Every phase built and QA done. You release on Jest and native.' : st === 'wait' ? 'Built. Run QA before you release.' : 'Unlocks when every phase is built.';
  return {
    cls: `node node-release s-${st}`,
    html: `<span class="port port-in"></span><div class="node-head"><span class="node-icon">${icon('rocket', 15)}</span><div class="node-titles"><div class="eyebrow">Stage 4 · Release</div><div class="node-title">Release</div></div><span class="chip chip-${st}">${label}</span></div>
      <div class="node-meta faint">${sub} Klin never releases.</div>
      ${d.release ? `<div class="node-foot"><button class="mini mini-go" data-act="release">${icon('file', 13)}Release steps</button></div>` : ''}`,
  };
}

export function releaseState(d) {
  const built = d.phases.length > 0 && d.phases.every((p) => p.step === 'done');
  return !built ? 'todo' : d.qa.step === 'done' || d.qa.step === 'review' ? 'done' : 'wait';
}

export function renderCanvas() {
  const d = store.data;
  if (!d) return;
  els.forEach((el) => (el._seen = false));
  const ps = d.phases;
  const plan = put('plan', planNode(d), X0, TOP, W.plan);
  const px = X0 + W.plan + 60;
  const phaseEls = ps.map((p, i) => put(`p${p.n}`, phaseHtml(p, d), px + i * COL, TOP, W.phase));
  if (!ps.length)
    phaseEls.push(put('empty', {
      cls: 'node node-empty s-todo',
      html: `<span class="port port-in"></span><span class="port port-out"></span><div class="node-head"><span class="node-icon">${icon('layers', 15)}</span><div class="node-titles"><div class="eyebrow">Stage 2 · Build</div><div class="node-title">Phases</div></div></div><div class="node-meta faint">Phases show up here once the plan is written.</div>`,
    }, px, TOP, W.phase));
  const qx = px + Math.max(1, ps.length) * COL;
  const qaEl = put('qa', qaNode(d), qx, TOP, W.qa);
  const rx = qx + W.qa + 60;
  const rel = releaseState(d);
  put('release', releaseHtml(d, rel), rx, TOP, W.release);

  const rowBottom = TOP + Math.max(...phaseEls.map((e) => e.offsetHeight), plan.offsetHeight, qaEl.offsetHeight);
  const views = ps.map((p) => phaseView(p, d));
  const pv = planView(d).status;
  const qv = qaView(d).status;
  let paths = edge(X0 + W.plan, TOP + HEAD, px, TOP + HEAD, link(pv, views[0]?.status));
  ps.forEach((p, i) => {
    const x = px + i * COL;
    const to = i + 1 < ps.length ? px + (i + 1) * COL : qx;
    paths += edge(x + W.phase, TOP + HEAD, to, TOP + HEAD, link(views[i].status, i + 1 < ps.length ? views[i + 1].status : qv));
    let y = rowBottom + 60;
    let fromY = TOP + phaseEls[i].offsetHeight;
    for (const a of p.art) {
      const el = put(`a${p.n}:${a.slug}`, artHtml(p, a), x, y, W.art);
      const st = a.status === 'generating' ? 'active' : a.status === 'failed' ? 'failed' : 'done';
      paths += edge(x + W.phase / 2, fromY, x + W.art / 2, y, `${cls(st)} e-art`);
      fromY = y + el.offsetHeight;
      y = fromY + 28;
    }
  });
  if (!ps.length) paths += edge(px + W.phase, TOP + HEAD, qx, TOP + HEAD, 'e-todo');
  paths += edge(qx + W.qa, TOP + HEAD, rx, TOP + HEAD, link(qv, rel === 'done' ? 'done' : 'todo'));
  let y = rowBottom + 60;
  let fromY = TOP + qaEl.offsetHeight;
  for (const key of ['ui', 'code', 'crash', 'lead']) {
    const node = testerNode(d, key);
    const el = put(`t:${key}`, node, qx, y, W.tester);
    const st = node.cls.match(/s-(\w+)/)[1];
    paths += edge(qx + W.qa / 2, fromY, qx + W.tester / 2, y, `${cls(st)} e-art`);
    fromY = y + el.offsetHeight;
    y = fromY + 24;
  }
  els.forEach((el, k) => {
    if (!el._seen) {
      el.remove();
      els.delete(k);
    }
  });
  $('#edges').innerHTML = paths;
  if (fitted !== d.version) {
    fitted = d.version;
    focus(els.get(/^\d+$/.test(store.selected) ? `p${store.selected}` : store.selected));
  }
}

export const focusKey = (key) => focus(els.get(/^\d+$/.test(key) ? `p${key}` : key));

function apply() {
  $('#world').style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.k})`;
  $('#zoom-label').textContent = `${Math.round(view.k * 100)}%`;
}

function zoomAt(f, cx, cy) {
  const k = Math.min(1.6, Math.max(0.15, view.k * f));
  view.x = cx - ((cx - view.x) * k) / view.k;
  view.y = cy - ((cy - view.y) * k) / view.k;
  view.k = k;
  apply();
}

// Opens readable on the selected phase; Fit shows the whole graph.
function focus(el) {
  if (!el) return fit();
  const vp = $('#viewport').getBoundingClientRect();
  const k = Math.min(1, Math.max(0.6, (vp.height - 140) / 640));
  view = { k, x: vp.width / 2 - (el.offsetLeft + el.offsetWidth / 2) * k, y: 70 - TOP * k };
  apply();
}

export function fit() {
  const vp = $('#viewport').getBoundingClientRect();
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  els.forEach((el) => {
    x0 = Math.min(x0, el.offsetLeft);
    y0 = Math.min(y0, el.offsetTop);
    x1 = Math.max(x1, el.offsetLeft + el.offsetWidth);
    y1 = Math.max(y1, el.offsetTop + el.offsetHeight);
  });
  if (!isFinite(x0)) return;
  const pad = 48;
  const k = Math.min(1, Math.max(0.15, Math.min((vp.width - pad * 2) / (x1 - x0), (vp.height - pad * 2) / (y1 - y0))));
  view = { k, x: pad - x0 * k + Math.max(0, (vp.width - pad * 2 - (x1 - x0) * k) / 2), y: pad - y0 * k };
  apply();
}

async function runPhase(n, gateFirst) {
  const d = store.data;
  const ok = await confirmBox(
    gateFirst ? `Re-run the gate for phase ${n}?` : `Run phase ${n}?`,
    gateFirst ? 'Typecheck, tests and build run again. One fix session starts if they fail.' : 'A build agent starts on this phase. You can stop it at any time and continue later.',
    gateFirst ? 'Re-run gate' : 'Run phase',
  );
  if (!ok) return;
  try {
    if (gateFirst) await api('/api/step', { v: d.version, n, step: 'gate' });
    await api('/api/run', { v: d.version, stage: 'build', mode: 'phase', phase: n, ...store.runOpts });
    toast(`Phase ${n} started`);
    store.refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

export function initCanvas() {
  const vp = $('#viewport');
  let drag = null;
  vp.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.node')) return;
    drag = { x: e.clientX - view.x, y: e.clientY - view.y };
    vp.setPointerCapture(e.pointerId);
    vp.classList.add('dragging');
  });
  vp.addEventListener('pointermove', (e) => {
    if (!drag) return;
    view.x = e.clientX - drag.x;
    view.y = e.clientY - drag.y;
    apply();
  });
  vp.addEventListener('pointerup', () => {
    drag = null;
    vp.classList.remove('dragging');
  });
  vp.addEventListener('wheel', (e) => {
    e.preventDefault();
    const r = vp.getBoundingClientRect();
    if (e.ctrlKey || e.metaKey) zoomAt(Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top);
    else {
      view.x -= e.deltaX;
      view.y -= e.deltaY;
      apply();
    }
  }, { passive: false });
  document.querySelectorAll('[data-zoom]').forEach((b) => {
    const z = b.dataset.zoom;
    b.innerHTML = icon(z === 'in' ? 'zoomIn' : z === 'out' ? 'zoomOut' : 'fit', 16);
    b.onclick = () => {
      const r = vp.getBoundingClientRect();
      if (z === 'fit') fit();
      else zoomAt(z === 'in' ? 1.2 : 1 / 1.2, r.width / 2, r.height / 2);
    };
  });
  $('#nodes').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const node = e.target.closest('.node');
    if (!node) return;
    const key = node.dataset.key;
    const n = key.match(/^[pa](\d+)/)?.[1];
    if (n) store.selected = n;
    if (key === 'plan' || key === 'qa') store.selected = key;
    if (key.startsWith('t:')) {
      store.selected = 'qa';
      const lens = key.slice(2);
      const s = lens === 'lead' ? store.data.qa.sessions.filter((x) => x.kind === 'lead').at(-1) : store.data.qa.sessions.filter((x) => x.kind === 'qa' && x.phase === lens).at(-1);
      if (s) store.chatPick = s.id;
      store.tab = 'chat';
    }
    if (key.startsWith('a')) {
      store.artFocus = key.split(':')[1];
      store.tab = 'art';
    }
    const step = e.target.closest('[data-step]')?.dataset.step;
    if (step) {
      store.tab = 'cost';
      store.costFocus = step === 'all' ? null : step;
    }
    if (btn) {
      const act = btn.dataset.act;
      if (act === 'chat') store.tab = 'chat';
      if (act === 'run') runPhase(btn.dataset.n, false);
      if (act === 'gate') runPhase(btn.dataset.n, true);
      if (act === 'plan-open') store.openLog({ plan: `${store.data.plansDir}/${store.data.version}/README.md` });
      if (act === 'plan') startPlan();
      if (act === 'answer') store.tab = 'plan';
      if (act === 'qa-run') runQa();
      if (act === 'qa-tab') store.tab = 'qa';
      if (act === 'qa-doc') store.openLog({ plan: store.data.qa.doc });
      if (act === 'release') store.openLog({ name: 'release.md' });
    }
    store.emit();
  });
}
