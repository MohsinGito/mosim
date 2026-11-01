import { host } from '../core/host';
import { writeSkeleton } from '../../../engine/doc/write';
import { button, el } from '../core/dom';
import { saveSkeleton, type Samples } from '../load/source';
import type { App } from '../model/app';
import { icon } from './icons';
import { viewMenu } from './view-menu';

export interface TopbarActions { fit: () => void; examples: () => void; simple?: () => void }

/** Logo, file picker, Setup | Animate, undo/redo, View menu, Save. */
export function mountTopbar(root: HTMLElement, app: App, list: Samples, actions: TopbarActions) {
  const src = app.session.assets.source;
  const picker = filePicker(app, list);
  const badge = app.session.viewOnly
    ? el('span', { class: 'badge warn', title: app.session.viewOnly }, 'VIEW ONLY')
    : src.savable ? null : el('span', { class: 'badge', title: 'Save downloads a copy' }, 'SAMPLE');
  const modes = el('div', { class: 'seg' });
  const undo = button(icon('undo'), () => app.undo(), { title: 'Undo (Ctrl/Cmd+Z)', cls: 'icon-btn' });
  const redo = button(icon('redo'), () => app.redo(), { title: 'Redo (Ctrl/Cmd+Shift+Z)', cls: 'icon-btn' });
  const saveBtn = button(el('span', { class: 'lbl-icon' }, icon('save'), 'Save'), () => void save(app),
    { title: src.savable ? 'Save (Ctrl/Cmd+S)' : 'Download JSON (Ctrl/Cmd+S)', cls: 'primary', disabled: !app.doc });
  const dirty = el('span', { class: 'dirty', title: 'Unsaved changes' }, '●');
  root.append(
    ...(actions.simple ? [button(el('span', { class: 'lbl-icon' }, icon('back'), 'Simple view'), actions.simple, { title: 'Back to the simple editor' })] : []),
    el('div', { class: 'brand' }, el('span', { class: 'logo' }), 'Kineto'),
    picker,
    button(el('span', { class: 'lbl-icon' }, icon('examples'), 'Examples'), actions.examples, { title: 'Scripted example scenes' }),
    ...(badge ? [badge] : []),
    el('div', { class: 'grow' }),
    modes,
    el('div', { class: 'grow' }),
    undo, redo,
    viewMenu(app),
    button(icon('fit'), actions.fit, { title: 'Frame the skeleton (F)', cls: 'icon-btn' }),
    dirty, saveBtn,
  );
  const render = () => {
    const m = app.player.mode;
    modes.replaceChildren(
      button('Setup', () => app.setMode('setup'), { on: m === 'setup', cls: 'seg-setup', title: 'Edit the setup pose (Tab)' }),
      button('Animate', () => app.setMode('animate'), { on: m === 'animate', cls: 'seg-animate', title: 'Edit and play animations (Tab)' }));
    const h = app.session.history;
    undo.disabled = !h.canUndo || !app.doc;
    redo.disabled = !h.canRedo || !app.doc;
    dirty.style.visibility = app.session.dirty ? 'visible' : 'hidden';
  };
  app.on(['mode', 'dirty', 'keys', 'structure', 'values'], render);
  render();
}

function filePicker(app: App, { samples, hasProject }: Samples) {
  const src = app.session.assets.source;
  const value = src.kind === 'sample' ? `s:${src.name}` : `c:${src.name}`;
  const proj = src.cast ? src.cast.map((n) => ['c:' + n, n]) : src.kind === 'project' ? [[value, src.name]] : [['p:', 'Project']];
  const opt = ([v, l]: string[]) => el('option', { value: v, selected: v === value }, l);
  const sel = el('select', { class: 'file-pick', title: 'Open', onchange: () => {
    if (app.session.dirty && !confirm('Discard unsaved changes?')) { sel.value = value; return; }
    app.session.dirty = false;
    const [kind, name] = [sel.value.slice(0, 1), sel.value.slice(2)];
    host.navigate(kind === 's' ? `?sample=${encodeURIComponent(name)}` : kind === 'c' && src.cast ? `?c=${encodeURIComponent(name)}` : '');
  } },
  hasProject ? el('optgroup', { label: 'Project' }, ...proj.map(opt)) : null,
  samples?.length ? el('optgroup', { label: 'Examples' }, ...samples.map((s) => opt([`s:${s.name}`, s.name]))) : null);
  return sel;
}

export async function save(app: App) {
  const doc = app.doc;
  if (!doc) return;
  const json = writeSkeleton(doc);
  try {
    if (app.session.assets.source.savable) await saveSkeleton(json);
    else download(`${app.session.name}.json`, JSON.stringify(json, null, 2));
    app.session.dirty = false;
    app.emit('dirty');
  } catch (e) {
    alert(`Save failed: ${(e as Error).message}`);
  }
}

function download(name: string, text: string) {
  const a = el('a', { href: URL.createObjectURL(new Blob([text], { type: 'application/json' })), download: name });
  a.click();
  URL.revokeObjectURL(a.href);
}
