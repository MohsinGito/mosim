import { el } from '../../core/dom';
import type { App } from '../../model/app';
import { slotAttachments } from '../../model/skins';
import { animationInspector } from './animation';
import { boneInspector } from './bone';
import { Fields, head } from './common';
import { constraintInspector } from './constraint';
import { attachmentInspector, eventInspector, skeletonInspector } from './misc';
import { skinsSection } from './skins';
import { slotInspector } from './slot';

const LIVE_REFRESH_MS = 120;

/** Inspector for the selection. Re-renders on changes, and while scrubbing so pose values stay current. */
export function mountInspector(root: HTMLElement, app: App) {
  const f = new Fields(app);
  const body = el('div', { class: 'insp' });
  root.append(body);
  let last = 0;
  const render = () => {
    if (f.busy > 0) return;
    last = performance.now();
    body.replaceChildren(build(app, f));
  };
  app.on(['selection', 'structure', 'mode', 'skins', 'keys', 'tab', 'values'], render);
  app.on('time', () => {
    const k = app.sel?.kind;
    if ((k === 'bone' || k === 'slot') && performance.now() - last > LIVE_REFRESH_MS && !body.contains(document.activeElement)) render();
  });
  render();
}

function build(app: App, f: Fields): HTMLElement {
  const s = app.sel, sk = app.skeleton, d = app.data;
  if (!s || s.kind === 'skeleton') return skeletonInspector(f);
  switch (s.kind) {
    case 'bone': { const b = sk.findBone(s.name); return b ? boneInspector(f, b) : missing(s.name); }
    case 'slot': { const sl = sk.findSlot(s.name); return sl ? slotInspector(f, sl) : missing(s.name); }
    case 'attachment': {
      const sl = s.slot ? sk.findSlot(s.slot) : null;
      const a = sl ? slotAttachments(sk, sl.data.index).find((e) => e.name === s.name)?.attachment ?? null : null;
      return attachmentInspector(f, s.slot ?? '', s.name, a);
    }
    case 'constraint': {
      const c = sk.constraints.find((x) => x.data.name === s.name);
      return c ? constraintInspector(f, c) : missing(s.name);
    }
    case 'skin': return el('div', {}, head('Skin', s.name), skinsSection(app, s.name));
    case 'event': { const e = d.findEvent(s.name); return e ? eventInspector(f, e) : missing(s.name); }
    case 'animation': return animationInspector(f, s.name);
  }
}

const missing = (name: string) => el('div', { class: 'note' }, `${name} is not in this skeleton.`);
