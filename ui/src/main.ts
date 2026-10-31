import 'dockview-core/dist/styles/dockview.css';
import './style.css';
import './shell.css';
import './views.css';
import '../../modules/kineto/editor/src/style.css';
import './klin.css';
import { createDockview, type DockviewApi, type IContentRenderer } from 'dockview-core';
import { mountEditor, type Editor } from '../../modules/kineto/editor/src/mount';
import { audioPanel } from './panels/audio';
import { playersPanel } from './panels/players';
import { treePanel } from './panels/tree';
import { $, api, esc, icon, toast } from './ui.js';
import { jobPanel } from './views/agent.js';
import * as agents from './views/agents.js';
import * as art from './views/art.js';
import * as characters from './views/characters.js';
import * as setup from './views/setup.js';
import { bindPicks, closeSheet, openSheet } from './views/sheet.js';
import * as studio from './views/studio.js';

// Old views are plain JS with loose signatures.
type View = { mount?: (el: HTMLElement) => void; show?: (el: HTMLElement, args: any) => unknown };
type Live = { show?: (args: string[]) => void; dispose?: () => void };
type Panel = { title: string; icon: string; create: (el: HTMLElement, args: string[]) => Live | void };

// An old page view (mount once, show on open) as a dock panel.
const page = (title: string, ic: string, v: View): Panel => ({
  title,
  icon: ic,
  create: (el, args) => {
    el.classList.add('view');
    v.mount?.(el);
    // Old views load only once they're in the page; dockview attaches after init.
    let tries = 0;
    const first = () => (el.isConnected ? v.show?.(el, args) : ++tries < 120 && requestAnimationFrame(first));
    first();
    return { show: (a) => v.show?.(el, a) };
  },
});

let editor: Editor | null = null;
const PANELS: Record<string, Panel> = {
  tree: { title: 'Project', icon: 'layers', create: (el) => treePanel(el) },
  build: {
    title: 'Versions',
    icon: 'layers',
    create: (el, args) => {
      el.classList.add('view', 'view-build');
      el.append(($('#tpl-build') as HTMLTemplateElement).content.cloneNode(true));
      // Its code finds its elements by id at load, so wait until dockview has put them in the page.
      let board: Promise<{ setVersion: (v: string) => void }> | null = null;
      const ready = () => (board ??= new Promise((ok) => {
        const load = () => (el.isConnected ? ok(import('./build/main.js')) : requestAnimationFrame(load));
        load();
      }));
      const show = (a: string[]) => void ready().then((m) => a[0] && m.setVersion(a[0]));
      show(args);
      return { show };
    },
  },
  characters: page('Characters', 'bone', characters),
  kineto: {
    title: 'Kineto',
    icon: 'bone',
    create: (el, args) => {
      const open = async (query: string) => {
        if (editor?.dirty() && !confirm('Discard unsaved changes?')) return;
        editor?.dispose();
        editor = null;
        try {
          editor = await mountEditor(el, { base: '/kineto', query, onNavigate: (q) => void open(q) });
        } catch {}
      };
      void open(args[0] ? `?c=${encodeURIComponent(args[0])}` : '');
      return {
        show: (a) => a[0] && void open(`?c=${encodeURIComponent(a[0])}`),
        dispose: () => (editor?.dispose(), (editor = null)),
      };
    },
  },
  art: page('Art', 'palette', art),
  audio: { title: 'Audio', icon: 'music', create: (el) => audioPanel(el) },
  studio: page('Studio', 'film', studio),
  players: { title: 'Players', icon: 'users', create: (el) => playersPanel(el) },
  agents: page('Agents', 'bot', agents),
  agent: { title: 'Agent', icon: 'bot', create: (el) => agentPanel(el) },
  setup: page('Settings', 'settings', setup),
};
const MENU = ['build', 'characters', 'kineto', 'art', 'audio', 'studio', 'players'];
const lives = new Map<string, Live>();

// The right dock: one agent's chat, picked from anywhere.
let showJobIn: ((id: string | null) => void) | null = null;
function agentPanel(el: HTMLElement): Live {
  el.classList.add('agent-dock');
  let stop: (() => void) | null = null;
  const empty = () => {
    el.innerHTML = `<div class="empty">${icon('bot', 22)}<div>Pick an agent job, or ask Klin to make something.</div></div>`;
  };
  showJobIn = (id) => {
    stop?.();
    stop = null;
    if (!id) return empty();
    stop = jobPanel(el, id, { onClose: () => showJob(null) });
  };
  empty();
  return { dispose: () => stop?.() };
}

let dock: DockviewApi;

function component(id: string, el: HTMLElement): IContentRenderer {
  return {
    element: el,
    init: (p) => {
      const args = ((p.params as { args?: string[] })?.args ?? []).map(String);
      const live = PANELS[id]?.create(el, args);
      if (live) lives.set(id, live);
    },
    dispose: () => {
      lives.get(id)?.dispose?.();
      lives.delete(id);
    },
  };
}

function open(id: string, args: string[] = []) {
  const def = PANELS[id] ?? PANELS.build;
  if (!PANELS[id]) id = 'build';
  const panel = dock.getPanel(id);
  if (panel) {
    panel.api.setActive();
    lives.get(id)?.show?.(args);
    return;
  }
  const ref = ['build', 'characters', 'kineto', 'art', 'audio', 'studio', 'players', 'setup'].map((p) => dock.getPanel(p)).find(Boolean);
  dock.addPanel({
    id,
    component: id,
    title: def.title,
    params: { args },
    position: id === 'agents' ? { direction: 'below' } : id === 'agent' ? { direction: 'right' } : ref ? { referencePanel: ref, direction: 'within' } : undefined,
    renderer: id === 'build' ? 'always' : undefined,
  });
}

function fixedTab() {
  const element = document.createElement('div');
  element.className = 'dv-default-tab k-fixed-tab';
  return { element, init: (p: { title?: string }) => void (element.textContent = p.title ?? '') };
}

function addTree() {
  const ref = dock.getPanel('build') ?? dock.panels[0];
  dock.addPanel({ id: 'tree', component: 'tree', tabComponent: 'fixed', title: 'Project', position: ref ? { referencePanel: ref, direction: 'left' } : undefined });
  let tries = 0;
  const size = () => {
    dock.getPanel('tree')?.group.api.setSize({ width: 240 });
    if (dock.getPanel('tree')?.group.width !== 240 && ++tries < 60) requestAnimationFrame(size);
  };
  requestAnimationFrame(size);
}

function defaultLayout() {
  dock.clear();
  dock.addPanel({ id: 'build', component: 'build', title: 'Versions', params: { args: [] }, renderer: 'always' });
  dock.addPanel({ id: 'characters', component: 'characters', title: 'Characters', position: { referencePanel: 'build', direction: 'within' }, inactive: true });
  addTree();
  dock.addPanel({ id: 'agent', component: 'agent', title: 'Agent', position: { referencePanel: 'build', direction: 'right' } });
  dock.addPanel({ id: 'agents', component: 'agents', title: 'Agents', position: { referencePanel: 'build', direction: 'below' } });
  dock.getPanel('build')?.api.setActive();
  // Sizes only stick once dockview has measured the page: retry for a few frames.
  let tries = 0;
  const size = () => {
    dock.getPanel('tree')?.group.api.setSize({ width: 240 });
    dock.getPanel('agent')?.group.api.setSize({ width: 400 });
    dock.getPanel('agents')?.group.api.setSize({ height: 210 });
    if (dock.getPanel('tree')?.group.width !== 240 && ++tries < 60) requestAnimationFrame(size);
  };
  requestAnimationFrame(size);
}

const LAYOUT = 'klin.layout.v3';

function boot() {
  dock = createDockview($('#dock') as HTMLElement, {
    className: 'dockview-theme-dark klin-dock',
    createComponent: (o) => component(o.name, document.createElement('div')),
    // The Project panel is the way around: its tab has no close button.
    createTabComponent: (o) => o.name === 'fixed' ? fixedTab() : undefined,
  });
  try {
    const saved = localStorage.getItem(LAYOUT);
    if (saved) dock.fromJSON(JSON.parse(saved));
    else defaultLayout();
  } catch {
    defaultLayout();
  }
  if (!dock.getPanel('build')) open('build');
  if (!dock.getPanel('tree')) addTree();
  dock.onDidLayoutChange(() => localStorage.setItem(LAYOUT, JSON.stringify(dock.toJSON())));
  dock.onDidActivePanelChange((p) => {
    if (p && MENU.includes(p.id)) document.body.dataset.view = p.id;
    renderMenu();
  });
  window.addEventListener('hashchange', route);
  if (!location.hash) open('build');
  route();
}

function route() {
  const [id = '', ...rest] = location.hash.replace(/^#\/?/, '').split('/');
  if (id) open(id, rest.map(decodeURIComponent));
}

function renderMenu() {
  const active = dock.activePanel?.id;
  document.querySelectorAll<HTMLElement>('.k-row').forEach((r) => r.classList.toggle('on', r.getAttribute('href') === `#/${active}`));
}

function showJob(id: string | null) {
  if (id) open('agent');
  showJobIn?.(id);
}

function openEditor(name?: string) {
  open('kineto', name ? [name] : []);
}

let lastJobs = new Map<string, string>();
async function poll() {
  try {
    document.title = `Klin · ${(await api('/api/project')).name}`;
  } catch {
    document.title = 'Klin · server offline';
  }
}

// Tell the user when an agent finishes or needs them, wherever they are.
async function pollJobs() {
  try {
    const jobs: { id: string; title: string; step: string }[] = await api('/api/jobs');
    for (const j of jobs) {
      const was = lastJobs.get(j.id);
      if (was === 'running' && j.step !== 'running') toast(`${j.title}: ${j.step === 'waiting' ? 'needs you' : j.step === 'done' ? 'done' : 'stopped'}`, j.step === 'failed' ? 'error' : 'info');
    }
    lastJobs = new Map(jobs.map((j) => [j.id, j.step]));
  } catch {}
}

const IDEAS = [
  'Add a daily login reward with a small popup',
  'Make a new enemy: a grumpy mushroom with idle, walk, attack and hit',
  'Make a punchy coin pickup sound and wire it in',
  'Cut a 15 s 9:16 ad from the current build',
];

function ask(text = '') {
  const d = openSheet({
    title: 'Ask Klin',
    sub: 'Say it in one line. Klin picks the tools: Claude codes, Codex draws, Kineto animates, ElevenLabs and Seedance make sound and video.',
    html: `<label class="field"><span>What should Klin make?</span><textarea class="textarea" id="ask-text" rows="4" placeholder="Anything for the game: a feature, a character, a sound, an ad, a fix…">${esc(text)}</textarea></label>
      <div class="field"><span>Ideas</span><div class="picks" id="ask-ex">${IDEAS.map((e) => `<button type="button" class="pick" data-ex="${esc(e)}">${esc(e)}</button>`).join('')}</div></div>`,
    foot: `<span class="faint small">Runs on this branch · asks before big changes · never releases</span><span class="spacer"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-brand" id="ask-go">${icon('wand', 14)}Make it</button>`,
  });
  (d.querySelector('.sheet-foot [data-close]') as HTMLElement).onclick = closeSheet;
  $('#ask-ex')!.onclick = (e: MouseEvent) => {
    const b = (e.target as HTMLElement).closest<HTMLElement>('[data-ex]');
    if (b) ($('#ask-text') as HTMLTextAreaElement).value = b.dataset.ex!;
  };
  $('#ask-go')!.onclick = async () => {
    const t = ($('#ask-text') as HTMLTextAreaElement).value.trim();
    if (!t) return ($('#ask-text') as HTMLElement).focus();
    try {
      const j = await api('/api/jobs/ask', { text: t });
      closeSheet();
      showJob(j.id);
      void pollJobs();
    } catch (err) {
      toast((err as Error).message, 'error');
    }
  };
  setTimeout(() => ($('#ask-text') as HTMLElement).focus(), 30);
}

document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') (e.preventDefault(), ask());
});
Object.assign(window, { klin: { ask, openDrawer: showJob, showJob, openEditor, open, bindPicks, resetLayout: () => (localStorage.removeItem(LAYOUT), defaultLayout()), get dock() { return dock; } } });
boot();
void poll();
void pollJobs();
setInterval(poll, 20_000);
setInterval(pollJobs, 4000);
