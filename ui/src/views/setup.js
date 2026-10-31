import { api, confirmBox, esc, icon, toast } from '../ui.js';

const LABEL = { ok: ['done', 'Ready'], update: ['wait', 'Update'], missing: ['failed', 'Missing'], old: ['failed', 'Too old'], 'signed-out': ['failed', 'Signed out'] };
let root;
let timer = 0;

export function mount(el) {
  root = el;
  el.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Settings</h1><p>Tools and keys for every game Klin runs. Keys live in one file: Klin's <code>.env</code>.</p></div>
      <span class="spacer"></span><button class="btn" data-layout>${icon('layers', 14)}Reset layout</button><button class="btn" data-refresh>${icon('refresh', 14)}Check again</button></div>
    <div data-sum></div>
    <div class="section-h"><h2>Tools</h2><span class="faint small">Claude and Codex track the latest release</span></div>
    <div class="card" data-tools></div>
    <div class="section-h"><h2>Keys</h2><span class="faint small">Shared by every script and agent Klin starts</span></div>
    <div class="card" data-keys></div>
  </div>`;
  el.addEventListener('click', onClick);
  el.addEventListener('submit', onKey);
}

export function show() {
  load(true);
}

async function load(fresh = false) {
  clearTimeout(timer);
  if (!root.isConnected || root.hidden) return;
  let s;
  try {
    s = await api(`/api/setup${fresh ? '?fresh=1' : ''}`);
  } catch (e) {
    return toast(e.message, 'error');
  }
  const bad = s.tools.filter((t) => ['missing', 'old', 'signed-out'].includes(t.status)).length + s.keys.filter((k) => !k.set).length;
  root.querySelector('[data-sum]').innerHTML = bad
    ? `<div class="banner bad">${icon('alert', 16)}<span><b>${bad} thing${bad > 1 ? 's' : ''} to fix.</b> Install what's missing and set the keys below.</span></div>`
    : `<div class="banner ok">${icon('check', 16)}<span><b>All set.</b> ${s.updates ? `${s.updates} update${s.updates > 1 ? 's' : ''} available.` : 'Everything is installed and up to date.'}</span></div>`;
  root.querySelector('[data-tools]').innerHTML = s.tools.map(toolRow).join('');
  root.querySelector('[data-keys]').innerHTML = s.keys.map(keyRow).join('');
  // Saved values fill the boxes, hidden until the eye is tapped.
  for (const k of s.keys.filter((x) => x.set)) {
    api('/api/setup/reveal', { id: k.id }).then((r) => {
      const input = root.querySelector(`[data-key="${k.id}"] input`);
      if (input && !input.value) input.value = r.value;
    }).catch(() => {});
  }
  if (s.tools.some((t) => t.running)) timer = setTimeout(() => load(true), 2500);
}

function toolRow(t) {
  const [cls, label] = LABEL[t.status] ?? ['todo', t.status];
  const ver = t.version ? `<span class="mono">${esc(t.version)}</span>` : '<span class="faint">not found</span>';
  const want = t.want === 'latest' ? `latest${t.latest ? ` <span class="mono">${esc(t.latest)}</span>` : ''}` : t.want === 'any' ? 'any' : `${esc(t.want)}+`;
  const action = t.running
    ? `<span class="chip chip-active">${icon('loader', 11, 'spin')}Installing</span>`
    : t.status === 'missing' || t.status === 'old' ? `<button class="btn btn-brand sm" data-install="${t.id}">${icon('download', 13)}Install</button>`
    : t.status === 'update' ? `<button class="btn sm" data-update="${t.id}">${icon('download', 13)}Update</button>`
    : '';
  const login = t.status === 'signed-out' && t.login ? `<div class="setup-cmd">Sign in from a terminal: <code>${esc(t.login)}</code> <button class="btn btn-ghost sm" data-copy="${esc(t.login)}">Copy</button></div>` : '';
  return `<div class="setup-row">
    <div class="setup-name"><b>${esc(t.name)}</b><em>${esc(t.for)}</em></div>
    <div class="setup-ver">${ver}<em>wants ${want}</em></div>
    <div class="setup-state"><span class="chip chip-${cls}">${label}</span>${t.auth ? `<em class="clip" title="${esc(t.auth.text)}">${t.auth.ok ? 'Signed in' : 'Signed out'}</em>` : ''}</div>
    <div class="setup-act">${action}</div>
    ${t.status !== 'ok' ? `<div class="setup-cmd">${esc(t.status === 'update' ? t.update ?? t.install : t.install)}</div>` : ''}${login}
    ${t.log && (t.running || t.status !== 'ok') ? `<pre class="code setup-log">${esc(t.log)}</pre>` : ''}
  </div>`;
}

function keyRow(k) {
  return `<form class="setup-row" data-key="${k.id}">
    <div class="setup-name"><b>${esc(k.name)}</b><em>${esc(k.for)} · <code>${k.id}</code></em></div>
    <div class="setup-key"><input class="input mono" name="value" type="password" autocomplete="off" spellcheck="false" placeholder="${k.set ? `from ${esc(k.from)}` : 'Paste key'}" aria-label="${esc(k.name)} key"><button class="btn k-eye" type="button" data-eye title="Show or hide" aria-label="Show or hide key">${icon('eye', 15)}</button></div>
    <div class="setup-state"><span class="chip chip-${k.set ? 'done' : 'failed'}">${k.set ? 'Set' : 'Missing'}</span></div>
    <div class="setup-act"><button class="btn sm" type="submit">${icon('key', 13)}Save</button><a class="btn btn-ghost sm" href="${esc(k.url)}" target="_blank" rel="noopener">${icon('external', 13)}Get key</a></div>
  </form>`;
}

async function onClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.refresh != null) return load(true);
  if (b.dataset.layout != null) return window.klin.resetLayout();
  if (b.dataset.eye != null) {
    const input = b.parentElement.querySelector('input');
    input.type = input.type === 'password' ? 'text' : 'password';
    b.classList.toggle('on', input.type === 'text');
    return;
  }
  if (b.dataset.copy) return navigator.clipboard.writeText(b.dataset.copy).then(() => toast('Copied'));
  const id = b.dataset.install ?? b.dataset.update;
  if (!id) return;
  const action = b.dataset.install ? 'install' : 'update';
  if (!(await confirmBox(`${action === 'install' ? 'Install' : 'Update'} ${id}?`, 'Runs the command shown on this Mac. You can watch its log here.', action === 'install' ? 'Install' : 'Update'))) return;
  try {
    await api('/api/setup/install', { id, action });
    load(true);
  } catch (err) {
    toast(err.message, 'error');
  }
}

async function onKey(e) {
  e.preventDefault();
  const f = e.target.closest('[data-key]');
  const value = f.elements.value.value.trim();
  if (!value) return f.elements.value.focus();
  try {
    await api('/api/setup/key', { id: f.dataset.key, value });
    toast("Key saved to Klin's .env");
    load(true);
  } catch (err) {
    toast(err.message, 'error');
  }
}
