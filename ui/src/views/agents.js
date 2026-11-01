import { ago, api, confirmBox, esc, icon, toast } from '../ui.js';
import { usd } from '../build/cost.js';
import { termPanel } from '../panels/term';
import { KIND, stepChip } from './agent.js';

const tok = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${Math.round(n / 1e3)}k` : String(n));

// Which terminals were open, and which was in front: they come back when the panel does.
const TABS = 'klin.agent.tabs';
const saved = () => {
  try {
    return JSON.parse(localStorage.getItem(TABS) ?? '') ?? {};
  } catch {
    return {};
  }
};

// The Agents panel: every session on the left, open terminals as tabs on the right.
export function agentDock(el) {
  el.classList.add('agent-dock');
  el.innerHTML = `<div class="agents-side">
      <div class="agents-bar"><span data-count></span><button class="btn btn-brand sm" data-new>${icon('plus', 13)}New</button></div>
      <div class="agents-list" data-list></div>
    </div>
    <div class="agents-main">
      <div class="term-tabs" role="tablist" data-tabs></div>
      <div class="term-stack" data-stack></div>
    </div>`;
  const $ = (s) => el.querySelector(s);
  const tabs = new Map(); // id -> { box, term }
  let active = null;
  let jobs = [];
  let timer = 0;
  let disposed = false;

  const title = (id) => jobs.find((j) => j.id === id)?.title ?? 'Terminal';
  const remember = () => localStorage.setItem(TABS, JSON.stringify({ open: [...tabs.keys()], active }));

  function drawTabs() {
    $('[data-tabs]').innerHTML = [...tabs.keys()].map((id) => `
      <div class="term-tab" role="tab" tabindex="0" aria-selected="${id === active}" data-tab="${esc(id)}" title="${esc(title(id))}">
        <span class="clip">${esc(title(id))}</span>
        <button class="icon-btn" data-close="${esc(id)}" aria-label="Close terminal" title="Close terminal">${icon('x', 12)}</button>
      </div>`).join('');
    if (!tabs.size) $('[data-stack]').innerHTML = `<div class="empty">${icon('terminal', 26)}<div>No terminal open</div></div>`;
  }

  function drawList() {
    $('[data-count]').textContent = `${jobs.length} session${jobs.length === 1 ? '' : 's'}`;
    $('[data-list]').innerHTML = jobs.length
      ? jobs.map((j) => `<div class="job-row session" role="button" tabindex="0" data-job="${esc(j.id)}"${j.id === active ? ' aria-current="true"' : ''}>
          <span class="grow"><b class="clip">${esc(j.title)}</b>
            <em class="clip">${j.step === 'running' && j.last ? esc(j.last) : `${KIND[j.kind] ?? j.kind} · ${ago(j.updated)}`}</em>
            <span class="stats"><span>${usd(j.cost)}</span>${j.stats ? `<span>${j.stats.turns} turn${j.stats.turns === 1 ? '' : 's'}</span><span>${tok(j.stats.tokens)} tokens</span><span>${tok(j.stats.context)} context</span>` : ''}</span></span>
          ${stepChip(j.step, j.kind)}
          ${j.step === 'running' ? `<button class="icon-btn del" data-stop="${esc(j.id)}" aria-label="Stop agent" title="Stop agent">${icon('stop', 14)}</button>` : ''}
          <button class="icon-btn del" data-del="${esc(j.id)}" aria-label="Delete session" title="Delete session">${icon('trash', 14)}</button></div>`).join('')
      : `<div class="empty">${icon('terminal', 26)}<div>No sessions yet</div></div>`;
  }

  async function list() {
    clearTimeout(timer);
    jobs = await api('/api/jobs').catch(() => jobs);
    if (disposed) return;
    // A blank terminal nobody typed in is dropped by the server once it's closed.
    for (const id of [...tabs.keys()]) if (!jobs.some((j) => j.id === id) && id !== active) close(id);
    drawList();
    drawTabs();
    timer = setTimeout(list, 4000);
  }

  // Brings a session's terminal to the front, opening its tab if needed.
  function show(id) {
    if (!id) return;
    if (!tabs.has(id)) {
      const box = document.createElement('div');
      box.className = 'agent-chat';
      if (!tabs.size) $('[data-stack]').replaceChildren();
      $('[data-stack]').append(box);
      tabs.set(id, { box, term: termPanel(box, id) });
    }
    active = id;
    for (const [k, t] of tabs) t.box.hidden = k !== id;
    tabs.get(id).term.focus();
    remember();
    drawTabs();
    drawList();
  }

  function close(id) {
    const t = tabs.get(id);
    if (!t) return;
    t.term.close();
    t.box.remove();
    tabs.delete(id);
    if (active === id) {
      active = null;
      const next = [...tabs.keys()].at(-1);
      if (next) return show(next);
    }
    remember();
    drawTabs();
    drawList();
  }

  async function blank() {
    try {
      const { id } = await api('/api/jobs/new', {});
      jobs = [{ id, title: 'New session' }, ...jobs];
      show(id);
      list();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  el.addEventListener('click', async (e) => {
    const shut = e.target.closest('[data-close]');
    if (shut) return close(shut.dataset.close);
    const tab = e.target.closest('[data-tab]');
    if (tab) return show(tab.dataset.tab);
    const stop = e.target.closest('[data-stop]');
    if (stop) {
      try {
        await api('/api/jobs/stop', { id: stop.dataset.stop });
        toast('Agent stopped');
        list();
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    const del = e.target.closest('[data-del]');
    if (del) {
      if (!(await confirmBox('Delete this session?', 'It leaves the list and its terminal closes. This can\'t be undone.', 'Delete', true))) return;
      try {
        close(del.dataset.del);
        await api('/api/jobs/delete', { id: del.dataset.del });
        list();
      } catch (err) {
        toast(err.message, 'error');
      }
      return;
    }
    const row = e.target.closest('[data-job]');
    if (row) return show(row.dataset.job);
    if (e.target.closest('[data-new]')) blank();
  });
  // Middle-click closes a tab, as in a browser.
  el.addEventListener('auxclick', (e) => {
    const tab = e.button === 1 && e.target.closest('[data-tab]');
    if (tab) close(tab.dataset.tab);
  });
  el.addEventListener('keydown', (e) => {
    const row = e.target.closest?.('[data-job], [data-tab]');
    if (row && e.target === row && (e.key === 'Enter' || e.key === ' ')) (e.preventDefault(), show(row.dataset.job ?? row.dataset.tab));
  });

  // Opening the panel brings back the terminals that were open; with none, a fresh one.
  async function start(want) {
    jobs = await api('/api/jobs').catch(() => []);
    if (disposed) return;
    const s = saved();
    const known = (id) => jobs.some((j) => j.id === id);
    for (const id of (s.open ?? []).filter(known)) show(id);
    if (want) show(want);
    else if (known(s.active)) show(s.active);
    if (!tabs.size) await blank();
    list();
  }

  return {
    start,
    show,
    dispose: () => {
      disposed = true;
      clearTimeout(timer);
      for (const t of tabs.values()) t.term.close();
      tabs.clear();
    },
  };
}
