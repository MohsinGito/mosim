// Projects, like an editor's Open Recent: the switcher atop the Project panel, the ⌘O picker, and the welcome page.
import { ago, api, esc, icon, klinMark, toast } from '../ui.js';

type Project = { path: string; name: string; opened: number; branch: string };
type Overview = { current: string | null; home: string; canBrowse: boolean; recent: Project[] };
type Folder = { path: string; name: string; game: boolean };
type Spot = { path: string; exists: boolean; game: string | null; name: string };
type Item =
  | { kind: 'project'; p: Project; current?: boolean }
  | { kind: 'folder'; f: Folder }
  | { kind: 'here'; path: string }
  | { kind: 'action'; id: 'browse' | 'setup' | 'path'; label: string; hint: string; ic: string };

let home = '';
export const tilde = (p: string) => (home && (p === home || p.startsWith(home + '/')) ? '~' + p.slice(home.length) : p);

// A steady colour per project, so the eye finds it before the name.
const hue = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 360;
const initials = (n: string) => (n.match(/\b[\p{L}\p{N}]/gu) ?? [n[0] ?? '?']).slice(0, 2).join('').toUpperCase();
export const avatar = (name: string, size = 28) =>
  `<span class="pj-av" style="--h:${hue(name)};--s:${size}px" aria-hidden="true">${esc(initials(name))}</span>`;

const overview = async (): Promise<Overview> => {
  const o: Overview = await api('/api/projects');
  home = o.home;
  return o;
};

// Subsequence match: every typed letter in order; tighter and earlier matches rank higher.
function score(q: string, s: string) {
  if (!q) return 1;
  const t = s.toLowerCase();
  let at = -1, gaps = 0;
  for (const c of q.toLowerCase()) {
    const i = t.indexOf(c, at + 1);
    if (i < 0) return 0;
    gaps += i - at - 1;
    at = i;
  }
  return 1 / (1 + gaps + t.indexOf(q[0].toLowerCase()) * 0.1);
}
const isPath = (q: string) => /^(~|\/|\.)/.test(q);

// Open a project: the server restarts on it, then the page reloads into it.
export async function switchTo(path: string, opts: { setup?: boolean; name?: string } = {}) {
  let r: { path: string; name: string; same: boolean; log?: string };
  try {
    r = await api('/api/projects/open', { path, ...opts });
  } catch (e) {
    toast((e as Error).message, 'error');
    return false;
  }
  closePalette();
  if (r.same) return toast(`${r.name} is already open`), true;
  const veil = document.createElement('div');
  veil.className = 'pj-veil';
  veil.innerHTML = `<div class="pj-veil-card">
    <div class="pj-veil-mark">${klinMark(44)}</div>
    <div class="pj-veil-name">${avatar(r.name, 22)}<b>${esc(r.name)}</b></div>
    <div class="pj-veil-path">${esc(tilde(r.path))}</div>
    <div class="pj-veil-bar"><i></i></div>
    <div class="pj-veil-note">Opening…</div>
  </div>`;
  document.body.append(veil);
  const t0 = Date.now();
  const wait = async () => {
    const p = await fetch('/api/project').then((x) => x.json()).catch(() => null);
    if (p?.game === r.path) return location.replace('/');
    // Still the old server answering: did the new one die?
    const o = p ? await fetch('/api/projects/opening').then((x) => x.json()).catch(() => null) : null;
    const failed = o?.path === r.path ? o.failed : null;
    if (failed || Date.now() - t0 > 45_000) {
      veil.querySelector('.pj-veil-note')!.innerHTML = `<span class="pj-bad">${icon('alert', 13)} ${esc(r.name)} didn't start.</span>
        ${failed ? `<pre class="pj-veil-err">${esc(failed)}</pre>` : ''}<div>Log: <code>${esc(r.log ?? '')}</code> · click to close</div>`;
      veil.querySelector('.pj-veil-bar')!.remove();
      veil.onclick = () => veil.remove();
      return;
    }
    setTimeout(wait, 300);
  };
  setTimeout(wait, 400);
  return true;
}

// ── The picker ────────────────────────────────────────────────────────────────

let pal: { el: HTMLElement; close: () => void } | null = null;
export const closePalette = () => pal?.close();

export async function openPalette(start: 'open' | 'setup' = 'open', folder?: Spot) {
  if (pal) return pal.el.querySelector('input')?.focus();
  const o = await overview().catch(() => null);
  if (!o) return toast('Klin server is offline', 'error');
  const scrim = document.createElement('div');
  scrim.className = 'pj-scrim';
  scrim.innerHTML = `<div class="pj-pal" role="dialog" aria-label="Open project"></div>`;
  const box = scrim.querySelector<HTMLElement>('.pj-pal')!;
  document.body.append(scrim);
  const back = document.activeElement as HTMLElement | null;
  const close = () => {
    scrim.classList.add('out');
    setTimeout(() => scrim.remove(), 120);
    document.removeEventListener('keydown', keys, true);
    pal = null;
    back?.focus?.();
  };
  pal = { el: scrim, close };
  scrim.addEventListener('mousedown', (e) => e.target === scrim && close());

  let intent: 'open' | 'setup' = start;
  let query = start === 'setup' ? '~/' : '';
  // Setting up always takes a folder; opening takes a path once it looks like one.
  const pathMode = () => intent === 'setup' || isPath(query);
  let items: Item[] = [];
  let sel = 0;
  let folders: Folder[] = [];
  let seq = 0;
  let step: 'list' | 'setup' = 'list';
  let target: Spot | null = null;

  const list = () => box.querySelector<HTMLElement>('.pj-items')!;
  const input = () => box.querySelector<HTMLInputElement>('.pj-q')!;

  function build(): Item[] {
    const finder: Item[] = o!.canBrowse ? [{ kind: 'action', id: 'browse', label: intent === 'setup' ? 'Choose a folder in Finder…' : 'Open folder…', hint: 'Finder', ic: 'folder' }] : [];
    if (pathMode()) {
      const here: Item[] = query.length > 1 ? [{ kind: 'here', path: query }] : [];
      // Setting up wants folders that aren't projects yet; opening wants the ones that are (the server's order).
      const fs = intent === 'setup' ? [...folders].sort((x, y) => Number(x.game) - Number(y.game)) : folders;
      return [...here, ...finder, ...fs.map((f): Item => ({ kind: 'folder', f }))];
    }
    const proj = o!.recent
      .map((p) => ({ p, s: Math.max(score(query, p.name), score(query, tilde(p.path)) * 0.8) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => (query ? b.s - a.s : 0))
      .map(({ p }): Item => ({ kind: 'project', p, current: p.path === o!.current }));
    const acts: Item[] = [
      ...finder,
      ...(intent === 'open' ? [{ kind: 'action', id: 'setup', label: 'Set up a new project…', hint: 'Any game folder', ic: 'plus' } as Item] : []),
      { kind: 'action', id: 'path', label: 'Type a path…', hint: '~/…', ic: 'terminal' },
    ];
    return [...(intent === 'setup' ? [] : proj), ...acts.filter((a) => a.kind === 'action' && score(query, a.label) > 0)];
  }

  function row(it: Item, i: number) {
    const on = i === sel ? ' on' : '';
    if (it.kind === 'project') {
      const p = it.p;
      return `<div class="pj-item${on}${it.current ? ' current' : ''}" data-i="${i}" role="option" aria-selected="${!!on}">
        ${avatar(p.name)}
        <span class="pj-main"><b>${esc(p.name)}</b><em>${esc(tilde(p.path))}</em></span>
        ${p.branch ? `<span class="pj-chip">${icon('branch', 11)}${esc(p.branch)}</span>` : ''}
        <span class="pj-meta">${it.current ? '<span class="pj-open-dot"></span>Open' : esc(ago(p.opened))}</span>
        ${it.current ? '' : `<button class="pj-x" data-forget="${esc(p.path)}" title="Remove from recent" aria-label="Remove ${esc(p.name)} from recent">${icon('x', 12)}</button>`}
      </div>`;
    }
    if (it.kind === 'folder') {
      const f = it.f;
      return `<div class="pj-item${on}" data-i="${i}" role="option">
        <span class="pj-ic${f.game ? ' game' : ''}">${icon(f.game ? 'gamepad' : 'folder', 15)}</span>
        <span class="pj-main"><b>${esc(f.name)}</b><em>${esc(tilde(f.path))}</em></span>
        <span class="pj-meta">${f.game ? '<span class="pj-chip pj-chip-on">Klin project</span>' : 'Set up'}</span>
      </div>`;
    }
    if (it.kind === 'here')
      return `<div class="pj-item${on}" data-i="${i}" role="option">
        <span class="pj-ic">${icon('right', 15)}</span>
        <span class="pj-main"><b>${intent === 'setup' ? 'Set up' : 'Open'} ${esc(it.path)}</b><em>This folder</em></span>
        <span class="pj-meta"><kbd>↵</kbd></span>
      </div>`;
    return `<div class="pj-item pj-act${on}" data-i="${i}" role="option">
      <span class="pj-ic">${icon(it.ic, 15)}</span>
      <span class="pj-main"><b>${esc(it.label)}</b></span>
      <span class="pj-meta">${esc(it.hint)}</span>
    </div>`;
  }

  function drawList() {
    items = build();
    sel = Math.min(sel, Math.max(0, items.length - 1));
    let html = '';
    let group = '';
    items.forEach((it, i) => {
      const g = it.kind === 'project' ? 'Recent projects' : it.kind === 'action' ? (intent === 'setup' ? 'Choose a folder' : 'Open') : 'Folders';
      if (g !== group && it.kind !== 'here') html += `<div class="pj-group">${g}</div>`;
      if (it.kind !== 'here') group = g;
      html += row(it, i);
    });
    if (!items.length)
      html = `<div class="pj-empty">${pathMode() ? `No folders match <code>${esc(query)}</code>` : `No project matches “${esc(query)}”. Type a path like <code>~/games</code>.`}</div>`;
    list().innerHTML = html;
    list().querySelector('.on')?.scrollIntoView({ block: 'nearest' });
  }

  async function fetchFolders() {
    const n = ++seq;
    const r: Folder[] = await api(`/api/projects/complete?q=${encodeURIComponent(query)}`).catch(() => []);
    if (n !== seq) return;
    folders = r;
    drawList();
  }

  function drawShell() {
    step = 'list';
    box.innerHTML = `
      <div class="pj-search">
        ${icon(pathMode() ? 'folder' : 'grid', 15)}
        ${intent === 'setup' ? '<span class="pj-mode">New project</span>' : ''}
        <input class="pj-q" spellcheck="false" autocomplete="off" placeholder="${intent === 'setup' ? 'Folder to set up, e.g. ~/games/my-game' : 'Search projects, or type a path…'}" value="${esc(query)}" />
        <kbd>esc</kbd>
      </div>
      <div class="pj-items" role="listbox"></div>
      <div class="pj-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>↵</kbd> open</span><span><kbd>tab</kbd> complete path</span><span class="pj-sp"></span><span>${icon('terminal', 11)} <code>klin</code> in a folder opens it</span></div>`;
    const q = input();
    q.addEventListener('input', () => {
      const was = pathMode();
      query = q.value;
      sel = 0;
      if (pathMode() !== was) box.querySelector('.pj-search .ic')!.outerHTML = icon(pathMode() ? 'folder' : 'grid', 15);
      if (pathMode()) void fetchFolders();
      drawList();
    });
    list().addEventListener('mousemove', (e) => {
      const r = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      if (r && Number(r.dataset.i) !== sel) {
        sel = Number(r.dataset.i);
        list().querySelectorAll('.pj-item').forEach((x) => x.classList.toggle('on', x === r));
      }
    });
    list().addEventListener('click', async (e) => {
      const x = (e.target as HTMLElement).closest<HTMLElement>('[data-forget]');
      if (x) {
        e.stopPropagation();
        o!.recent = await api('/api/projects/forget', { path: x.dataset.forget });
        return drawList();
      }
      const r = (e.target as HTMLElement).closest<HTMLElement>('[data-i]');
      if (r) void choose(items[Number(r.dataset.i)]);
    });
    drawList();
    if (pathMode()) void fetchFolders();
    requestAnimationFrame(() => (q.focus(), q.setSelectionRange(q.value.length, q.value.length)));
  }

  const setPath = (p: string) => {
    query = p;
    input().value = p;
    input().dispatchEvent(new Event('input'));
    input().focus();
  };

  // A folder was picked: open its project, or offer to set one up.
  async function pick(path: string) {
    const s: Spot = await api('/api/projects/inspect', { path }).catch((e) => (toast(e.message, 'error'), null));
    if (!s) return;
    if (!s.exists) return toast(`No folder at ${tilde(s.path)}`, 'error');
    if (s.game) return void switchTo(s.game);
    target = s;
    drawSetup();
  }

  async function choose(it?: Item) {
    if (!it) return;
    if (it.kind === 'project') return void (it.current ? close() : switchTo(it.p.path));
    if (it.kind === 'folder') return pick(it.f.path);
    if (it.kind === 'here') return pick(it.path);
    if (it.id === 'path') return setPath(query && pathMode() ? query : '~/');
    if (it.id === 'setup') {
      intent = 'setup';
      query = '~/';
      return drawShell();
    }
    box.classList.add('busy');
    const s: Spot | null = await api('/api/projects/browse', {}).catch(() => null);
    box.classList.remove('busy');
    window.focus();
    if (!s) return input()?.focus();
    if (s.game) return void switchTo(s.game);
    target = s;
    drawSetup();
  }

  function drawSetup() {
    step = 'setup';
    const s = target!;
    box.innerHTML = `
      <div class="pj-setup">
        <div class="pj-setup-head">
          <button class="icon-btn pj-back" aria-label="Back">${icon('left', 16)}</button>
          <div><h3>Set up Klin</h3><p>Turns this folder into a Klin project.</p></div>
        </div>
        <div class="pj-setup-folder">${icon('folder', 15)}<span>${esc(tilde(s.path))}</span></div>
        <label class="pj-field"><span>Project name</span>
          <div class="pj-name-row"><span class="pj-name-av">${avatar(s.name || '?', 30)}</span><input class="pj-name" value="${esc(s.name)}" spellcheck="false" autocomplete="off" /></div>
        </label>
        <ul class="pj-setup-notes">
          <li>${icon('file', 13)}<span>Adds <code>.klin/klin.json</code>, ignored by git. Nothing else in the folder changes.</span></li>
          <li>${icon('settings', 13)}<span>Dev servers, QA and art paths start from defaults; edit the file any time.</span></li>
        </ul>
        <div class="pj-setup-foot">
          <button class="btn btn-ghost pj-back">Back</button>
          <button class="btn btn-brand pj-go">${icon('sparkles', 14)}Set up &amp; open</button>
        </div>
      </div>`;
    const name = box.querySelector<HTMLInputElement>('.pj-name')!;
    name.addEventListener('input', () => (box.querySelector('.pj-name-av')!.innerHTML = avatar(name.value.trim() || '?', 30)));
    box.querySelectorAll<HTMLElement>('.pj-back').forEach((b) => (b.onclick = drawShell));
    const go = box.querySelector<HTMLButtonElement>('.pj-go')!;
    go.onclick = async () => {
      if (!name.value.trim()) return name.focus();
      go.disabled = true;
      go.innerHTML = `${icon('loader', 14, 'spin')}Setting up…`;
      if (!(await switchTo(s.path, { setup: true, name: name.value.trim() }))) {
        go.disabled = false;
        go.innerHTML = `${icon('sparkles', 14)}Set up &amp; open`;
      }
    };
    requestAnimationFrame(() => (name.focus(), name.select()));
  }

  function keys(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (step === 'setup') return drawShell();
      if (intent === 'setup' && start === 'open') return ((intent = 'open'), (query = ''), drawShell());
      return close();
    }
    if (step === 'setup') {
      if (e.key === 'Enter' && (e.target as HTMLElement).matches('.pj-name')) (e.preventDefault(), box.querySelector<HTMLElement>('.pj-go')?.click());
      return;
    }
    const move = (d: number) => {
      e.preventDefault();
      if (!items.length) return;
      sel = (sel + d + items.length) % items.length;
      drawList();
    };
    if (e.key === 'ArrowDown' || (e.ctrlKey && e.key === 'n')) move(1);
    else if (e.key === 'ArrowUp' || (e.ctrlKey && e.key === 'p')) move(-1);
    else if (e.key === 'Enter') (e.preventDefault(), void choose(items[sel]));
    else if (e.key === 'Tab' && pathMode()) {
      e.preventDefault();
      const it = items[sel];
      const f = it?.kind === 'folder' ? it.f : items.find((x): x is Extract<Item, { kind: 'folder' }> => x.kind === 'folder')?.f;
      if (f) setPath(tilde(f.path) + '/');
    }
  }
  document.addEventListener('keydown', keys, true);
  if (folder) ((target = folder), drawSetup());
  else drawShell();
}

// ⌘O anywhere opens the picker (not in an agent's terminal, which owns its keys).
export function bindProjectKeys() {
  document.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement).closest?.('.xterm')) return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'o') (e.preventDefault(), void openPalette());
  });
}

// ── The switcher atop the Project panel ───────────────────────────────────────

export function projectHeader() {
  const el = document.createElement('button');
  el.className = 'pj-head';
  el.title = 'Switch project (⌘O)';
  el.onclick = () => void openPalette();
  let last = '';
  return {
    el,
    update(p: { name: string; branch?: string; game?: string } | null) {
      const html = p
        ? `${avatar(p.name, 22)}<span class="pj-head-text"><b>${esc(p.name)}</b>${p.branch ? `<em>${icon('branch', 10)}${esc(p.branch)}</em>` : ''}</span><span class="pj-head-chev">${icon('down', 13)}</span>`
        : `<span class="pj-head-text"><b>Offline</b></span>`;
      if (html !== last) el.innerHTML = last = html;
    },
  };
}

// ── Welcome: no project open ──────────────────────────────────────────────────

export async function mountWelcome() {
  document.body.classList.add('pj-home');
  document.title = 'Klin';
  const root = document.createElement('main');
  root.className = 'pj-welcome';
  document.body.prepend(root);
  bindProjectKeys();

  const draw = async () => {
    const o = await overview().catch(() => null);
    const recent = o?.recent ?? [];
    const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl ';
    root.innerHTML = `
      <div class="pj-w">
        <header class="pj-w-head">
          <div class="pj-w-mark">${klinMark(52)}</div>
          <div><h1>Klin</h1><p>The AI game engine. Open a project to start building.</p></div>
        </header>
        <div class="pj-w-tiles">
          <button class="pj-tile" data-act="open">${icon('grid', 18)}<b>Open project</b><span>Recent, or any path</span><kbd>${mod}O</kbd></button>
          ${o?.canBrowse ? `<button class="pj-tile" data-act="browse">${icon('folder', 18)}<b>Open folder</b><span>Choose one in Finder</span></button>` : ''}
          <button class="pj-tile" data-act="setup">${icon('plus', 18)}<b>New project</b><span>Set Klin up in a game folder</span></button>
        </div>
        <section class="pj-w-recent">
          <div class="pj-w-label"><span>Recent projects</span>${recent.length ? `<em>${recent.length}</em>` : ''}</div>
          ${recent.length ? `<div class="pj-w-list">${recent.map((p, i) => `
            <div class="pj-w-row" role="button" tabindex="0" data-path="${esc(p.path)}" style="--d:${i * 30}ms">
              ${avatar(p.name, 34)}
              <span class="pj-main"><b>${esc(p.name)}</b><em>${esc(tilde(p.path))}</em></span>
              ${p.branch ? `<span class="pj-chip">${icon('branch', 11)}${esc(p.branch)}</span>` : ''}
              <span class="pj-meta">${esc(ago(p.opened))}</span>
              <button class="pj-x" data-forget="${esc(p.path)}" title="Remove from recent" aria-label="Remove ${esc(p.name)} from recent">${icon('x', 13)}</button>
              <span class="pj-go-ic">${icon('right', 15)}</span>
            </div>`).join('')}</div>`
          : `<div class="pj-w-empty">${icon('gamepad', 26)}<b>No projects yet</b><span>Open a folder that has a <code>klin.json</code>, or set Klin up in one of your games.</span></div>`}
        </section>
        <footer class="pj-w-foot">
          <span>${icon('terminal', 13)}<code>klin</code> in a game folder opens it here</span>
          <span><code>klin init</code> sets a folder up</span>
          <span><code>klin ~/path</code> opens any folder</span>
        </footer>
      </div>`;
  };

  root.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const x = t.closest<HTMLElement>('[data-forget]');
    if (x) return void (await api('/api/projects/forget', { path: x.dataset.forget }), draw());
    const a = t.closest<HTMLElement>('[data-act]')?.dataset.act;
    if (a === 'open') return void openPalette();
    if (a === 'setup') return void openPalette('setup');
    if (a === 'browse') {
      const s: Spot | null = await api('/api/projects/browse', {}).catch(() => null);
      window.focus();
      if (s?.game) return void switchTo(s.game);
      if (s) void openPalette('setup', s);
      return;
    }
    const r = t.closest<HTMLElement>('[data-path]');
    if (r) void switchTo(r.dataset.path!);
  });
  root.addEventListener('keydown', (e) => {
    const r = (e.target as HTMLElement).closest<HTMLElement>('.pj-w-row');
    if (r && (e.key === 'Enter' || e.key === ' ')) (e.preventDefault(), void switchTo(r.dataset.path!));
  });
  await draw();
  root.querySelector<HTMLElement>('.pj-w-row')?.focus();
}
