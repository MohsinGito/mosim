import 'dockview-core/dist/styles/dockview.css';
import './style.css';
import './shell.css';
import './views.css';
import '../../modules/kineto/editor/src/style.css';
import './klin.css';
import './projects.css';
import './feel.css';
import { createDockview, type DockviewApi, type IContentRenderer } from 'dockview-core';
import { audioPanel } from './panels/audio';
import { feelPanel } from './panels/feel';
import { playPanel } from './panels/play';
import { playersPanel } from './panels/players';
import { stylePanel } from './panels/style';
import { bindProjectKeys, mountWelcome, openPalette } from './panels/projects';
import { treePanel } from './panels/tree';
import { $, api, esc, icon, toast } from './ui.js';
import { agentDock } from './views/agents.js';
import * as art from './views/art.js';
import * as characters from './views/characters.js';
import * as setup from './views/setup.js';
import { bindPicks, closeSheet, openSheet } from './views/sheet.js';
import * as studio from './views/studio.js';

// Old views are plain JS with loose signatures.
type View = { mount?: (el: HTMLElement) => void; show?: (el: HTMLElement, args: any) => unknown; dispose?: () => void };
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
    // A route can show it first (a deep link): then the saved args are stale.
    let tries = 0, shown = false;
    const first = () => (shown ? 0 : el.isConnected ? v.show?.(el, args) : ++tries < 120 && requestAnimationFrame(first));
    first();
    return { show: (a) => ((shown = true), v.show?.(el, a)), dispose: v.dispose };
  },
});

const PANELS: Record<string, Panel> = {
  tree: { title: 'Project', icon: 'layers', create: (el) => treePanel(el) },
  play: { title: 'Play', icon: 'gamepad', create: (el) => playPanel(el) },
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
  // Characters and their animation editor (Kineto) are one tab: #/characters/<name>[/<clip>].
  characters: page('Characters', 'bone', characters),
  art: page('Art', 'palette', art),
  style: { title: 'Style', icon: 'book', create: (el) => stylePanel(el) },
  feel: { title: 'Feel', icon: 'sparkles', create: (el, args) => feelPanel(el, args) },
  audio: { title: 'Audio', icon: 'music', create: (el) => audioPanel(el) },
  studio: page('Studio', 'film', studio),
  players: { title: 'Players', icon: 'users', create: (el) => playersPanel(el) },
  agent: {
    title: 'Agents',
    icon: 'bot',
    create: (el, args) => {
      const d = agentDock(el);
      void d.start(args[0]);
      return { show: (a) => d.show(a[0]), dispose: d.dispose };
    },
  },
  setup: page('Settings', 'settings', setup),
};
const MENU = ['play', 'build', 'style', 'characters', 'art', 'feel', 'audio', 'studio', 'players'];
const lives = new Map<string, Live>();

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
  // The agents list and the chat are one panel now; so are Characters and Kineto.
  if (id === 'agents') id = 'agent';
  if (id === 'kineto') id = 'characters';
  const def = PANELS[id] ?? PANELS.build;
  if (!PANELS[id]) id = 'build';
  const panel = dock.getPanel(id);
  if (panel) {
    panel.api.setActive();
    lives.get(id)?.show?.(args);
    return;
  }
  const ref = [...MENU, 'setup'].map((p) => dock.getPanel(p)).find(Boolean);
  dock.addPanel({
    id,
    component: id,
    title: def.title,
    params: { args },
    // Agents open as a bottom panel under the main area, like an editor's terminal.
    position: id === 'agent' ? (ref ? { referencePanel: ref, direction: 'below' } : { direction: 'below' }) : ref ? { referencePanel: ref, direction: 'within' } : undefined,
    // The game and the board keep running behind other tabs; detaching an iframe would restart the game.
    renderer: id === 'build' || id === 'play' ? 'always' : undefined,
  });
  if (id === 'agent') dock.getPanel('agent')?.group.api.setSize({ height: AGENT_HEIGHT });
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

// Play is the first tab of the main group, ahead of Versions.
function addPlay() {
  dock.addPanel({ id: 'play', component: 'play', title: 'Play', position: { referencePanel: 'build', direction: 'within', index: 0 }, renderer: 'always', inactive: true });
}

function defaultLayout() {
  dock.clear();
  dock.addPanel({ id: 'build', component: 'build', title: 'Versions', params: { args: [] }, renderer: 'always' });
  dock.addPanel({ id: 'characters', component: 'characters', title: 'Characters', position: { referencePanel: 'build', direction: 'within' }, inactive: true });
  addPlay();
  addTree();
  dock.addPanel({ id: 'agent', component: 'agent', title: 'Agents', position: { referencePanel: 'build', direction: 'below' } });
  dock.getPanel('build')?.api.setActive();
  // Sizes only stick once dockview has measured the page: retry for a few frames.
  let tries = 0;
  const size = () => {
    dock.getPanel('tree')?.group.api.setSize({ width: 240 });
    dock.getPanel('agent')?.group.api.setSize({ height: AGENT_HEIGHT });
    if (dock.getPanel('tree')?.group.width !== 240 && ++tries < 60) requestAnimationFrame(size);
    // Always-rendered panels (Play, Versions) sit in an overlay whose position cache keeps the pre-sizing box.
    // dockview only clears it internally; the API doesn't expose it.
    else requestAnimationFrame(() => (dock as any).component?.debouncedUpdateAllPositions?.());
  };
  requestAnimationFrame(size);
}

// v6: Agents moved from a right column to a bottom panel; older saved layouts would bring the column back.
const LAYOUT = 'klin.layout.v6';
const AGENT_HEIGHT = 340;
const PLAY_ADDED = 'klin.play.added';
let treeWidth = 240;

function boot() {
  dock = createDockview($('#dock') as HTMLElement, {
    className: 'dockview-theme-dark klin-dock',
    createComponent: (o) => component(o.name, document.createElement('div')),
    // The Project panel is the way around: its tab has no close button.
    createTabComponent: (o) => o.name === 'fixed' ? fixedTab() : undefined,
  });
  // Measure now: dockview only measures on its first resize, and a layout built at width 0 squashes every column.
  const host = $('#dock') as HTMLElement;
  dock.layout(host.clientWidth, host.clientHeight);
  try {
    const saved = localStorage.getItem(LAYOUT);
    if (saved) dock.fromJSON(JSON.parse(saved));
    else defaultLayout();
  } catch {
    defaultLayout();
  }
  if (!dock.getPanel('build')) open('build');
  // Kineto became part of Characters: drop its tab from layouts saved before.
  dock.getPanel('kineto')?.api.close();
  // Layouts saved before the Play tab existed get it once; closing it afterwards sticks.
  if (!dock.getPanel('play') && !localStorage.getItem(PLAY_ADDED)) addPlay();
  localStorage.setItem(PLAY_ADDED, '1');
  if (!dock.getPanel('tree')) addTree();
  // Never save an unmeasured layout: it would come back with equal columns.
  dock.onDidLayoutChange(() => {
    if (!dock.width) return;
    treeWidth = dock.getPanel('tree')?.group.width || treeWidth;
    localStorage.setItem(LAYOUT, JSON.stringify(dock.toJSON()));
  });
  // Opening or closing a column hands space to every column; the Project panel only changes when dragged.
  // Layout events come after group changes, so treeWidth still holds the width from before.
  treeWidth = dock.getPanel('tree')?.group.width || treeWidth;
  const keepTree = () => dock.getPanel('tree')?.group.api.setSize({ width: treeWidth });
  dock.onDidRemoveGroup(keepTree);
  dock.onDidAddGroup(keepTree);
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
  if (id) open('agent', [id]);
  else lives.get('agent')?.show?.([]);
}

function openEditor(name?: string) {
  location.hash = name ? `#/characters/${encodeURIComponent(name)}` : '#/characters';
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
  'Make enemy hits feel punchier: hit-stop, sparks and a meaty thud',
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
  // In an agent's terminal, Ctrl+K belongs to the terminal.
  if ((e.target as HTMLElement).closest?.('.xterm') || document.body.classList.contains('pj-home')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') (e.preventDefault(), ask());
});
Object.assign(window, { klin: { ask, projects: openPalette, openDrawer: showJob, showJob, openEditor, open, bindPicks, resetLayout: () => (localStorage.removeItem(LAYOUT), defaultLayout()), get dock() { return dock; } } });
// No project open (the welcome server): the page is the project picker instead of the editor.
void fetch('/api/project').then((r) => r.json()).catch(() => null).then((p) => {
  if (p?.home) return void mountWelcome();
  bindProjectKeys();
  boot();
  void poll();
  void pollJobs();
  setInterval(poll, 20_000);
  setInterval(pollJobs, 4000);
});
