import { $, ago, api, confirmBox, esc, icon, md, setHtml, store, toast } from '../ui.js';

// Typed answers live here, not in the HTML, so polling never wipes them.
const drafts = {};
const LABEL = { todo: 'Not planned', running: 'Planning', questions: 'Needs you', done: 'Planned', failed: 'Check failed' };
const CHIP = { todo: 'todo', running: 'active', questions: 'wait', done: 'done', failed: 'failed' };

export function planView(d) {
  const p = d.plan;
  const live = d.runner?.stage === 'plan';
  const step = live ? 'running' : p.step;
  const asked = p.asked.length > 0;
  const t = { plan: 'todo', ask: asked ? 'done' : step === 'done' ? 'skip' : 'todo', check: 'todo' };
  if (step === 'running') t.plan = live ? 'active' : 'wait';
  if (['questions', 'done', 'failed'].includes(step)) t.plan = 'done';
  if (step === 'questions') t.ask = 'wait';
  if (step === 'done') t.check = 'done';
  if (step === 'failed') t.check = 'failed';
  if (p.check && step !== 'running') t.check = p.check.errors.length ? 'failed' : 'done';
  return { step, live, t, status: CHIP[step] };
}

const tstep = (name, state, ic) => `<span class="tstep t-${state}">${icon(ic, 12)}<span>${name}</span></span>`;

export function planNode(d) {
  const p = d.plan;
  const v = planView(d);
  const phases = p.files.filter((f) => f.name.startsWith('phase-')).length;
  const live = v.live ? d.runner.live : null;
  const act =
    v.step === 'todo' ? ['plan', 'play', 'Start planning'] :
    v.step === 'questions' ? ['answer', 'help', `Answer ${p.questions.length}`] :
    v.step === 'running' && !v.live ? ['plan', 'play', 'Continue'] : null;
  return {
    cls: `node node-plan s-${v.status}${store.selected === 'plan' ? ' sel' : ''}`,
    html: `
    <span class="port port-out"></span>
    <div class="node-head">
      <span class="node-icon">${icon(v.step === 'questions' ? 'help' : 'book', 15)}</span>
      <div class="node-titles"><div class="eyebrow">Stage 1 · Plan</div><div class="node-title">${esc(d.version)} plan</div></div>
      <span class="chip chip-${v.status}">${v.live ? icon('loader', 11, 'spin') : ''}${LABEL[v.step]}</span>
    </div>
    <div class="track">${tstep('Write', v.t.plan, 'pencil')}${tstep('Ask you', v.t.ask, 'help')}${tstep('Check', v.t.check, 'shield')}</div>
    <div class="node-meta">${p.files.length ? `<span>${phases} phases</span><span>${p.files.length} files</span>` : '<span class="faint">No plan files yet</span>'}${p.asked.length ? `<span>${p.asked.length} answered</span>` : ''}${p.check ? `<span class="${p.check.errors.length ? 'warn' : 'ok'}">${p.check.errors.length} errors</span>` : ''}</div>
    ${v.step === 'questions' ? `<div class="node-ask">${icon('help', 13)}<span>${p.questions.length} question${p.questions.length > 1 ? 's' : ''} waiting for you</span></div>` : ''}
    ${live ? `<div class="node-live">${icon('bot', 13)}<span>${esc(live.last || live.step)}</span></div>` : ''}
    ${p.note && v.step === 'failed' ? `<div class="node-note">${icon('alert', 13)}<span>${esc(p.note)}</span></div>` : ''}
    <div class="node-foot">
      <button class="mini" data-act="chat" data-n="plan">${icon('chat', 13)}Agent</button>
      ${p.files.length ? `<button class="mini" data-act="plan-open">${icon('file', 13)}Plan</button>` : ''}
      ${act ? `<button class="mini mini-go" data-act="${act[0]}" ${d.runner || d.agentBusy ? 'disabled' : ''}>${icon(act[1], 13)}${act[2]}</button>` : ''}
    </div>`,
  };
}

export async function startPlan() {
  const d = store.data;
  const fresh = !d.plan.session;
  const ok = await confirmBox(
    fresh ? `Plan ${d.version}?` : `Continue planning ${d.version}?`,
    fresh ? 'A planner agent reads the docs and the reference research, then writes the plan. Questions it can\'t settle show up here for you.' : 'The planner picks up where it stopped.',
    fresh ? 'Start planning' : 'Continue',
  );
  if (!ok) return;
  try {
    await api('/api/run', { v: d.version, stage: 'plan', model: store.runOpts.model });
    toast('Planner started');
    store.selected = 'plan';
    store.tab = 'plan';
    store.refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

function questionHtml(q, i) {
  const opts = q.options ?? [];
  return `<article class="q-card" data-q="${esc(q.id)}">
    <div class="q-num">${i + 1}</div>
    <div class="q-body">
      <div class="q-text">${esc(q.question)}</div>
      ${q.why ? `<div class="q-why">${esc(q.why)}</div>` : ''}
      <div class="q-opts">${opts
        .map((o, k) => `<label class="q-opt"><input type="radio" name="q-${esc(q.id)}" value="${esc(o.label)}"/><span><b>${esc(o.label)}${q.recommended === k ? '<em class="rec">Recommended</em>' : ''}</b>${o.detail ? `<i>${esc(o.detail)}</i>` : ''}</span></label>`)
        .join('')}
        <label class="q-opt q-other"><input type="radio" name="q-${esc(q.id)}" value="__other"/><span><b>Something else</b></span></label>
      </div>
      <textarea class="q-note" rows="1" placeholder="Add a note (optional)…" data-note="${esc(q.id)}"></textarea>
    </div>
  </article>`;
}

function applyDrafts() {
  for (const [id, a] of Object.entries(drafts)) {
    const card = $(`.q-card[data-q="${CSS.escape(id)}"]`);
    if (!card) continue;
    card.querySelectorAll('input[type=radio]').forEach((r) => (r.checked = r.value === a.pick));
    card.querySelector('.q-note').value = a.note ?? '';
    card.classList.toggle('answered', !!a.pick);
  }
  countAnswers();
}

function countAnswers() {
  const qs = store.data?.plan.questions ?? [];
  const n = qs.filter((q) => drafts[q.id]?.pick && (drafts[q.id].pick !== '__other' || drafts[q.id].note?.trim())).length;
  const btn = $('#q-send');
  if (!btn) return;
  btn.innerHTML = `${icon('send', 14)}Send ${n}/${qs.length} answers`;
  btn.disabled = !n || !!store.busy();
}

async function sendAnswers() {
  const qs = store.data.plan.questions;
  const left = qs.filter((q) => !drafts[q.id]?.pick).length;
  if (left && !(await confirmBox(`${left} question${left > 1 ? 's' : ''} left blank`, 'The planner will decide those from the source and say so in the plan.', 'Send anyway'))) return;
  const answers = qs.map((q) => {
    const a = drafts[q.id] ?? {};
    const other = a.pick === '__other';
    return { id: q.id, answer: other ? (a.note ?? '').trim() : (a.pick ?? ''), note: other ? '' : (a.note ?? '').trim() };
  });
  try {
    await api('/api/plan/answer', { v: store.data.version, answers, model: store.runOpts.model });
    qs.forEach((q) => delete drafts[q.id]);
    toast('Answers sent. The planner carries on.');
    store.refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

function checkHtml(c) {
  if (!c) return `<div class="faint small">Not checked yet.</div>`;
  const bad = c.errors.length;
  return `<div class="check ${bad ? 'bad' : 'ok'}">${icon(bad ? 'alert' : 'check', 14)}<span>${esc(c.summary)}</span><em>${ago(c.at)}</em></div>
    ${bad ? `<ul class="check-list err">${c.errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}
    ${c.warns.length ? `<details class="check-warns"><summary>${c.warns.length} warnings</summary><ul class="check-list">${c.warns.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></details>` : ''}`;
}

export function renderPlan() {
  const d = store.data;
  if (!d) return;
  const p = d.plan;
  const v = planView(d);
  const blocked = d.runner || d.agentBusy;
  const head = `<section class="pl-hero s-${v.status}">
      <div class="eyebrow">Stage 1 · Plan</div>
      <div class="pl-title">${esc(d.version)} <span class="chip chip-${v.status}">${v.live ? icon('loader', 11, 'spin') : ''}${LABEL[v.step]}</span></div>
      <p class="faint small">${v.step === 'todo' ? 'A planner agent reads the GDD, economy docs, past versions and the reference game, then writes a build-ready plan.' : v.step === 'questions' ? 'The planner is waiting. Answer below and it carries on.' : v.live ? esc(d.runner.live?.last || 'Working…') : esc(p.note || (v.step === 'done' ? 'Every question answered. Ready to build.' : ''))}</p>
      <div class="pl-actions">
        ${v.step === 'todo' || (v.step === 'running' && !v.live) || v.step === 'failed' ? `<button class="btn btn-primary sm" data-pl="start" ${blocked ? 'disabled' : ''}>${icon('play', 13)}${p.session ? 'Continue planning' : 'Start planning'}</button>` : ''}
        ${p.files.length ? `<button class="btn btn-ghost sm" data-pl="check" ${blocked ? 'disabled' : ''}>${icon('shield', 13)}Run check</button>` : ''}
        ${p.session ? `<button class="btn btn-ghost sm" data-pl="chat">${icon('chat', 13)}Talk to the planner</button>` : ''}
      </div>
    </section>`;
  const qs = p.questions.length
    ? `<section class="pl-sec"><h5>${icon('help', 13)}Questions for you <span class="count">${p.questions.length}</span></h5>
        <div class="q-list">${p.questions.map(questionHtml).join('')}</div>
        <button class="btn btn-primary q-send" id="q-send" data-pl="send"></button>
      </section>`
    : '';
  const files = p.files.length
    ? `<section class="pl-sec"><h5>${icon('file', 13)}Plan files</h5><div class="pl-files">${p.files
        .map((f) => `<button class="pl-file" data-open="${esc(f.path)}">${icon(f.name.startsWith('phase-') ? 'layers' : f.name === 'decisions.md' ? 'list' : 'book', 13)}<span>${esc(f.name.replace(/\.md$/, ''))}</span><em>${ago(f.at)}</em></button>`)
        .join('')}</div></section>`
    : '';
  const check = p.files.length ? `<section class="pl-sec"><h5>${icon('shield', 13)}Check</h5>${checkHtml(p.check)}</section>` : '';
  const asked = p.asked.length
    ? `<section class="pl-sec"><details><summary><h5>${icon('check', 13)}You decided · ${p.asked.length}</h5></summary><div class="asked">${p.asked
        .map((a) => `<div class="asked-row"><div>${esc(a.question)}</div><b>${esc(a.answer || 'left to the planner')}</b>${a.note ? `<em>${esc(a.note)}</em>` : ''}</div>`)
        .join('')}</div></details></section>`
    : '';
  const summary = p.summary ? `<section class="pl-sec"><h5>${icon('bot', 13)}Planner's last summary</h5><div class="md small">${md(p.summary)}</div></section>` : '';
  if (setHtml($('#plan-body'), head + qs + check + files + asked + summary)) applyDrafts();
  else countAnswers();
}

export function initPlan() {
  const panel = $('#panel-plan');
  panel.innerHTML = `<div class="plan-body" id="plan-body"></div>`;
  panel.addEventListener('change', (e) => {
    const r = e.target.closest('input[type=radio]');
    if (!r) return;
    const id = r.closest('.q-card').dataset.q;
    drafts[id] = { ...drafts[id], pick: r.value };
    r.closest('.q-card').classList.add('answered');
    if (r.value === '__other') r.closest('.q-card').querySelector('.q-note').focus();
    countAnswers();
  });
  panel.addEventListener('input', (e) => {
    const t = e.target.closest('[data-note]');
    if (!t) return;
    drafts[t.dataset.note] = { ...drafts[t.dataset.note], note: t.value };
    t.style.height = 'auto';
    t.style.height = Math.min(140, t.scrollHeight) + 'px';
    countAnswers();
  });
  panel.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.open) return store.openLog({ plan: b.dataset.open });
    const act = b.dataset.pl;
    if (act === 'start') startPlan();
    if (act === 'send') sendAnswers();
    if (act === 'chat') {
      store.selected = 'plan';
      store.tab = 'chat';
      store.emit();
    }
    if (act === 'check') {
      try {
        const r = await api('/api/plan/check', { v: store.data.version });
        toast(r.ok ? 'Check passed' : 'Check found errors', r.ok ? 'info' : 'error');
        store.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
    }
  });
}
