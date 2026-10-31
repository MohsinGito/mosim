import { ago, api, esc, icon } from '../ui.js';
import { usd } from '../build/cost.js';
import { KIND, jobPanel, stepChip } from './agent.js';

let root;
let stop = null;
let current = null;
let timer = 0;

export function mount(el) {
  root = el;
  el.innerHTML = `<div class="agents">
    <div class="agents-list">
      <div class="page-head pad"><div><h1>Agents</h1><p>Every agent Klin started outside a version run.</p></div><span class="spacer"></span><button class="btn btn-brand sm" onclick="klin.ask()">${icon('wand', 13)}Ask</button></div>
      <div data-list></div>
    </div>
    <div class="agents-chat" data-chat><div class="empty">${icon('bot', 28)}<div>Pick an agent</div><p>Its whole conversation shows here. Reply to keep it going.</p></div></div>
  </div>`;
}

export function show(el, [id]) {
  if (id && id !== current) {
    current = id;
    stop?.();
    const chat = root.querySelector('[data-chat]');
    chat.innerHTML = '';
    stop = jobPanel(chat, id);
  }
  load();
}

async function load() {
  clearTimeout(timer);
  const jobs = await api('/api/jobs').catch(() => []);
  root.querySelector('[data-list]').innerHTML = jobs.length
    ? jobs.map((j) => `<a class="job-row" href="#/agents/${j.id}" ${j.id === current ? 'aria-current="true"' : ''}>
        <span class="grow"><b class="clip">${esc(j.title)}</b><em class="clip">${KIND[j.kind] ?? j.kind} · ${usd(j.cost)} · ${j.step === 'running' ? esc(j.last ?? '') : ago(j.updated)}</em></span>${stepChip(j.step)}</a>`).join('')
    : `<div class="empty">${icon('bot', 26)}<div>No agents yet</div><p>Ask Klin, make a character or plan content to start one.</p></div>`;
  if (document.body.dataset.view === 'agents') timer = setTimeout(load, 4000);
}
