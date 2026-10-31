import { $, api, clock, esc, icon, md, setHtml, store, toast } from '../ui.js';

const KIND = { build: 'Build', fix: 'Fix', art: 'Art redo', plan: 'Planner', qa: 'Tester', lead: 'Lead', qafix: 'QA fix' };
const kindLabel = (x) => (x.kind === 'qa' ? `Tester ${x.phase}` : KIND[x.kind] ?? x.kind);
const c = { key: null, picked: null, session: null, mtime: null, items: [], open: new Set(), pending: null, loading: false };

export function initChat() {
  const panel = $('#panel-chat');
  panel.innerHTML = `
    <div class="chat-head" id="chat-head"></div>
    <div class="chat-list" id="chat-list"></div>
    <form class="composer" id="composer">
      <div class="composer-box">
        <textarea id="chat-input" rows="1" placeholder="Message the agent…" aria-label="Message the agent"></textarea>
        <button class="send" type="submit" aria-label="Send">${icon('send', 16)}</button>
      </div>
      <div class="composer-hint" id="chat-hint"></div>
    </form>`;
  const input = $('#chat-input');
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(160, input.scrollHeight) + 'px';
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      $('#composer').requestSubmit();
    }
  });
  $('#composer').addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !c.session) return;
    try {
      await api('/api/message', { v: store.data.version, session: c.session, text });
      c.pending = { text, at: Date.now() };
      input.value = '';
      input.style.height = 'auto';
      drawList(true);
      store.refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
  $('#chat-list').addEventListener('click', (e) => {
    const head = e.target.closest('[data-g]');
    if (!head) return;
    const g = head.dataset.g;
    c.open.has(g) ? c.open.delete(g) : c.open.add(g);
    head.parentElement.classList.toggle('open');
  });
}

function sessionsOf(it) {
  return [...(it?.sessions ?? [])].reverse();
}

// A Klin session that wrote in the last two minutes is still working.
function liveState(s) {
  const d = store.data;
  if (!s) return 'idle';
  if (s.chatting) return 'answering';
  if (d.runner && d.now - Date.parse(s.end) < 120_000) return 'live';
  return 'idle';
}

export function renderChat() {
  const d = store.data;
  const p = store.item();
  if (p?.key !== c.key) {
    c.key = p?.key ?? null;
    c.picked = null;
    c.open.clear();
  }
  if (store.chatPick) {
    c.picked = store.chatPick;
    store.chatPick = null;
  }
  const list = sessionsOf(p);
  const s = list.find((x) => x.id === c.picked) ?? list[0] ?? null;
  if (s?.id !== c.session) {
    c.session = s?.id ?? null;
    c.items = [];
    c.mtime = null;
    c.pending = null;
    load();
  }
  const state = liveState(s);
  const head = p
    ? `<div class="chat-title">
        <span class="avatar avatar-bot">${icon('bot', 15)}</span>
        <div><div class="ct-main">${esc(p.title)}</div>
        <div class="ct-sub">${s ? `${esc(s.model || 'agent')} · started ${clock(s.start)}` : 'No agent session yet'}</div></div>
        <span class="chip chip-${state === 'idle' ? 'todo' : 'active'}">${state === 'idle' ? 'Idle' : `${icon('loader', 11, 'spin')}${state === 'live' ? 'Working' : 'Answering'}`}</span>
      </div>
      <div class="chat-tools">
        ${list.length ? `<label class="select-wrap sm"><span class="sr-only">Session</span><select id="chat-session">${list
          .map((x) => `<option value="${x.id}" ${x.id === s?.id ? 'selected' : ''}>${kindLabel(x)} · ${clock(x.start)} · ${x.turns} turns</option>`)
          .join('')}</select></label>` : ''}
        ${state === 'answering' ? `<button class="btn btn-danger sm" id="chat-stop">${icon('stop', 13)}Stop agent</button>` : ''}
      </div>`
    : `<div class="chat-title"><div class="ct-main">Pick a node on the canvas</div></div>`;
  if (setHtml($('#chat-head'), head)) bindHead(s);
  const busy = store.busy();
  const blocked = busy || (!s && 'No agent here yet. Start this stage first.');
  $('#chat-input').disabled = !!blocked;
  $('#composer .send').disabled = !!blocked;
  setHtml($('#chat-hint'), blocked
    ? `${icon('alert', 12)}${esc(blocked)}`
    : `Continues this agent. <kbd>Enter</kbd> send · <kbd>⇧ Enter</kbd> new line`);
  c.state = state;
  if (!c.items.length && !c.loading) drawList();
}

function bindHead(s) {
  $('#chat-session')?.addEventListener('change', (e) => {
    c.picked = e.target.value;
    renderChat();
  });
  $('#chat-stop')?.addEventListener('click', async () => {
    try {
      await api('/api/chat/stop', { session: s.id });
      toast('Agent stopped');
      store.refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

async function load() {
  if (!c.session || c.loading) return;
  c.loading = true;
  const id = c.session;
  try {
    const r = await api(`/api/session?id=${encodeURIComponent(id)}`);
    if (id !== c.session) return;
    if (r.mtime !== c.mtime) {
      c.mtime = r.mtime;
      c.items = r.items;
      if (c.pending && r.items.some((i) => i.kind === 'user' && i.text.trim() === c.pending.text)) c.pending = null;
      drawList();
    }
  } catch (err) {
    console.warn(err);
  } finally {
    c.loading = false;
  }
}

export function tickChat() {
  if (store.tab !== 'chat' && c.state === 'idle') return;
  if (c.state !== 'idle' || c.pending) load();
}

const firstLine = (s) => s.trim().split('\n')[0];

function toolRow(t) {
  return `<details class="tool${t.error ? ' tool-err' : ''}">
    <summary><span class="tname">${esc(t.name)}</span><span class="tdetail">${esc(t.detail)}</span>${t.error ? `<span class="terr">error</span>` : t.result == null ? icon('loader', 12, 'spin') : ''}</summary>
    ${t.result ? `<pre class="code">${esc(t.result)}</pre>` : ''}
  </details>`;
}

function groupHtml(tools, key, last) {
  const counts = {};
  tools.forEach((t) => (counts[t.name] = (counts[t.name] ?? 0) + 1));
  const errors = tools.filter((t) => t.error).length;
  const names = Object.entries(counts).map(([n, k]) => `${esc(n)}${k > 1 ? ` ×${k}` : ''}`).join(' · ');
  const tail = last ? tools.at(-1) : null;
  return `<div class="tools-group${c.open.has(key) ? ' open' : ''}">
    <button class="tg-head" data-g="${key}" type="button">${icon('wrench', 13)}<span class="tg-count">${tools.length} tool${tools.length > 1 ? 's' : ''}</span><span class="tg-names">${names}</span>${errors ? `<span class="terr">${errors} err</span>` : ''}${icon('down', 14, 'chev')}</button>
    ${tail ? `<div class="tg-last">${icon('loader', 12, 'spin')}<span class="tname">${esc(tail.name)}</span><span class="tdetail">${esc(tail.detail)}</span></div>` : ''}
    <div class="tg-body">${tools.map(toolRow).join('')}</div>
  </div>`;
}

function drawList(forceBottom = false) {
  const el = $('#chat-list');
  if (!el) return;
  const near = forceBottom || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  if (!c.session) {
    el.innerHTML = `<div class="empty">${icon('chat', 28)}<div>No conversation yet</div><p>When an agent runs here, its work shows up as it happens.</p></div>`;
    return;
  }
  if (!c.items.length && !c.pending) {
    el.innerHTML = c.mtime == null && c.loading ? `<div class="empty">${icon('loader', 22, 'spin')}<div>Loading conversation…</div></div>` : `<div class="empty">${icon('chat', 28)}<div>Nothing said yet</div></div>`;
    return;
  }
  let html = '';
  let tools = [];
  let gi = 0;
  const live = c.state !== 'idle';
  const flush = (isLast) => {
    if (!tools.length) return;
    html += groupHtml(tools, `g${gi++}`, isLast && live);
    tools = [];
  };
  c.items.forEach((it, i) => {
    if (it.kind === 'tool') return tools.push(it);
    flush(false);
    if (it.kind === 'user' && i === 0) {
      html += `<details class="task"><summary>${icon('file', 13)}<span>Task from Klin</span><span class="tdetail">${esc(firstLine(it.text))}</span></summary><div class="md">${md(it.text)}</div></details>`;
    } else if (it.kind === 'user') {
      html += `<div class="msg msg-user"><div class="bubble">${md(it.text)}</div><span class="avatar avatar-user">${icon('user', 13)}</span></div><div class="msg-time right">${clock(it.t)}</div>`;
    } else {
      html += `<div class="msg msg-bot"><span class="avatar avatar-bot">${icon('bot', 13)}</span><div class="bubble md">${md(it.text)}</div></div><div class="msg-time">${clock(it.t)}</div>`;
    }
  });
  flush(true);
  if (c.pending) html += `<div class="msg msg-user pending"><div class="bubble">${md(c.pending.text)}</div><span class="avatar avatar-user">${icon('user', 13)}</span></div><div class="msg-time right">Sending…</div>`;
  if (live) html += `<div class="typing"><span></span><span></span><span></span></div>`;
  el.innerHTML = html;
  if (near) el.scrollTop = el.scrollHeight;
}
