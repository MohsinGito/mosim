import { initArt, renderArt, reviewQueue } from './art.js';
import { focusKey, initCanvas, phaseView, releaseState, renderCanvas } from './canvas.js';
import { initChat, renderChat, tickChat } from './chat.js';
import { initCost, phaseCost, renderCost, usd } from './cost.js';
import { initLightbox } from './lightbox.js';
import { firstLoadLog, initLogs, renderLogs, tickLogs } from './logs.js';
import { initPlan, planView, renderPlan, startPlan } from './plan.js';
import { initQa, qaView, renderQa, runQa } from './qa.js';
import { $, api, clock, confirmBox, esc, icon, setHtml, store, toast } from '../ui.js';

const params = new URLSearchParams(location.search);
let version = params.get('v') ?? '';
store.runOpts = JSON.parse(localStorage.getItem('runOpts') ?? '{"commit":false,"model":""}');
const MODELS = [['', 'Default model'], ['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-fable-5-1', 'Fable 5.1']];

// Opens on whatever needs attention: the plan, a live or next phase, or QA.
function pickDefault(d) {
  const valid = store.selected === 'plan' || store.selected === 'qa' || d.phases.some((p) => p.n === store.selected);
  if (store.selected && valid) return;
  const live = d.runner?.stage;
  if (!d.planned || live === 'plan' || d.plan.step === 'questions') store.selected = 'plan';
  else if (live === 'qa' || live === 'fix') store.selected = 'qa';
  else store.selected = (d.phases.find((p) => p.n === d.runner?.live?.phase) ?? d.phases.find((p) => p.step !== 'done'))?.n ?? 'qa';
}

// The one thing to do next, in stage order.
function nextAction(d) {
  const pv = planView(d);
  if (d.plan.step === 'questions') return { label: `Answer ${d.plan.questions.length} question${d.plan.questions.length > 1 ? 's' : ''}`, icon: 'help', go: () => select('plan', 'plan') };
  if (!d.planned || ['todo', 'failed'].includes(pv.step) || (pv.step === 'running' && !pv.live)) return { label: d.plan.session ? 'Continue planning' : `Plan ${d.version}`, icon: 'book', go: startPlan };
  const next = d.phases.find((p) => p.step !== 'done');
  if (next) return { label: `Run phase ${next.n}`, icon: 'play', go: () => runBuild('next') };
  if (d.qa.step === 'review') return { label: 'Pick fixes', icon: 'wrench', go: () => select('qa', 'qa') };
  if (d.qa.step !== 'done') return { label: ['gate', 'testing', 'verify'].includes(d.qa.step) ? 'Continue QA' : 'Run QA', icon: 'bug', go: runQa };
  return { label: 'Release steps', icon: 'rocket', go: () => store.openLog({ name: 'release.md' }) };
}

function select(key, tab) {
  store.selected = key;
  if (tab) store.tab = tab;
  focusKey(key);
  render();
}

function stagesHtml(d) {
  const pv = planView(d);
  const qv = qaView(d);
  const rel = releaseState(d);
  const done = d.phases.filter((p) => p.step === 'done').length;
  const bstat = d.runner?.stage === 'build' ? 'active' : d.phases.some((p) => p.step === 'failed') ? 'failed' : d.phases.length && done === d.phases.length ? 'done' : done ? 'wait' : 'todo';
  const bugs = d.qa.findings.filter((f) => ['money', 'crash', 'bug', 'drift', 'ui'].includes(f.section) && f.status !== 'fixed').length;
  const segs = d.phases.map((p) => `<i class="seg-${phaseView(p, d).status}${p.n === store.selected ? ' sel' : ''}"></i>`).join('');
  const stage = (key, n, label, st, extra, ic) =>
    `<button class="stg stg-${st}${store.selected === key || (key === 'build' && /^\d+$/.test(store.selected ?? '')) ? ' on' : ''}" data-stage="${key}" title="${label}"><span class="stg-dot">${st === 'done' ? icon('check', 11) : st === 'active' ? icon('loader', 11, 'spin') : n}</span><span class="stg-label">${label}</span>${extra}</button>`;
  return [
    stage('plan', 1, 'Plan', pv.status, d.plan.step === 'questions' ? `<span class="count">${d.plan.questions.length}</span>` : ''),
    stage('build', 2, 'Build', bstat, d.phases.length ? `<span class="stg-segs">${segs}</span><span class="stg-n mono">${done}/${d.phases.length}</span>` : ''),
    stage('qa', 3, 'QA', qv.status, bugs ? `<span class="count">${bugs}</span>` : ''),
    stage('release', 4, 'Release', rel === 'done' ? 'done' : rel === 'wait' ? 'wait' : 'todo', ''),
  ].join('<span class="stg-line"></span>');
}

function renderTop() {
  const d = store.data;
  const opts = d.versions.map((v) => `<option value="${v}" ${v === d.version ? 'selected' : ''}>${v}</option>`);
  if (!d.versions.includes(d.next)) opts.unshift(`<option value="${d.next}" ${d.next === d.version ? 'selected' : ''}>${d.next} · new</option>`);
  setHtml($('#version'), opts.join(''));
  setHtml($('#stages'), stagesHtml(d));
  const pill = $('#runner-pill');
  const live = d.runner?.live;
  pill.className = `pill ${d.runner ? 'on' : d.agentBusy ? 'busy' : ''}`;
  pill.querySelector('.label').textContent = d.runner
    ? `Running · ${d.runner.stage}${d.runner.stage === 'build' ? ` phase ${live?.phase ?? '…'}` : ''} · ${live?.step ?? 'starting'}`
    : d.agentBusy ? 'Agent answering' : 'Idle';
  const next = nextAction(d);
  const nextPhase = d.phases.find((p) => p.step !== 'done');
  const sel = /^\d+$/.test(store.selected ?? '') ? store.selected : null;
  const off = d.agentBusy ? 'disabled' : '';
  const controls = d.runner
    ? `<button class="btn btn-danger" id="btn-stop">${icon('stop', 14)}Stop ${esc(d.runner.stage)}</button>`
    : `<div class="split">
        <button class="btn btn-primary" id="btn-next" ${off}>${icon(next.icon, 14)}${esc(next.label)}</button>
        <button class="btn btn-primary btn-caret" id="btn-menu" aria-label="More options" aria-haspopup="true" ${off}>${icon('down', 14)}</button>
        <div class="menu" id="run-menu" hidden>
          <div class="menu-h">Plan</div>
          <button data-run="plan">${icon('book', 14)}<span><b>${d.plan.session ? 'Continue planning' : 'Start planning'}</b><em>Planner agent writes docs/plans/${esc(d.version)}</em></span></button>
          <div class="menu-h">Build</div>
          <button data-run="all" ${!nextPhase || !d.planned ? 'disabled' : ''}>${icon('forward', 14)}<span><b>Run all phases</b><em>Phase after phase until done or a gate fails</em></span></button>
          <button data-run="phase" ${!sel ? 'disabled' : ''}>${icon('play', 14)}<span><b>Run selected phase${sel ? ` (${sel})` : ''}</b><em>Only that phase, then stop</em></span></button>
          <div class="menu-h">QA</div>
          <button data-run="qa" ${!d.planned ? 'disabled' : ''}>${icon('bug', 14)}<span><b>Run QA</b><em>Gate, three testers, lead. You pick fixes.</em></span></button>
          <div class="menu-sep"></div>
          <label class="menu-opt"><input type="checkbox" id="opt-commit" ${store.runOpts.commit ? 'checked' : ''}/><span><b>Commit each passed phase</b><em>Use on a clean tree</em></span></label>
          <label class="menu-opt"><span><b>Model</b></span><select id="opt-model">${MODELS.map(([v, n]) => `<option value="${v}" ${store.runOpts.model === v ? 'selected' : ''}>${n}</option>`).join('')}</select></label>
        </div>
      </div>`;
  if (!setHtml($('#controls'), controls)) return renderBanners(d);
  $('#btn-stop')?.addEventListener('click', stop);
  $('#btn-next')?.addEventListener('click', () => nextAction(store.data).go());
  $('#btn-menu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    $('#run-menu').hidden = !$('#run-menu').hidden;
  });
  $('#run-menu')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const b = e.target.closest('[data-run]');
    if (!b) return;
    $('#run-menu').hidden = true;
    const r = b.dataset.run;
    if (r === 'plan') startPlan();
    else if (r === 'qa') runQa();
    else runBuild(r);
  });
  $('#opt-commit')?.addEventListener('change', (e) => saveOpts({ commit: e.target.checked }));
  $('#opt-model')?.addEventListener('change', (e) => saveOpts({ model: e.target.value }));
  renderBanners(d);
}

function renderBanners(d) {
  const banners = [];
  if (d.plan.step === 'questions' && store.tab !== 'plan')
    banners.push(`<div class="banner ask">${icon('help', 16)}<span><b>The planner needs you.</b> ${d.plan.questions.length} question${d.plan.questions.length > 1 ? 's' : ''} to answer.</span><button class="btn btn-ghost sm" data-go="plan">Answer</button></div>`);
  if (d.qa.step === 'review' && store.tab !== 'qa')
    banners.push(`<div class="banner ask">${icon('bug', 16)}<span><b>QA is done.</b> Pick what to fix.</span><button class="btn btn-ghost sm" data-go="qa">Open</button></div>`);
  if (releaseState(d) === 'done' && d.release)
    banners.push(`<div class="banner ok">${icon('rocket', 16)}<span><b>${d.version} is ready to release.</b> Nothing was released. Follow the steps for Jest and the native app.</span><button class="btn btn-ghost sm" data-open="release.md">Release steps</button></div>`);
  for (const p of d.phases.filter((x) => x.step === 'failed'))
    banners.push(`<div class="banner bad">${icon('alert', 16)}<span><b>Phase ${p.n} stopped.</b> ${esc(p.note)}</span><button class="btn btn-ghost sm" data-phase="${p.n}">Open</button></div>`);
  if (d.qa.step === 'failed') banners.push(`<div class="banner bad">${icon('alert', 16)}<span><b>QA stopped.</b> ${esc(d.qa.note)}</span><button class="btn btn-ghost sm" data-go="qa">Open</button></div>`);
  setHtml($('#banners'), banners.join(''));

  const last = d.runnerLog.split('\n').filter(Boolean).at(-1) ?? '';
  const total = phaseCost(d.plan) + phaseCost(d.qa) + d.phases.reduce((a, p) => a + phaseCost(p), 0);
  setHtml($('#statusbar'), `
    <span>${icon('branch', 13)}<span class="mono">${esc(d.git.branch)}</span></span>
    <span class="faint">${esc(d.git.stat || 'no changes')}</span>
    <span>${icon('coins', 13)}${esc(d.version)} <span class="mono">${usd(total)}</span></span>
    ${d.runner ? `<span>pid <span class="mono">${d.runner.pid}</span> · <span class="mono">${esc(d.runner.args)}</span></span>` : ''}
    <span class="sb-log mono" title="${esc(last)}">${esc(last)}</span>
    <span class="faint">Updated ${clock(d.now)}</span>`);
}

function renderTabs() {
  const d = store.data;
  const counts = {
    art: d ? reviewQueue() : 0,
    plan: d?.plan.questions.length ?? 0,
    qa: d?.qa.step === 'review' ? d.qa.findings.filter((f) => ['money', 'crash', 'bug', 'drift', 'ui'].includes(f.section) && f.status !== 'fixed').length : 0,
  };
  const tabs = { chat: ['chat', 'Agent'], plan: ['book', 'Plan'], art: ['image', 'Art'], qa: ['bug', 'QA'], cost: ['coins', 'Cost'], logs: ['terminal', 'Logs'] };
  document.querySelectorAll('[data-tab]').forEach((b) => {
    const [ic, label] = tabs[b.dataset.tab];
    const n = counts[b.dataset.tab];
    b.innerHTML = `${icon(ic, 14)}<span>${label}</span>${n ? `<span class="count">${n}</span>` : ''}`;
    b.setAttribute('aria-selected', String(store.tab === b.dataset.tab));
  });
  document.querySelectorAll('[data-panel]').forEach((p) => (p.hidden = p.dataset.panel !== store.tab));
}

function saveOpts(o) {
  Object.assign(store.runOpts, o);
  localStorage.setItem('runOpts', JSON.stringify(store.runOpts));
}

async function runBuild(mode) {
  const d = store.data;
  const next = d.phases.find((p) => p.step !== 'done');
  const n = mode === 'phase' ? store.selected : next?.n;
  const what = mode === 'all' ? `all phases from ${next?.n}` : `phase ${n}`;
  const ok = await confirmBox(`Run ${what}?`, 'Build agents work on this branch. Art jobs start in the background. Nothing is released.', 'Start');
  if (!ok) return;
  try {
    await api('/api/run', { v: d.version, stage: 'build', mode, phase: n, ...store.runOpts });
    toast(`Build started: ${what}`);
    store.selected = n;
    store.tab = 'chat';
    refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function stop() {
  const ok = await confirmBox(`Stop ${store.data.runner.stage}?`, 'The agent stops now. Art jobs keep going. Running the stage again continues where it stopped.', 'Stop', true);
  if (!ok) return;
  try {
    await api('/api/stop', { v: store.data.version });
    toast('Stopped');
    refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

function render() {
  if (!store.data) return;
  renderTop();
  renderTabs();
  renderCanvas();
  renderChat();
  renderPlan();
  renderArt();
  renderQa();
  renderCost();
  renderLogs();
}

let inflight = false;
async function refresh() {
  if (inflight) return;
  inflight = true;
  try {
    const d = await api(`/api/state${version ? `?v=${version}` : ''}`);
    store.data = d;
    version = d.version;
    pickDefault(d);
    render();
    tickChat();
    tickLogs();
  } catch (e) {
    console.warn(e);
    $('#runner-pill .label').textContent = 'Server offline';
    $('#runner-pill').className = 'pill off';
  } finally {
    inflight = false;
  }
}
store.refresh = refresh;
store.on(render);

initCanvas();
initChat();
initPlan();
initArt();
initQa();
initCost();
initLogs();
initLightbox();
document.querySelectorAll('[data-tab]').forEach((b) =>
  b.addEventListener('click', () => {
    store.tab = b.dataset.tab;
    render();
    if (store.tab === 'logs') firstLoadLog();
  }),
);
// The project tree and the version picker both land here.
export function setVersion(v) {
  if (!/^V\d+$/.test(v) || v === version) return;
  version = v;
  store.selected = null;
  history.replaceState(null, '', `?v=${version}${location.hash}`);
  refresh();
}
$('#version').addEventListener('change', (e) => setVersion(e.target.value));
$('#stages').addEventListener('click', (e) => {
  const b = e.target.closest('[data-stage]');
  if (!b) return;
  const s = b.dataset.stage;
  const d = store.data;
  if (s === 'plan') select('plan', 'plan');
  if (s === 'qa') select('qa', 'qa');
  if (s === 'build') select(d.phases.find((p) => p.step !== 'done')?.n ?? d.phases.at(-1)?.n ?? 'plan', 'chat');
  if (s === 'release') {
    focusKey('release');
    if (d.release) store.openLog({ name: 'release.md' });
    render();
  }
});
$('#banners').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (b?.dataset.open) store.openLog({ name: b.dataset.open });
  if (b?.dataset.go) return select(b.dataset.go, b.dataset.go);
  if (b?.dataset.phase) {
    store.selected = b.dataset.phase;
    store.tab = 'logs';
  }
  render();
});
document.addEventListener('click', () => $('#run-menu') && ($('#run-menu').hidden = true));
refresh();
// Off screen, Build only refreshes now and then.
let tick = 0;
setInterval(() => (document.body.dataset.view === 'build' || ++tick % 6 === 0) && refresh(), 2500);
