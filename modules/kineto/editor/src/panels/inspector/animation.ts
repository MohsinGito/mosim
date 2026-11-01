import { readSkeleton } from '../../../../engine/doc/read';
import { writeSkeleton } from '../../../../engine/doc/write';
import { button, el } from '../../core/dom';
import type { App } from '../../model/app';
import { type Fields, group, head } from './common';

export function animationInspector(f: Fields, name: string): HTMLElement {
  const app = f.app, a = app.data.findAnimation(name);
  const current = app.player.anim === name;
  const edit = app.doc ? el('div', { class: 'insp-actions' },
    button('Duplicate', () => duplicate(app, name)),
    button('Rename', () => rename(app, name)),
    button('Delete', () => remove(app, name), { cls: 'danger' })) : null;
  return el('div', {}, head('Animation', name),
    group('Animation',
      f.info('Duration', a ? `${a.duration.toFixed(3)} s · ${Math.round(a.duration * app.player.fps)} frames` : '—'),
      f.info('Timelines', String(a?.timelines.length ?? 0))),
    el('div', { class: 'insp-actions' },
      button(current ? 'Current' : 'Open in timeline', () => openAnimation(app, name), { on: current })),
    edit);
}

export function openAnimation(app: App, name: string | null) {
  const p = app.player;
  p.anim = name;
  p.seek(0);
  app.selectedKeys = [];
  app.graphTimeline = null;
  if (p.mode === 'setup' && name) p.mode = 'animate';
  p.resetPhysics();
  app.emit('structure', 'time', 'keys', 'mode');
}

export function uniqueName(app: App, base: string) {
  let n = base, i = 2;
  while (app.doc!.animations.some((a) => a.name === n)) n = `${base}${i++}`;
  return n;
}

/** Adds an empty animation and opens it. Returns its name, or null when the name is taken. */
export function createAnimation(app: App, name: string) {
  if (!app.doc || !name || app.doc.animations.some((a) => a.name === name)) return null;
  app.session.checkpoint();
  app.doc.animations.push({ name, duration: 1, timelines: [] });
  app.edited(true);
  app.sync();
  openAnimation(app, name);
  app.select({ kind: 'animation', name });
  return name;
}

export function addAnimation(app: App) {
  if (!app.doc) return;
  const n = window.prompt('Animation name', uniqueName(app, 'animation'));
  if (n) createAnimation(app, n);
}

export function duplicateAnimation(app: App, name: string, select = true) {
  const doc = app.doc!, src = doc.animations.find((a) => a.name === name);
  if (!src) return null;
  app.session.checkpoint();
  // Round-trip through the file format for a deep copy whose index references stay valid.
  const copy = readSkeleton(writeSkeleton({ ...doc, animations: [src] }), doc.name).animations[0];
  copy.name = uniqueName(app, `${name}-copy`);
  doc.animations.push(copy);
  app.edited(true);
  app.sync();
  openAnimation(app, copy.name);
  if (select) app.select({ kind: 'animation', name: copy.name });
  return copy.name;
}

/** Renames without asking. Returns false when the new name is empty or taken. */
export function renameAnimation(app: App, name: string, to: string, select = true) {
  const doc = app.doc!, a = doc.animations.find((x) => x.name === name);
  if (!a || !to || to === name || doc.animations.some((x) => x.name === to)) return false;
  app.session.checkpoint();
  a.name = to;
  app.edited(true);
  app.sync();
  if (app.player.anim === name) app.player.anim = to;
  if (select) app.select({ kind: 'animation', name: to });
  app.emit('structure');
  return true;
}

export function deleteAnimation(app: App, name: string) {
  const doc = app.doc!;
  app.session.checkpoint();
  doc.animations = doc.animations.filter((a) => a.name !== name);
  app.edited(true);
  app.sync();
  if (app.player.anim === name) openAnimation(app, doc.animations[0]?.name ?? null);
  app.select(null);
  app.emit('structure');
}

function duplicate(app: App, name: string) { duplicateAnimation(app, name); }

function rename(app: App, name: string) {
  const n = window.prompt('Rename animation', name);
  if (n) renameAnimation(app, name, n);
}

function remove(app: App, name: string) {
  if (window.confirm(`Delete "${name}"?`)) deleteAnimation(app, name);
}
