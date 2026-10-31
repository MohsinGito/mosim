import { $, api, clock, esc, icon, md, toast } from '../ui.js';
import { usd } from '../build/cost.js';

export const STEP = {
  queued: ['todo', 'Queued'], running: ['active', 'Working'], waiting: ['wait', 'Needs you'], done: ['done', 'Done'], failed: ['failed', 'Stopped'],
};
export const KIND = { character: 'Character', animation: 'Animation', studio: 'Studio', ask: 'Ask' };
export const stepChip = (s) => {
  const [cls, label] = STEP[s] ?? ['todo', s];
  return `<span class="chip chip-${cls}">${s === 'running' ? icon('loader', 11, 'spin') : ''}${label}</span>`;
};

function thread(items, live) {
  let html = '';
  let tools = [];
  const flush = () => {
    if (!tools.length) return;
    const names = [...new Set(tools.map((t) => t.name))].join(' · ');
    html += `<details class="tools-group"><summary class="tg-head">${icon('wrench', 13)}<span class="tg-count">${tools.length} tool${tools.length > 1 ? 's' : ''}</span><span class="tg-names">${esc(names)}</span>${icon('down', 14, 'chev')}</summary>
      <div class="tg-body" style="display:block">${tools.map((t) => `<details class="tool${t.error ? ' tool-err' : ''}"><summary><span class="tname">${esc(t.name)}</span><span class="tdetail">${esc(t.detail)}</span></summary>${t.result ? `<pre class="code">${esc(t.result)}</pre>` : ''}</details>`).join('')}</div></details>`;
    tools = [];
  };
  items.forEach((it, i) => {
    if (it.kind === 'tool') return tools.push(it);
    flush();
    if (it.kind === 'user' && i === 0) html += `<details class="task"><summary>${icon('file', 13)}<span>Task</span><span class="tdetail">${esc(it.text.trim().split('\n')[0])}</span></summary><div class="md">${md(it.text)}</div></details>`;
    else if (it.kind === 'user') html += `<div class="msg msg-user"><div class="bubble">${md(it.text)}</div><span class="avatar avatar-user">${icon('user', 13)}</span></div><div class="msg-time right">${clock(it.t)}</div>`;
    else html += `<div class="msg msg-bot"><span class="avatar avatar-bot">${icon('bot', 13)}</span><div class="bubble md">${md(it.text.replace(/^STATUS:.*$/im, ''))}</div></div><div class="msg-time">${clock(it.t)}</div>`;
  });
  flush();
  if (live) html += `<div class="typing"><span></span><span></span><span></span></div>`;
  return html;
}

// Mounts one job's chat into `el`; polls while it's on the page. Returns a stop function.
export function jobPanel(el, id, { onClose } = {}) {
  el.innerHTML = `
    <div class="chat-head" data-head></div>
    <div class="chat-list" data-list><div class="empty">${icon('loader', 22, 'spin')}<div>Loading…</div></div></div>
    <form class="composer" data-form>
      <div class="composer-box">
        <textarea rows="1" placeholder="Reply to the agent…" aria-label="Reply to the agent"></textarea>
        <button class="send" type="submit" aria-label="Send">${icon('send', 16)}</button>
      </div>
      <div class="composer-hint" data-hint></div>
    </form>`;
  const list = el.querySelector('[data-list]');
  const input = el.querySelector('textarea');
  let job = null;
  let sig = '';
  let timer = 0;
  input.addEventListener('input', () => ((input.style.height = 'auto'), (input.style.height = Math.min(160, input.scrollHeight) + 'px')));
  input.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), el.querySelector('[data-form]').requestSubmit()));
  el.querySelector('[data-form]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    try {
      await api('/api/jobs/say', { id, text });
      input.value = '';
      input.style.height = 'auto';
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'close') return onClose?.();
    try {
      await api('/api/jobs/stop', { id });
      toast('Agent stopped');
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  });

  async function load() {
    if (!el.isConnected) return;
    try {
      job = await api(`/api/job?id=${encodeURIComponent(id)}`);
    } catch (err) {
      list.innerHTML = `<div class="empty">${icon('alert', 22)}<div>${esc(err.message)}</div></div>`;
      return;
    }
    const live = job.step === 'running';
    el.querySelector('[data-head]').innerHTML = `
      <div class="chat-title">
        <span class="avatar avatar-bot">${icon('bot', 15)}</span>
        <div><div class="ct-main clip">${esc(job.title)}</div>
        <div class="ct-sub">${KIND[job.kind] ?? job.kind} · ${usd(job.cost)} · ${clock(job.created)}${job.note ? ` · ${esc(job.note)}` : ''}</div></div>
        ${stepChip(job.step)}
        ${live ? `<button class="btn btn-danger sm" data-act="stop">${icon('stop', 13)}Stop</button>` : ''}
        ${onClose ? `<button class="icon-btn" data-act="close" aria-label="Close">${icon('x', 16)}</button>` : ''}
      </div>`;
    input.disabled = live;
    el.querySelector('.send').disabled = live;
    el.querySelector('[data-hint]').innerHTML = live
      ? `${icon('loader', 12, 'spin')}${esc(job.last || 'Working…')}`
      : job.step === 'waiting' ? `${icon('help', 12)}The agent is waiting for your reply.` : `Continues this agent. <kbd>Enter</kbd> send`;
    const next = `${job.updated}:${job.messages.length}:${job.step}`;
    if (next !== sig) {
      sig = next;
      const near = list.scrollHeight - list.scrollTop - list.clientHeight < 80;
      list.innerHTML = job.messages.length ? thread(job.messages, live) : `<div class="empty">${icon(live ? 'loader' : 'chat', 22, live ? 'spin' : '')}<div>${live ? 'Starting the agent…' : 'No messages'}</div></div>`;
      if (near || !list.dataset.seen) list.scrollTop = list.scrollHeight;
      list.dataset.seen = '1';
    }
    clearTimeout(timer);
    timer = setTimeout(load, live ? 2000 : 6000);
  }
  load();
  return () => clearTimeout(timer);
}

let drawerStop = null;
export function openDrawer(id) {
  if (window.klin?.showJob) return window.klin.showJob(id);
  const d = $('#drawer');
  drawerStop?.();
  d.hidden = false;
  drawerStop = jobPanel(d, id, { onClose: closeDrawer });
}
export function closeDrawer() {
  if (window.klin?.showJob) return window.klin.showJob(null);
  drawerStop?.();
  drawerStop = null;
  $('#drawer').hidden = true;
}
