import { mountEditor } from '../../../modules/kineto/editor/src/mount';
import { openAnimation } from '../../../modules/kineto/editor/src/panels/inspector/animation';
import { api, esc, icon, md, toast } from '../ui.js';
import { openDrawer, stepChip } from './agent.js';
import { askBox } from './character-ask.js';
import { openWizard } from './character-new.js';
import { createPlayer, forget } from './player.js';

const STEPS = [['brief', 'Brief'], ['art', 'Art'], ['rig', 'Rig'], ['animate', 'Animate'], ['review', 'Review'], ['ship', 'Ship']];
// One Kineto editor per page: the open character's studio.
const s = { list: [], filter: 'all', q: '', name: null, detail: null, editor: null, ask: null, mounting: 0, running: null };
let root;
let timer = 0;

const pretty = (n) => String(n ?? '').replaceAll('_', ' ');

export function mount(el) {
  root = el;
  el.addEventListener('click', onClick);
  el.addEventListener('input', (e) => {
    if (e.target.matches('[data-q]')) (s.q = e.target.value.toLowerCase()), drawGrid();
  });
}

// #/characters, #/characters/<name>, #/characters/<name>/<clip>
export function show(el, [name, clip]) {
  name ??= null;
  if (name && name === s.name && s.editor) {
    if (clip && s.editor.app.data.findAnimation(clip)) openAnimation(s.editor.app, clip);
    return;
  }
  if (s.editor?.dirty() && !confirm(`Discard unsaved animation changes to ${pretty(s.name)}?`)) {
    history.replaceState(null, '', `#/characters/${s.name}`);
    return;
  }
  closeStudio();
  s.name = name;
  s.detail = null;
  name ? openDetail(clip) : openList();
}

export function dispose() {
  closeStudio();
}

function closeStudio() {
  clearTimeout(timer);
  s.mounting++;
  s.editor?.dispose();
  s.editor = null;
  s.ask = null;
  s.running = null;
  root?.classList.remove('studio-view');
}

// ---- Library

async function openList() {
  root.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Characters</h1><p>Pick a character to animate it. Ask the animator for new moves, or drag parts on the stage to tweak any clip yourself.</p></div>
      <span class="spacer"></span>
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
        ${c.job ? `<span class="char-live">${icon('loader', 11, 'spin')}Working</span>` : ''}
        ${c.playable ? `<span class="char-open">${icon('bone', 13)}Animate</span>` : ''}</div>
      <div class="char-meta">
        <div class="row"><b class="grow clip">${esc(pretty(c.name))}</b><span class="chip ${c.shipped ? 'chip-done' : 'chip-wait'}">${c.shipped ? 'In game' : 'Draft'}</span></div>
        <div class="row small faint"><span>${c.anims.length} clip${c.anims.length === 1 ? '' : 's'}</span>${c.skins.length > 1 ? `<span>· ${c.skins.length - 1} looks</span>` : ''}<span class="spacer"></span><span class="stg-segs">${progress(c)}</span></div>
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

// ---- One character

async function openDetail(clip) {
  root.innerHTML = `<div class="page"><div class="empty">${icon('loader', 22, 'spin')}<div>Loading ${esc(pretty(s.name))}…</div></div></div>`;
  const d = await loadDetail();
  if (!d) return;
  if (d.playable) await openStudio(d, clip);
  else drawPipeline(d);
}

async function loadDetail() {
  const name = s.name;
  try {
    const d = await api(`/api/character?c=${encodeURIComponent(name)}`);
    if (s.name !== name) return null;
    s.detail = d;
    return d;
  } catch (e) {
    if (s.name === name) root.innerHTML = `<div class="page"><div class="empty">${icon('alert', 26)}<div>${esc(e.message)}</div><a class="btn" href="#/characters">Back</a></div></div>`;
    return null;
  }
}

const runningJob = (d) => d.jobs.find((j) => j.step === 'running') ?? null;

// The studio: the Kineto editor fills the tab; Klin adds the header and the animator box.
async function openStudio(d, clip) {
  const token = ++s.mounting;
  root.classList.add('studio-view');
  root.innerHTML = '<div class="char-studio" data-studio></div>';
  const host = root.querySelector('[data-studio]');

  const head = document.createElement('div');
  head.className = 'cs-head';
  head.innerHTML = `<a class="cs-back" href="#/characters" aria-label="All characters">${icon('left', 16)}</a>
    <div class="cs-title"><b>${esc(pretty(d.name))}</b><span class="chip ${d.shipped ? 'chip-done' : 'chip-wait'}">${d.shipped ? 'In game' : 'Draft'}</span></div>
    ${d.source ? `<button class="cs-ship" data-act="ship" title="Copy the export into the game">${icon('ship', 14)}Ship to game</button>` : ''}`;

  const side = document.createElement('div');
  side.className = 'cs-side';
  const ask = askBox({
    name: d.name,
    clip: () => s.editor?.app.player.anim ?? null,
    clips: () => s.editor?.app.data.animations.map((a) => a.name) ?? d.anims.map((a) => a.name),
    // The agent edits the files on disk: hand it the user's latest edits.
    beforeSend: async () => {
      if (s.editor?.dirty()) await s.editor.save();
      if (s.editor?.dirty()) throw new Error('Save failed: the animator was not started.');
    },
    onStarted: () => void poll(),
  });
  s.ask = ask;
  const extra = document.createElement('div');
  extra.className = 'cs-extra';
  extra.dataset.extra = '';
  side.append(ask.el, extra);

  try {
    const query = `?c=${encodeURIComponent(d.name)}${clip ? `&anim=${encodeURIComponent(clip)}` : ''}`;
    const ed = await mountEditor(host, {
      base: '/kineto', query, head, side,
      // The Advanced view's file picker switches character: that's our URL now.
      onNavigate: (q) => {
        const c = new URLSearchParams(q).get('c');
        if (c) location.hash = `#/characters/${c}`;
        else toast('Examples open in the standalone Kineto editor.', 'info');
      },
    });
    if (token !== s.mounting) return ed.dispose();
    s.editor = ed;
    ed.app.on(['structure', 'mode'], () => ask.refresh());
    // Saved edits change the export: thumbnails should play the new version.
    ed.app.on('dirty', () => { if (!ed.dirty()) forget(d.name); });
    ask.refresh();
  } catch (e) {
    if (token !== s.mounting) return;
    host.insertAdjacentHTML('beforeend', `<div class="empty cs-fail">${icon('alert', 26)}<div>Can't open ${esc(pretty(d.name))} for editing</div><p>${esc(e.message ?? e)}</p><a class="btn" href="#/characters">Back</a></div>`);
    return;
  }
  drawExtra(d);
  s.running = runningJob(d);
  ask.setRunning(s.running);
  if (s.running) timer = setTimeout(poll, 4000);
}

// Recent requests and the brief, under the animator box.
function drawExtra(d) {
  const box = root.querySelector('[data-extra]');
  if (!box) return;
  const jobs = d.jobs.slice(0, 4);
  box.innerHTML = `
    ${jobs.length ? `<div class="cs-block"><div class="cs-block-h">Recent requests</div>${jobs.map((j) => `<button class="cs-job" data-job="${j.id}"><span class="clip">${esc(j.title)}</span>${stepChip(j.step)}</button>`).join('')}</div>` : ''}
    ${d.brief || d.plan ? `<details class="cs-block cs-brief"><summary>Brief${d.plan ? ' & plan' : ''}</summary><div class="md small">${d.brief ? md(d.brief) : ''}${d.plan ? md(d.plan) : ''}</div></details>` : ''}`;
}

// While the animator works: show its progress, then load its changes when it's done.
async function poll() {
  clearTimeout(timer);
  const name = s.name;
  const d = await loadDetail();
  if (!d || s.name !== name || !s.editor) return;
  const was = s.running;
  s.running = runningJob(d);
  s.ask?.setRunning(s.running);
  drawExtra(d);
  if (s.running) { timer = setTimeout(poll, 4000); return; }
  if (!was) return;
  const job = d.jobs.find((j) => j.id === was.id);
  if (job?.step === 'waiting') return toast(`${was.title}: the animator needs you`, 'info');
  if (s.editor.dirty()) return toast('The animator finished. Save or undo your edits, then reopen the character to see its changes.', 'info');
  forget(name);
  const clip = clipFromJob(was.title) ?? s.editor.app.player.anim;
  toast(`${was.title}: done, loaded on the stage`);
  closeStudio();
  s.name = name;
  await openStudio(d, clip);
}

// Jobs are titled "New spin · wick" / "Change idle · wick".
const clipFromJob = (title) => title.match(/^(?:New|Change) (\S+) ·/)?.[1] ?? null;

// Not rigged yet: the agents are still making it. Show where it is.
function drawPipeline(d) {
  const running = runningJob(d);
  root.innerHTML = `<div class="page page-wide">
    <div class="crumbs"><a href="#/characters">Characters</a>${icon('right', 12)}<span>${esc(pretty(d.name))}</span></div>
    <div class="page-head"><div><h1>${esc(pretty(d.name))}</h1><p>${running ? `${icon('loader', 12, 'spin')} ${esc(running.last || running.title)}` : 'The animation studio opens here once Kineto has rigged this character.'}</p></div></div>
    <ol class="flow">${STEPS.map(([k, l], i) => `<li class="flow-${d.steps[k]}"><span class="flow-dot">${d.steps[k] === 'done' ? icon('check', 12) : i + 1}</span><span>${l}</span></li>`).join('')}</ol>
    <div class="char-detail">
      <div class="char-main">
        <div class="viewer card"><div class="viewer-stage"><div class="empty">${d.reference ? `<img class="ref-img" src="${d.reference}" alt="Concept">` : icon('ghost', 32)}<div>Not rigged yet</div></div></div></div>
        <div class="two-col">
          <div class="card card-pad"><div class="section-h tight"><h2>Brief</h2></div><div class="md small">${d.brief ? md(d.brief) : '<span class="faint">No brief yet.</span>'}</div></div>
          <div class="card card-pad"><div class="section-h tight"><h2>Plan</h2></div><div class="md small">${d.plan ? md(d.plan) : '<span class="faint">The agent writes the plan when it starts.</span>'}</div></div>
        </div>
      </div>
      <aside class="char-side">
        ${d.jobs.length ? `<div class="card side-card"><div class="section-h tight"><h2>Agents</h2></div>${d.jobs.slice(0, 5).map((j) => `<button class="job-row" data-job="${j.id}"><span class="grow"><b class="clip">${esc(j.title)}</b><em class="clip">${esc(j.step === 'running' ? j.last ?? '' : j.result?.split('\n')[0] ?? j.note ?? '')}</em></span>${stepChip(j.step)}</button>`).join('')}</div>` : ''}
      </aside>
    </div>
  </div>`;
  if (running) timer = setTimeout(async () => {
    const name = s.name;
    const next = await loadDetail();
    if (next && s.name === name && !s.editor) next.playable ? openStudio(next) : drawPipeline(next);
  }, 5000);
}

async function onClick(e) {
  const t = e.target;
  if (t.closest('[data-filter] [data-v]')) {
    s.filter = t.closest('[data-v]').dataset.v;
    root.querySelectorAll('[data-filter] [data-v]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === s.filter)));
    return drawGrid();
  }
  const job = t.closest('[data-job]');
  if (job && !job.closest('.aa')) return openDrawer(job.dataset.job);
  const act = t.closest('[data-act]')?.dataset.act;
  if (act === 'new') return openWizard((j, name) => ((location.hash = `#/characters/${name}`), openDrawer(j.id)));
  if (act === 'ship') {
    try {
      if (s.editor?.dirty()) await s.editor.save();
      await api('/api/characters/ship', { name: s.name });
      toast(`Shipped ${pretty(s.name)} into the game`);
      forget(s.name);
    } catch (err) {
      toast(err.message, 'error');
    }
  }
}
