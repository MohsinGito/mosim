import { el } from './core/dom';
import { disposeListeners, host } from './core/host';
import { available, openDrawer } from './examples/drawer';
import { examplePanel } from './examples/panel';
import { findExample } from './examples/registry';
import { ExampleRunner } from './examples/runner';
import type { Example } from './examples/types';
import { listSamples, loadAssets, projectSource, sampleSource, type Samples, type Source } from './load/source';
import { App } from './model/app';
import { Player } from './model/player';
import { Session } from './model/session';
import { mountBottom } from './panels/bottom';
import { Fields } from './panels/inspector/common';
import { mountInspector } from './panels/inspector/index';
import { mountPalette } from './panels/palette';
import { mountTopbar } from './panels/topbar';
import { mountTree } from './panels/tree';
import { bindShortcuts } from './shortcuts';
import { Viewport } from './view/viewport';

const MAX_DT = 0.1;

export interface MountOpts {
  /** API prefix ('' on its own page, '/kineto' inside Klin). */
  base?: string;
  /** Query string: ?c=<character>, ?sample=<name>, ?example=<id>. */
  query?: string;
  /** Called instead of reloading the page when the user opens something else. */
  onNavigate?: (query: string) => void;
  /** Keys go to the editor only while this is true (default: pointer or focus inside root). */
  active?: () => boolean;
}

export interface Editor {
  app: App;
  view: Viewport;
  name: string;
  dirty: () => boolean;
  dispose: () => void;
}

async function pickSource(params: URLSearchParams, list: Samples, ex: Example | null): Promise<Source> {
  const name = ex?.skeleton ?? params.get('sample') ?? (list.hasProject ? null : list.samples?.[0]?.name);
  if (!name) return projectSource();
  const s = list.samples?.find((x) => x.name === name);
  if (!s) throw new Error(`Example "${name}" is missing from examples/.`);
  return sampleSource(s);
}

const SHELL = `<header data-k="top"></header><nav data-k="left"></nav>
<main data-k="view"><canvas data-k="gl"></canvas><canvas data-k="overlay"></canvas><div data-k="hud"></div></main>
<aside data-k="right"></aside><footer data-k="bottom"></footer>`;

/** Builds the whole editor inside root. One editor at a time per page. */
export async function mountEditor(root: HTMLElement, o: MountOpts = {}): Promise<Editor> {
  root.classList.add('kineto');
  root.innerHTML = SHELL;
  root.tabIndex = -1;
  const $ = (k: string) => root.querySelector<HTMLElement>(`[data-k="${k}"]`)!;
  Object.assign(host, {
    root,
    base: o.base ?? '',
    params: new URLSearchParams(o.query ?? location.search),
    navigate: o.onNavigate ?? host.navigate,
    active: o.active ?? (() => root.matches(':hover') || root.contains(document.activeElement)),
  });

  let stopped = false;
  const dispose = () => {
    stopped = true;
    disposeListeners();
    root.replaceChildren();
  };
  try {
    const params = host.params;
    const list = await listSamples();
    const { samples } = list;
    const example = findExample(params.get('example'));
    if (example && !available(example, samples)) throw new Error(`Example needs examples/${example.skeleton}.`);
    const assets = await loadAssets(await pickSource(params, list, example));
    const session = new Session(assets);
    const app = new App(session, new Player(session));
    const view = new Viewport(app, $('gl') as HTMLCanvasElement, $('overlay') as HTMLCanvasElement);
    const syncView = () => $('view').classList.toggle('checker', app.debug.checker);
    app.on('view', syncView);
    syncView();

    mountTopbar($('top'), app, list, { fit: () => view.fit(), examples: () => openDrawer(samples, example?.id ?? null) });
    mountPalette($('left'), app);
    const exBox = el('div', { class: 'ex-box' }), treeBox = el('div', { class: 'tree-box' }), inspBox = el('div', { class: 'insp-box' });
    $('right').append(exBox, treeBox, inspBox);
    mountTree(treeBox, app);
    mountInspector(inspBox, app);
    const bottom = mountBottom($('bottom'), app);
    const fields = new Fields(app);
    bindShortcuts(app, view, fields);
    hud(app, $('hud'));

    let runner: ExampleRunner | null = null;
    if (example) {
      const r = (runner = new ExampleRunner(example, app, view));
      r.start();
      const panel = () => exBox.replaceChildren(examplePanel(r, () => host.navigate('')));
      r.onValues = panel;
      panel();
    }

    let last = performance.now();
    let framed = false;
    const loop = (now: number) => {
      if (stopped) return;
      const dt = Math.min(MAX_DT, (now - last) / 1000);
      last = now;
      app.sync();
      runner?.update(dt);
      if (app.player.advance(dt)) app.emit('time');
      view.frame(dt);
      if (!framed) { framed = true; view.fit(true); }
      bottom.draw();
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
    return { app, view, name: example?.title ?? session.name, dirty: () => session.dirty, dispose };
  } catch (e) {
    $('view').append(el('div', { class: 'fatal' }, String((e as Error)?.message ?? e)));
    throw e;
  }
}

/** Mode and frame readout in the viewport corner. */
function hud(app: App, box: HTMLElement) {
  const render = () => {
    const p = app.player;
    box.replaceChildren(
      el('span', { class: `mode-chip ${p.mode}` }, p.mode === 'setup' ? 'SETUP' : p.preview ? 'PREVIEW' : 'ANIMATE'),
      el('span', {}, p.preview || p.mode === 'setup' ? '' : p.anim ?? 'no animation'));
  };
  app.on(['mode', 'tab', 'structure'], render);
  render();
}
