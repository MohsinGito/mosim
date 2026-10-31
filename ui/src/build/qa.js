import { $, api, confirmBox, esc, icon, md, setHtml, store, toast } from '../ui.js';

const SECTIONS = {
  money: ['Loses money or items', 'coins'],
  crash: ['Crashes', 'alert'],
  bug: ['Bugs', 'bug'],
  drift: ['Plan drift', 'compare'],
  ui: ['UI bugs', 'eye'],
  feedback: ['Feedback', 'chat'],
  intended: ['Checked, not bugs', 'check'],
};
const BUGS = ['money', 'crash', 'bug', 'drift', 'ui'];
const LENS = {
  ui: ['UI tester', 'Plays the game on SE and Pro Max, checks every screen against its mockup.', 'eye'],
  code: ['Code tester', 'Reads the code against the plan: money, items, server rules.', 'code'],
  crash: ['Crash tester', 'Rapid taps, reloads, offline, bad routes. Tries to break saves.', 'bug'],
  lead: ['Lead', 'Checks every finding, reproduces it, writes qa-bugs.md.', 'shield'],
};
const LABEL = { todo: 'Not run', gate: 'Gate', testing: 'Testing', verify: 'Verifying', review: 'Needs you', fixing: 'Fixing', done: 'Done', failed: 'Stopped' };
const q = { filter: 'fix', picked: new Set() };

const built = (d) => d.phases.length > 0 && d.phases.every((p) => p.step === 'done');

export function qaView(d) {
  const a = d.qa;
  const live = d.runner?.stage === 'qa' || d.runner?.stage === 'fix';
  const done = {
    gate: !!a.gate,
    test: a.testers.every((t) => t.step === 'done'),
    verify: a.findings.length > 0,
    fix: a.step === 'done',
  };
  const order = ['gate', 'test', 'verify', 'fix'];
  const at = { gate: 'gate', testing: 'test', verify: 'verify', fixing: 'fix', review: 'fix' }[a.step];
  const t = {};
  for (const k of order) t[k] = done[k] ? 'done' : 'todo';
  if (at) t[at] = a.step === 'review' ? 'wait' : live ? 'active' : 'wait';
  if (a.step === 'failed') t[order.find((k) => !done[k]) ?? 'fix'] = 'failed';
  const status = a.step === 'todo' ? 'todo' : a.step === 'done' ? 'done' : a.step === 'failed' ? 'failed' : live ? 'active' : 'wait';
  return { live, t, status };
}

const counts = (fs) => {
  const open = fs.filter((f) => BUGS.includes(f.section) && f.status !== 'fixed');
  return { bugs: open.length, money: open.filter((f) => f.section === 'money').length, feedback: fs.filter((f) => f.section === 'feedback').length, fixed: fs.filter((f) => f.status === 'fixed').length };
};

const tstep = (name, state, ic) => `<span class="tstep t-${state}">${icon(ic, 12)}<span>${name}</span></span>`;

export function qaNode(d) {
  const a = d.qa;
  const v = qaView(d);
  const c = counts(a.findings);
  const live = v.live ? d.runner.live : null;
  const act = v.live ? null : a.step === 'review' ? ['qa-tab', 'wrench', 'Pick fixes'] : ['qa-run', 'play', a.step === 'todo' ? 'Run QA' : ['gate', 'testing', 'verify'].includes(a.step) ? 'Continue' : 'Run again'];
  return {
    cls: `node node-qa s-${v.status}${store.selected === 'qa' ? ' sel' : ''}`,
    html: `
    <span class="port port-in"></span><span class="port port-out"></span>
    <div class="node-head">
      <span class="node-icon">${icon('bug', 15)}</span>
      <div class="node-titles"><div class="eyebrow">Stage 3 · QA</div><div class="node-title">Test and fix</div></div>
      <span class="chip chip-${v.status}">${v.live ? icon('loader', 11, 'spin') : ''}${LABEL[a.step]}</span>
    </div>
    <div class="track track-4">${tstep('Gate', v.t.gate, 'shield')}${tstep('Test', v.t.test, 'bug')}${tstep('Verify', v.t.verify, 'eye')}${tstep('Fix', v.t.fix, 'wrench')}</div>
    <div class="node-meta">${a.findings.length ? `${c.money ? `<span class="bad">${c.money} lose money</span>` : ''}<span class="${c.bugs ? 'warn' : 'ok'}">${c.bugs} bugs open</span><span>${c.feedback} feedback</span>${c.fixed ? `<span class="ok">${c.fixed} fixed</span>` : ''}` : `<span class="faint">${built(d) ? 'Three testers play, read and break the build.' : 'Runs best after every phase is built.'}</span>`}</div>
    ${live ? `<div class="node-live">${icon('bot', 13)}<span>${esc(live.last || live.step)}</span></div>` : ''}
    ${a.note && a.step === 'failed' ? `<div class="node-note">${icon('alert', 13)}<span>${esc(a.note)}</span></div>` : ''}
    <div class="node-foot">
      <button class="mini" data-act="chat" data-n="qa">${icon('chat', 13)}Agent</button>
      ${a.doc ? `<button class="mini" data-act="qa-doc">${icon('file', 13)}Bugs</button>` : ''}
      ${act ? `<button class="mini mini-go" data-act="${act[0]}" ${d.runner || d.agentBusy || !d.planned ? 'disabled' : ''}>${icon(act[1], 13)}${act[2]}</button>` : ''}
    </div>`,
  };
}

export function testerNode(d, key) {
  const a = d.qa;
  const t = a.testers.find((x) => x.lens === key);
  const live = d.runner?.stage === 'qa' ? d.runner.live?.agents?.[key] : null;
  const leadStep = a.findings.length ? 'done' : a.step === 'verify' ? (live ? 'running' : 'stopped') : 'todo';
  const step = t ? t.step : leadStep;
  const st = step === 'done' ? 'done' : step === 'failed' ? 'failed' : step === 'running' || step === 'stopped' ? (live ? 'active' : 'wait') : 'todo';
  const [name, desc, ic] = LENS[key];
  return {
    cls: `node node-tester s-${st}`,
    html: `
    <span class="port port-top"></span>
    <div class="node-head">
      <span class="node-icon">${icon(ic, 15)}</span>
      <div class="node-titles"><div class="eyebrow">${key === 'lead' ? 'Verifies' : 'Tester'}</div><div class="node-title">${name}</div></div>
      <span class="chip chip-${st}">${st === 'active' ? icon('loader', 11, 'spin') : ''}${{ done: 'Done', failed: 'Stopped', active: 'Working', wait: 'Paused', todo: 'Waiting' }[st]}</span>
    </div>
    <div class="node-meta faint">${desc}</div>
    ${t?.found ? `<div class="node-meta"><span class="info">${t.found} findings</span></div>` : key === 'lead' && a.findings.length ? `<div class="node-meta"><span class="info">${a.findings.filter((f) => f.section !== 'intended').length} kept</span><span>${a.findings.filter((f) => f.section === 'intended').length} dropped</span></div>` : ''}
    ${live ? `<div class="node-live">${icon('bot', 13)}<span>${esc(live)}</span></div>` : ''}`,
  };
}

export async function runQa() {
  const d = store.data;
  const fresh = !['gate', 'testing', 'verify'].includes(d.qa.step);
  const warn = built(d) ? '' : ' Not every phase is built yet.';
  const ok = await confirmBox(
    fresh ? `Run QA on ${d.version}?` : 'Continue QA?',
    (fresh ? 'Runs the gate, starts the game servers, then three testers play, read and try to break the build. A lead checks every finding. Nothing is fixed until you pick.' : 'Picks up at the step it stopped.') + warn,
    fresh ? 'Run QA' : 'Continue',
  );
  if (!ok) return;
  try {
    await api('/api/run', { v: d.version, stage: 'qa', model: store.runOpts.model });
    toast('QA started');
    store.selected = 'qa';
    store.refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function fixPicked() {
  const items = [...q.picked].sort((a, b) => a - b);
  const ok = await confirmBox(`Fix ${items.length} item${items.length > 1 ? 's' : ''}?`, `An agent fixes #${items.join(', #')} in doc order, then the gate runs. Nothing is committed.`, 'Start fixing');
  if (!ok) return;
  try {
    await api('/api/run', { v: store.data.version, stage: 'fix', items, model: store.runOpts.model });
    q.picked.clear();
    toast('Fix agent started');
    store.refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

const shot = (ev) => ev?.match(/[\w./-]*shots\/qa-[\w-]+\/[\w.-]+\.png/)?.[0];

function findingHtml(f) {
  const can = BUGS.includes(f.section) || f.section === 'feedback';
  const open = f.status !== 'fixed' && f.status !== 'skipped';
  const img = shot(f.evidence);
  return `<article class="finding f-${esc(f.section)}${f.status ? ` st-${esc(f.status)}` : ''}" data-n="${f.n}">
    ${can && open && f.n ? `<input type="checkbox" class="f-pick" data-pick="${f.n}" aria-label="Fix #${f.n}"/>` : `<span class="f-pick-pad"></span>`}
    <div class="f-body">
      <div class="f-head">${f.n ? `<span class="f-num mono">#${f.n}</span>` : ''}<span class="f-title">${esc(f.title)}</span>${f.severity ? `<span class="sev sev-${esc(f.severity)}">${esc(f.severity === 'loses-money-or-items' ? 'money' : f.severity)}</span>` : ''}${f.status && f.status !== 'open' ? `<span class="chip chip-${f.status === 'fixed' ? 'done' : 'wait'}">${esc(f.status)}</span>` : ''}</div>
      ${f.where ? `<div class="f-where mono">${esc(f.where)}</div>` : ''}
      ${f.what ? `<div class="f-what">${esc(f.what)}</div>` : ''}
      ${f.fix && f.section !== 'intended' ? `<div class="f-fix">${icon('wrench', 12)}<span>${esc(f.fix)}</span></div>` : ''}
      <div class="f-foot">${f.reproduced != null ? `<span class="${f.reproduced ? 'ok' : 'faint'}">${f.reproduced ? 'Reproduced' : 'Read only'}</span>` : ''}${img ? `<a href="/shot?f=${encodeURIComponent(img)}" target="_blank" rel="noopener" class="f-shot"><img src="/shot?f=${encodeURIComponent(img)}" alt="" loading="lazy"/></a>` : ''}</div>
    </div>
  </article>`;
}

function filtered(fs) {
  if (q.filter === 'fix') return fs.filter((f) => BUGS.includes(f.section) && f.status !== 'fixed');
  if (q.filter === 'feedback') return fs.filter((f) => f.section === 'feedback');
  if (q.filter === 'fixed') return fs.filter((f) => f.status === 'fixed' || f.status === 'skipped');
  return fs.filter((f) => f.section === 'intended');
}

function board(a) {
  const fs = filtered(a.findings);
  const groups = Object.keys(SECTIONS).map((s) => [s, fs.filter((f) => f.section === s)]).filter(([, xs]) => xs.length);
  return groups.length
    ? groups.map(([s, xs]) => `<div class="f-group"><h6>${icon(SECTIONS[s][1], 12)}${SECTIONS[s][0]}<span>${xs.length}</span></h6>${xs.map(findingHtml).join('')}</div>`).join('')
    : `<div class="empty small">${icon('check', 22)}<div>Nothing here</div></div>`;
}

function applyPicks() {
  document.querySelectorAll('[data-pick]').forEach((c) => (c.checked = q.picked.has(Number(c.dataset.pick))));
  const btn = $('#qa-fix');
  if (!btn) return;
  btn.disabled = !q.picked.size || !!store.busy();
  btn.innerHTML = `${icon('wrench', 14)}${q.picked.size ? `Fix ${q.picked.size} picked` : 'Pick items to fix'}`;
}

export function renderQa() {
  const d = store.data;
  if (!d) return;
  const a = d.qa;
  const v = qaView(d);
  const c = counts(a.findings);
  const blocked = d.runner || d.agentBusy;
  const canRun = !v.live && a.step !== 'fixing';
  const hero = `<section class="pl-hero s-${v.status}">
    <div class="eyebrow">Stage 3 · QA</div>
    <div class="pl-title">${esc(d.version)} QA <span class="chip chip-${v.status}">${v.live ? icon('loader', 11, 'spin') : ''}${LABEL[a.step]}</span></div>
    <p class="faint small">${v.live ? esc(d.runner.live?.last || 'Working…') : a.step === 'review' ? 'Tick what to fix. Feedback is optional.' : esc(a.note || (a.step === 'todo' ? 'Gate, then three testers play, read and break the build. You pick what gets fixed.' : ''))}</p>
    ${a.findings.length ? `<div class="qa-stats"><div class="${c.money ? 'bad' : ''}"><b class="mono">${c.money}</b><span>lose money</span></div><div><b class="mono">${c.bugs}</b><span>bugs open</span></div><div><b class="mono">${c.feedback}</b><span>feedback</span></div><div><b class="mono">${c.fixed}</b><span>fixed</span></div></div>` : ''}
    <div class="pl-actions">
      ${canRun ? `<button class="btn ${a.step === 'review' ? 'btn-ghost' : 'btn-primary'} sm" data-qa="run" ${blocked || !d.planned ? 'disabled' : ''}>${icon('play', 13)}${a.step === 'todo' ? 'Run QA' : ['gate', 'testing', 'verify'].includes(a.step) ? 'Continue QA' : 'Run QA again'}</button>` : ''}
      ${a.doc ? `<button class="btn btn-ghost sm" data-open="${esc(a.doc)}">${icon('file', 13)}qa-bugs.md</button>` : ''}
    </div>
  </section>`;
  const testers = `<section class="pl-sec"><h5>${icon('bot', 13)}Testers</h5><div class="testers">${a.testers
    .map((t) => `<button class="tester t-${t.step}" data-report="${t.report ?? ''}" ${t.report ? '' : 'disabled'}>${icon(LENS[t.lens][2], 14)}<span><b>${LENS[t.lens][0].replace(' tester', '')}</b><em>${t.report ? `${t.found} findings` : t.step === 'todo' ? 'not run' : t.step}</em></span></button>`)
    .join('')}</div>${a.gate ? `<details class="qa-gate"><summary>${icon('shield', 12)}Gate result</summary><div class="md small">${md(a.gate)}</div></details>` : ''}</section>`;
  const tabs = [['fix', `To fix ${c.bugs}`], ['feedback', `Feedback ${c.feedback}`], ['fixed', `Done ${c.fixed}`], ['intended', 'Not bugs']];
  const findings = a.findings.length
    ? `<section class="pl-sec f-sec">
        <div class="f-tools"><div class="seg">${tabs.map(([k, l]) => `<button data-f="${k}" class="${q.filter === k ? 'on' : ''}">${l}</button>`).join('')}</div>
        <span class="spacer"></span><button class="link" data-quick="bugs">All bugs</button><button class="link" data-quick="none">Clear</button></div>
        ${board(a)}
      </section>
      <div class="f-bar"><span class="faint small">${a.items.length && a.step !== 'todo' ? `Last fix: #${a.items.join(', #')}` : 'Fixes run in doc order, then the gate.'}</span><button class="btn btn-primary" id="qa-fix" data-qa="fix"></button></div>`
    : '';
  setHtml($('#qa-body'), hero + testers + findings);
  applyPicks();
}

export function initQa() {
  const panel = $('#panel-qa');
  panel.innerHTML = `<div class="plan-body" id="qa-body"></div>`;
  panel.addEventListener('change', (e) => {
    const c = e.target.closest('[data-pick]');
    if (!c) return;
    const n = Number(c.dataset.pick);
    c.checked ? q.picked.add(n) : q.picked.delete(n);
    applyPicks();
  });
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) return store.openLog({ plan: b.dataset.open });
    if (b.dataset.report) return store.openLog({ name: b.dataset.report });
    if (b.dataset.f) {
      q.filter = b.dataset.f;
      return renderQa();
    }
    if (b.dataset.quick) {
      q.picked.clear();
      if (b.dataset.quick === 'bugs') store.data.qa.findings.filter((f) => BUGS.includes(f.section) && f.n && !['fixed', 'skipped'].includes(f.status)).forEach((f) => q.picked.add(f.n));
      return applyPicks();
    }
    if (b.dataset.qa === 'run') runQa();
    if (b.dataset.qa === 'fix') fixPicked();
  });
}
