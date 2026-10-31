import { $, clock, dur, esc, icon, setHtml, store } from '../ui.js';

export const usd = (n) => (n > 0 && n < 0.01 ? '<$0.01' : `$${(n ?? 0).toFixed(2)}`);
export const tk = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n ?? 0));
const KIND = { build: 'Build session', fix: 'Fix session', art: 'Art swap session', plan: 'Planner session', qa: 'Tester session', lead: 'Lead session', qafix: 'Fix session' };
// Gate checks are plain scripts; only its fix session costs money.
const STEPS = {
  phase: [
    { key: 'build', label: 'Build', icon: 'code', kinds: ['build'], note: 'Writes the code, briefs the art, integrates it.' },
    { key: 'art', label: 'Art', icon: 'sparkles', kinds: ['art'], note: 'Codex makes the images on your ChatGPT plan (no dollars). Claude cost here is only redo swaps.' },
    { key: 'gate', label: 'Gate', icon: 'shield', kinds: ['fix'], note: 'Typecheck, tests and build are free. Cost is the fix session, if one ran.' },
  ],
  plan: [{ key: 'plan', label: 'Planner', icon: 'book', kinds: ['plan'], note: 'Reads docs and research, writes the plan. Answers resume the same agent.' }],
  qa: [
    { key: 'test', label: 'Testers', icon: 'bug', kinds: ['qa'], note: 'Three testers run side by side.' },
    { key: 'lead', label: 'Lead', icon: 'shield', kinds: ['lead'], note: 'Checks every finding and writes qa-bugs.md.' },
    { key: 'qafix', label: 'Fix', icon: 'wrench', kinds: ['qafix'], note: 'Fixes the items you picked.' },
  ],
};
const stepsOf = (it) => STEPS[it.phase ? 'phase' : it.key];
const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
export const phaseCost = (p) => sum(p.sessions, (s) => s.cost);

function tokenTable(s) {
  const t = s.tokens;
  const rows = [
    ['Input', t.input, s.parts.input],
    ['Output', t.output, s.parts.output],
    ['Cache write', t.write5m + t.write1h, s.parts.write],
    ['Cache read', t.read, s.parts.read],
  ];
  const top = Math.max(...rows.map((r) => r[2]), 1e-9);
  return `<table class="ctable"><thead><tr><th>Tokens</th><th class="r">Count</th><th class="r">Cost</th><th></th></tr></thead><tbody>${rows
    .map(([n, c, d]) => `<tr><td>${n}</td><td class="r mono">${tk(c)}</td><td class="r mono">${usd(d)}</td><td class="cbar"><i style="width:${(d / top) * 100}%"></i></td></tr>`)
    .join('')}</tbody></table>`;
}

function sessionCard(s) {
  const ms = Date.parse(s.end) - Date.parse(s.start);
  const tools = Object.entries(s.toolCounts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  return `<div class="csession">
    <div class="cs-head"><span class="cs-kind">${KIND[s.kind] ?? s.kind}${s.kind === 'qa' ? ` · ${esc(s.phase)}` : ''}</span><span class="chip">${esc(s.model || '—')}</span><span class="spacer"></span><span class="cs-cost mono">${usd(s.cost)}</span></div>
    <div class="cs-meta"><span>${clock(s.start)} → ${clock(s.end)}</span><span>${dur(ms)}</span><span>${s.turns} turns</span><span>${s.tools} tools</span><span>context ${tk(s.context)}</span>${s.errors ? `<span class="warn">${s.errors} errors</span>` : ''}</div>
    ${tokenTable(s)}
    ${s.subagents ? `<div class="cs-sub">${icon('bot', 12)}${s.subagents} sub-agent${s.subagents > 1 ? 's' : ''} · ${usd(s.subagentCost)} (included)</div>` : ''}
    ${tools.length ? `<div class="cs-tools">${tools.map(([n, c]) => `<span>${esc(n)} ${c}</span>`).join('')}</div>` : ''}
    <button class="link" data-chat="${s.id}">Open this agent's chat</button>
  </div>`;
}

const meter = (label, pct) =>
  pct == null ? '' : `<div class="meter"><span>${label}</span><div class="mbar"><i class="${pct > 80 ? 'hot' : ''}" style="width:${Math.min(100, pct)}%"></i></div><span class="mono">${pct}%</span></div>`;

function codexRow(a) {
  const c = a.codex;
  if (!c) return `<div class="codex"><div class="cx-head"><span class="mono">${esc(a.slug)}</span><span class="faint">No Codex usage found</span></div></div>`;
  return `<div class="codex">
    <div class="cx-head"><span class="mono">${esc(a.slug)}</span><span class="chip">${esc(c.model)}</span><span class="spacer"></span><span class="mono">${tk(c.tokens.total)} tokens</span></div>
    <div class="cs-meta"><span>${tk(c.tokens.cached)} cached</span><span>${tk(c.tokens.output)} out</span><span>${esc(c.plan)} plan</span><span>${a.ended && a.started ? dur(a.ended - a.started) : 'running'}</span></div>
    ${meter('5h limit', c.fiveHour)}${meter('Week', c.week)}
  </div>`;
}

function stepBlock(p, st) {
  const ss = p.sessions.filter((s) => st.kinds.includes(s.kind));
  const cost = sum(ss, (s) => s.cost);
  const art = st.key === 'art' ? p.phase.art.flatMap((a) => [a, ...a.redos.map((r) => r.art)]) : [];
  const codexTok = sum(art, (a) => a.codex?.tokens.total ?? 0);
  return `<section class="cstep${store.costFocus === st.key ? ' focus' : ''}" id="cost-${st.key}">
    <header><span class="node-icon">${icon(st.icon, 14)}</span><div class="as-titles"><div class="as-title">${st.label}</div><div class="as-sub">${st.note}</div></div>
      <div class="cstep-total"><b class="mono">${usd(cost)}</b>${st.key === 'art' && codexTok ? `<em>+ ${tk(codexTok)} Codex tokens</em>` : `<em>${ss.length} session${ss.length === 1 ? '' : 's'}</em>`}</div></header>
    ${ss.map(sessionCard).join('')}
    ${art.map(codexRow).join('')}
    ${!ss.length && !art.length ? `<div class="faint small">Nothing spent on this step yet.</div>` : ''}
  </section>`;
}

function hero(p) {
  const total = phaseCost(p);
  const by = stepsOf(p).map((st) => ({ ...st, cost: sum(p.sessions.filter((s) => st.kinds.includes(s.kind)), (s) => s.cost) }));
  const ms = sum(p.sessions, (s) => Date.parse(s.end) - Date.parse(s.start));
  const tokens = sum(p.sessions, (s) => s.tokens.input + s.tokens.output + s.tokens.write5m + s.tokens.write1h + s.tokens.read);
  return `<section class="chero">
    <div class="eyebrow">${esc(p.title)}</div>
    <div class="chero-total mono">${usd(total)}</div>
    <div class="faint small">Claude, at API list price</div>
    <div class="stack">${total ? by.map((b) => (b.cost ? `<i class="st-${b.key}" style="flex:${b.cost}" title="${b.label} ${usd(b.cost)}"></i>` : '')).join('') : '<i class="st-none"></i>'}</div>
    <div class="stack-legend">${by.map((b) => `<button data-step="${b.key}"><i class="st-${b.key}"></i>${b.label}<b class="mono">${usd(b.cost)}</b></button>`).join('')}</div>
    <div class="cstats"><div><b class="mono">${p.sessions.length}</b><span>sessions</span></div><div><b class="mono">${sum(p.sessions, (s) => s.turns)}</b><span>turns</span></div><div><b class="mono">${tk(tokens)}</b><span>tokens</span></div><div><b class="mono">${dur(ms)}</b><span>agent time</span></div></div>
  </section>`;
}

function versionBlock(d) {
  const rows = [{ p: { n: 'plan', label: 'Plan' }, c: phaseCost(d.plan) }, ...d.phases.map((p) => ({ p: { n: p.n, label: `Phase ${p.n}` }, c: phaseCost(p) })), { p: { n: 'qa', label: 'QA' }, c: phaseCost(d.qa) }];
  const total = sum(rows, (r) => r.c);
  const top = Math.max(...rows.map((r) => r.c), 1e-9);
  return `<section class="cversion">
    <header><div class="as-title">${esc(d.version)} total</div><b class="mono">${usd(total)}</b></header>
    <div class="faint small">Klin's own count: ${usd(d.reportedCost)} (from finished sessions)</div>
    <div class="vbars">${rows
      .map(({ p, c }) => `<button class="vbar${p.n === store.selected ? ' on' : ''}" data-phase="${p.n}"><span>${p.label}</span><div><i style="width:${(c / top) * 100}%"></i></div><b class="mono">${c ? usd(c) : '—'}</b></button>`)
      .join('')}</div>
  </section>`;
}

export function initCost() {
  const panel = $('#panel-cost');
  panel.innerHTML = `<div class="cost-body" id="cost-body"></div>`;
  panel.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.step) store.costFocus = b.dataset.step;
    if (b.dataset.phase) store.selected = b.dataset.phase;
    if (b.dataset.chat) {
      store.chatPick = b.dataset.chat;
      store.tab = 'chat';
    }
    store.emit();
  });
}

export function renderCost() {
  const d = store.data;
  const p = store.item();
  if (!d) return;
  const html = (p ? hero(p) + stepsOf(p).map((st) => stepBlock(p, st)).join('') : '') + versionBlock(d);
  setHtml($('#cost-body'), html);
  if (store.costFocus && store.tab === 'cost') {
    $(`#cost-${store.costFocus}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    const f = store.costFocus;
    store.costFocus = null;
    setTimeout(() => $(`#cost-${f}`)?.classList.remove('focus'), 1600);
  }
}
