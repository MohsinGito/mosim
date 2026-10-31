import { $, ago, api, esc, icon, md, store } from '../ui.js';

const l = { open: { name: 'klin.log' } };

const key = (o) => o.plan ?? o.name;

export function initLogs() {
  $('#panel-logs').innerHTML = `<div class="log-list" id="log-list"></div><div class="log-view"><div class="log-title" id="log-title"></div><div class="log-body" id="log-body"></div></div>`;
  $('#log-list').addEventListener('click', (e) => {
    const b = e.target.closest('[data-log]');
    if (b) openLog(JSON.parse(b.dataset.log));
  });
  store.openLog = (o) => {
    store.tab = 'logs';
    openLog(o);
  };
}

async function openLog(o) {
  l.open = o;
  renderLogs();
  await loadLog();
}

async function loadLog() {
  const o = l.open;
  const body = $('#log-body');
  try {
    const text = o.plan
      ? await api(`/api/plan?f=${encodeURIComponent(o.plan)}`)
      : await api(`/api/log?v=${store.data.version}&f=${encodeURIComponent(o.name)}`);
    if (key(o) !== key(l.open)) return;
    const atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 40;
    const isMd = /\.md$/.test(key(o));
    body.className = `log-body${isMd ? ' md' : ''}`;
    body.innerHTML = isMd ? md(text) : `<pre>${esc(text) || '<span class="faint">Empty.</span>'}</pre>`;
    if (!isMd && atEnd) body.scrollTop = body.scrollHeight;
  } catch {
    body.innerHTML = `<div class="empty"><div>Nothing here yet</div></div>`;
  }
}

export function tickLogs() {
  if (store.tab === 'logs' && l.open.name === 'klin.log') loadLog();
}

export function renderLogs() {
  const d = store.data;
  if (!d) return;
  const p = store.phase();
  const sel = store.selected;
  const item = (o, label, sub = '') =>
    `<button class="log-item ${key(o) === key(l.open) ? 'on' : ''}" data-log='${esc(JSON.stringify(o))}'>${icon(o.plan ? 'book' : 'terminal', 13)}<span>${esc(label)}</span><em>${esc(sub)}</em></button>`;
  let html = `<div class="log-group">Klin</div>${item({ name: 'klin.log' }, 'klin.log', d.runner ? 'live' : '')}`;
  html += d.logs.filter((x) => x !== 'klin.log').map((x) => item({ name: x }, x)).join('');
  if (d.release) html += item({ name: 'release.md' }, 'release.md');
  if (p) {
    html += `<div class="log-group">Phase ${p.n}</div>`;
    html += item({ plan: p.file }, 'Phase plan');
    if (p.summary) html += item({ name: `phase-${p.n}-summary.md` }, 'Agent summary');
    html += p.logs.map((x) => item({ name: x.name }, x.name.replace(`phase-${p.n}-`, ''), ago(x.at))).join('');
  }
  if (sel === 'plan') {
    html += `<div class="log-group">Plan</div>`;
    if (d.plan.summary) html += item({ name: 'plan-summary.md' }, 'Planner summary');
    html += d.planLogs.map((x) => item({ name: x }, x.replace('plan-', ''))).join('');
  }
  if (sel === 'qa') {
    html += `<div class="log-group">QA</div>`;
    if (d.qa.doc) html += item({ plan: d.qa.doc }, 'qa-bugs.md');
    html += d.qa.testers.filter((t) => t.report).map((t) => item({ name: t.report }, `${t.lens} report`, `${t.found}`)).join('');
    if (d.qa.summary) html += item({ name: 'qa-summary.md' }, 'Lead summary');
    if (d.qa.gate) html += item({ name: 'qa-gate.md' }, 'Gate result');
    html += d.qaLogs.map((x) => item({ name: x }, x.replace('qa-', ''))).join('');
  }
  html += `<div class="log-group">Version</div>${item({ plan: `${d.plansDir}/${d.version}/README.md` }, 'Plan README')}`;
  $('#log-list').innerHTML = html;
  $('#log-title').innerHTML = `${icon(l.open.plan ? 'book' : 'terminal', 14)}<span class="mono">${esc(key(l.open))}</span>`;
}

export const firstLoadLog = () => loadLog();
