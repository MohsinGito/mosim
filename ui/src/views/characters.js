import { api, esc, icon, md, toast } from '../ui.js';
import { openDrawer, stepChip } from './agent.js';
import { createPlayer, forget } from './player.js';
import { openWizard } from './character-new.js';
import { animateCard, bindAsk, reviseCard } from './character-ask.js';

const STEPS = [['brief', 'Brief'], ['art', 'Art'], ['rig', 'Rig'], ['animate', 'Animate'], ['review', 'Review'], ['ship', 'Ship']];
const s = { list: [], filter: 'all', q: '', name: null, detail: null, player: null, anim: null, mode: 'live', editor: null };
let root;
let timer = 0;

export function mount(el) {
  root = el;
  el.addEventListener('click', onClick);
  bindAsk(el, () => s.name, started);
  el.addEventListener('input', (e) => {
    if (e.target.matches('[data-q]')) (s.q = e.target.value.toLowerCase()), drawGrid();
  });
}

export function show(el, [name]) {
  clearTimeout(timer);
  s.name = name ?? null;
  s.player?.stop();
  s.player = null;
  s.anim = null;
  s.mode = 'live';
  s.name ? openDetail() : openList();
}

// ---- List

async function openList() {
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Characters</h1><p>Brief, art, rig, animate and ship with Kineto. Sources live in <code>art-source/anim</code>, the game loads <code>public/assets/anim</code>.</p></div>
      <span class="spacer"></span>
      <button class="btn" data-act="editor">${icon('bone', 14)}Open editor</button>
      <button class="btn btn-brand" data-act="new">${icon('plus', 14)}New character</button></div>
    <div class="row wrap toolbar">
      <div class="picks" data-filter>${[['all', 'All'], ['work', 'In progress'], ['shipped', 'In the game']].map(([v, l]) => `<button class="pick" data-v="${v}" aria-pressed="${s.filter === v}">${l}</button>`).join('')}</div>
      <span class="spacer"></span>
      <input class="input search" data-q placeholder="Search characters" aria-label="Search characters" value="${esc(s.q)}">
    </div>
    <div class="char-grid" data-grid><div class="empty">${icon('loader', 22, 'spin')}<div>Loading…</div></div></div>
  </div>`;
  await refreshList();
}

async function refreshList() {
  try {
    s.list = await api('/api/characters');
  } catch (e) {
    return toast(e.message, 'error');
  }
  drawGrid();
  if (s.list.some((c) => c.job)) timer = setTimeout(() => !s.name && document.body.dataset.view === 'characters' && refreshList(), 5000);
}

const progress = (c) => STEPS.map(([k]) => `<i class="seg-${c.steps[k] === 'done' ? 'done' : c.steps[k] === 'skip' ? 'skip' : 'todo'}"></i>`).join('');

function drawGrid() {
  const grid = root.querySelector('[data-grid]');
  if (!grid) return;
  const list = s.list.filter((c) => (s.filter === 'all' || (s.filter === 'shipped' ? c.shipped : !c.shipped || c.job)) && (!s.q || c.name.includes(s.q)));
  if (!list.length) {
    grid.innerHTML = `<div class="empty">${icon('ghost', 28)}<div>${s.list.length ? 'No match' : 'No characters yet'}</div><p>Start one with New character. Klin writes the brief, Codex draws the parts, Kineto rigs and animates.</p></div>`;
    return;
  }
  grid.innerHTML = list.map((c) => `
    <a class="char-card" href="#/characters/${c.name}" data-card="${c.name}">
      <div class="char-stage">${c.playable ? `<canvas data-thumb="${c.name}" aria-hidden="true"></canvas>` : c.reference ? `<img src="${c.reference}" alt="">` : `<div class="char-ph">${icon('ghost', 30)}</div>`}
        ${c.job ? `<span class="char-live">${icon('loader', 11, 'spin')}Working</span>` : ''}</div>
      <div class="char-meta">
        <div class="row"><b class="grow clip">${esc(c.name.replaceAll('_', ' '))}</b><span class="chip ${c.shipped ? 'chip-done' : 'chip-wait'}">${c.shipped ? 'In game' : 'Draft'}</span></div>
        <div class="row small faint"><span>${c.anims.length} animation${c.anims.length === 1 ? '' : 's'}</span>${c.skins.length > 1 ? `<span>· ${c.skins.length - 1} skins</span>` : ''}<span class="spacer"></span><span class="stg-segs">${progress(c)}</span></div>
        ${c.job ? `<div class="small clip char-job">${esc(c.job.last || c.job.title)}</div>` : ''}
      </div>
    </a>`).join('');
  thumbs(grid);
}

// Thumbnails draw one still frame when scrolled into view and play while hovered.
function thumbs(grid) {
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      io.unobserve(e.target);
      const cv = e.target;
      createPlayer(cv, cv.dataset.thumb, { autoplay: false, pad: 0.08 })
        .then((p) => {
          const card = cv.closest('.char-card');
          card.addEventListener('mouseenter', () => p.start());
          card.addEventListener('mouseleave', () => p.stop());
          card.addEventListener('focus', () => p.start());
          card.addEventListener('blur', () => p.stop());
        })
        .catch(() => cv.replaceWith(Object.assign(document.createElement('div'), { className: 'char-ph', innerHTML: icon('alert', 24) })));
    }
  }, { rootMargin: '200px' });
  grid.querySelectorAll('[data-thumb]').forEach((c) => io.observe(c));
}

// ---- Detail

async function openDetail() {
  root.innerHTML = `<div class="page"><div class="empty">${icon('loader', 22, 'spin')}<div>Loading ${esc(s.name)}…</div></div></div>`;
  await refreshDetail(true);
}

async function refreshDetail(first = false) {
  const name = s.name;
  let d;
  try {
    d = await api(`/api/character?c=${encodeURIComponent(name)}`);
  } catch (e) {
    root.innerHTML = `<div class="page"><div class="empty">${icon('alert', 26)}<div>${esc(e.message)}</div><a class="btn" href="#/characters">Back</a></div></div>`;
    return;
  }
  if (s.name !== name) return;
  const changed = !s.detail || s.detail.name !== d.name || s.detail.anims.map((a) => a.name + a.exported).join() !== d.anims.map((a) => a.name + a.exported).join();
  s.detail = d;
  if (first || changed) drawDetail();
  else drawSide();
  if (d.job || d.jobs.some((j) => j.step === 'running')) timer = setTimeout(() => s.name === name && refreshDetail(), 4000);
}

function drawDetail() {
  const d = s.detail;
  root.innerHTML = `<div class="page page-wide">
    <div class="crumbs"><a href="#/characters">Characters</a>${icon('right', 12)}<span>${esc(d.name)}</span></div>
    <div class="page-head"><div><h1>${esc(d.name.replaceAll('_', ' '))}</h1><p class="mono small">${esc(d.dir)}</p></div>
      <span class="spacer"></span>
      ${d.source ? `<button class="btn" data-act="ship" ${d.playable ? '' : 'disabled'}>${icon('ship', 14)}Ship to game</button>` : ''}
      <button class="btn" data-act="editor">${icon('external', 14)}Open in editor</button></div>
    <ol class="flow">${STEPS.map(([k, l], i) => `<li class="flow-${d.steps[k]}"><span class="flow-dot">${d.steps[k] === 'done' ? icon('check', 12) : i + 1}</span><span>${l}</span></li>`).join('')}</ol>
    <div class="char-detail">
      <div class="char-main">
        <div class="viewer card">
          <div class="viewer-tabs" role="tablist">
            <button role="tab" data-mode="live" aria-selected="${s.mode === 'live'}">${icon('play', 13)}Live preview</button>
            <button role="tab" data-mode="editor" aria-selected="${s.mode === 'editor'}">${icon('bone', 13)}Editor</button>
            <span class="spacer"></span><span class="faint small" data-now></span>
          </div>
          <div class="viewer-stage" data-stage>${d.playable ? '<canvas data-player aria-label="Character preview"></canvas>' : `<div class="empty">${d.reference ? `<img class="ref-img" src="${d.reference}" alt="Concept">` : icon('ghost', 32)}<div>Not rigged yet</div><p>The preview plays once Kineto exports this character.</p></div>`}</div>
          <div class="viewer-bar" data-bar ${d.playable ? '' : 'hidden'}>
            <button class="icon-btn" data-act="toggle" aria-label="Play or pause">${icon('pause', 16)}</button>
            <input type="range" class="scrub" data-scrub min="0" max="1000" value="0" aria-label="Timeline">
            <span class="mono small faint" data-time>0.00s</span>
            <div class="picks sm" data-speed>${[0.25, 0.5, 1].map((v) => `<button class="pick" data-v="${v}" aria-pressed="${v === 1}">${v}×</button>`).join('')}</div>
            <label class="switch"><input type="checkbox" data-loop checked>Loop</label>
            ${d.skins.length > 1 ? `<label class="select-wrap sm"><span class="sr-only">Skin</span><select data-skin>${d.skins.map((x) => `<option>${esc(x)}</option>`).join('')}</select></label>` : ''}
          </div>
        </div>
        <div data-review></div>
        <div class="two-col">
          <div class="card card-pad"><div class="section-h tight"><h2>Brief</h2></div><div class="md small">${d.brief ? md(d.brief) : '<span class="faint">No brief: this character came in before Klin.</span>'}</div></div>
          <div class="card card-pad"><div class="section-h tight"><h2>Plan</h2></div><div class="md small">${d.plan ? md(d.plan) : '<span class="faint">The agent writes the plan when it starts.</span>'}</div></div>
        </div>
      </div>
      <aside class="char-side" data-side></aside>
    </div>
  </div>`;
  bindViewer();
  drawSide();
}

function drawSide() {
  const d = s.detail;
  const side = root.querySelector('[data-side]');
  if (!side) return;
  const running = d.jobs.find((j) => j.step === 'running');
  side.innerHTML = `
    ${d.jobs.length ? `<div class="card side-card"><div class="section-h tight"><h2>Agents</h2></div>${d.jobs.slice(0, 5).map((j) => `<button class="job-row" data-job="${j.id}"><span class="grow"><b class="clip">${esc(j.title)}</b><em class="clip">${esc(j.step === 'running' ? j.last ?? '' : j.result?.split('\n')[0] ?? j.note ?? '')}</em></span>${stepChip(j.step)}</button>`).join('')}</div>` : ''}
    <div class="card side-card"><div class="section-h tight"><h2>Animations</h2><span class="spacer"></span><span class="faint small">${d.anims.length}</span></div>
      <div class="anim-list">${d.anims.map((a) => `<button class="anim-row" data-anim="${a.name}" aria-pressed="${a.name === s.anim}" ${a.exported ? '' : 'disabled title="Not exported yet"'}>
        ${icon(a.name === s.anim ? 'play' : 'film', 14)}<span class="grow clip">${esc(a.name)}</span>${a.gif ? `<span class="chip">gif</span>` : ''}${a.spec ? '<span class="chip">spec</span>' : ''}</button>`).join('') || '<div class="faint small pad">None yet</div>'}</div>
    </div>
    ${s.anim ? reviseCard(s.anim, !!running) : ''}
    ${animateCard(d, !!running)}`;
}

function bindViewer() {
  const cv = root.querySelector('[data-player]');
  if (!cv || s.mode !== 'live') return;
  createPlayer(cv, s.name, { anim: s.anim }).then((p) => {
    if (!cv.isConnected) return p.stop();
    s.player = p;
    p.ghost = true;
    s.anim = p.anim;
    drawSide();
    const scrub = root.querySelector('[data-scrub]');
    const time = root.querySelector('[data-time]');
    p.onFrame = (f) => {
      if (!f || !f.duration) return;
      const t = p.loop ? f.time % f.duration : Math.min(f.time, f.duration);
      if (document.activeElement !== scrub) scrub.value = String(Math.round((t / f.duration) * 1000));
      time.textContent = `${t.toFixed(2)} / ${f.duration.toFixed(2)}s`;
    };
    scrub.oninput = () => {
      const a = p.actor.character.data.findAnimation(p.anim);
      p.seek(((a?.duration ?? 0) * Number(scrub.value)) / 1000);
      root.querySelector('[data-act="toggle"]').innerHTML = icon('play', 16);
    };
    root.querySelector('[data-speed]').onclick = (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      p.speed = Number(b.dataset.v);
      b.parentElement.querySelectorAll('[data-v]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    };
    root.querySelector('[data-loop]').onchange = (e) => p.play(p.anim, e.target.checked);
    const skin = root.querySelector('[data-skin]');
    if (skin) skin.onchange = () => p.skin(skin.value);
  }).catch((e) => {
    root.querySelector('[data-stage]').innerHTML = `<div class="empty">${icon('alert', 26)}<div>Can't play this export</div><p>${esc(e.message)}</p></div>`;
  });
}

async function setMode(mode) {
  s.mode = mode;
  root.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === mode)));
  const stage = root.querySelector('[data-stage]');
  root.querySelector('[data-bar]').hidden = mode !== 'live' || !s.detail.playable;
  s.player?.stop();
  if (mode === 'live') {
    stage.innerHTML = '<canvas data-player aria-label="Character preview"></canvas>';
    return bindViewer();
  }
  window.klin.openEditor(s.name);
  setMode('live');
}

function playAnim(name) {
  s.anim = name;
  if (s.mode !== 'live') setMode('live');
  s.player?.play(name, root.querySelector('[data-loop]')?.checked ?? true);
  s.player && (s.player.playing = true);
  const t = root.querySelector('[data-act="toggle"]');
  if (t) t.innerHTML = icon('pause', 16);
  drawSide();
  const a = s.detail.anims.find((x) => x.name === name);
  root.querySelector('[data-review]').innerHTML = a?.gif || a?.sheet
    ? `<div class="card card-pad review-strip"><div class="section-h tight"><h2>Review · ${esc(name)}</h2></div><div class="row wrap">${a.gif ? `<img src="${a.gif}" alt="${esc(name)} gif">` : ''}${a.sheet ? `<img class="sheet-img" src="${a.sheet}" alt="${esc(name)} sheet">` : ''}</div></div>`
    : '';
}

async function onClick(e) {
  const t = e.target;
  if (t.closest('[data-filter] [data-v]')) {
    s.filter = t.closest('[data-v]').dataset.v;
    root.querySelectorAll('[data-filter] [data-v]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === s.filter)));
    return drawGrid();
  }
  const mode = t.closest('[data-mode]');
  if (mode) return setMode(mode.dataset.mode);
  const anim = t.closest('[data-anim]');
  if (anim) return playAnim(anim.dataset.anim);
  const job = t.closest('[data-job]');
  if (job) return openDrawer(job.dataset.job);
  const act = t.closest('[data-act]')?.dataset.act;
  if (!act) return;
  if (act === 'new') return openWizard((j, name) => ((location.hash = `#/characters/${name}`), openDrawer(j.id)));
  if (act === 'toggle' && s.player) {
    s.player.playing = !s.player.playing;
    t.closest('[data-act]').innerHTML = icon(s.player.playing ? 'pause' : 'play', 16);
  }
  if (act === 'editor') {
    window.klin.openEditor(s.name);
  }
  if (act === 'ship') {
    try {
      await api('/api/characters/ship', { name: s.name });
      toast(`Shipped ${s.name} into the game`);
      forget(s.name);
      refreshDetail(true);
    } catch (err) {
      toast(err.message, 'error');
    }
  }
}

// After a job starts from the side cards.
export function started(job) {
  openDrawer(job.id);
  refreshDetail();
}
