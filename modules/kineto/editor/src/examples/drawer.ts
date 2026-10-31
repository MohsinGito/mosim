import { host } from '../core/host';
import { button, el } from '../core/dom';
import type { SampleInfo } from '../load/source';
import { EXAMPLES } from './registry';
import type { Example } from './types';

const GROUPS: Example['group'][] = ['Kineto', 'Getting started', 'More examples'];

export const exampleUrl = (id: string) => `?example=${encodeURIComponent(id)}`;

/** True when the example's skeleton is in examples/ (local only). */
export function available(ex: Example, samples: SampleInfo[] | null) {
  return !!samples?.some((s) => s.name === ex.skeleton);
}

/** Modal list of examples, grouped. */
export function openDrawer(samples: SampleInfo[] | null, current: string | null) {
  const close = () => overlay.remove();
  const card = (ex: Example) => {
    const ok = available(ex, samples);
    return el('button', {
      class: `ex-card${ex.id === current ? ' on' : ''}${ok ? '' : ' missing'}`, disabled: !ok,
      onclick: () => { close(); host.navigate(exampleUrl(ex.id)); },
    }, el('span', { class: 'ex-card-title' }, ex.title), el('span', { class: 'ex-card-skel' }, ex.skeleton),
    el('span', { class: 'ex-card-about' }, ex.about));
  };
  const missing = samples ? null : el('div', { class: 'ex-missing' },
    'No examples found. Put them in ', el('code', {}, 'modules/kineto/examples/'), ' then reload.');
  const panel = el('div', { class: 'drawer' },
    el('div', { class: 'drawer-head' }, el('span', {}, 'Examples'), button('✕', close, { cls: 'icon-btn' })),
    missing,
    ...GROUPS.map((g) => el('div', { class: 'ex-group-block' }, el('div', { class: 'ex-group-title' }, g),
      el('div', { class: 'ex-grid' }, ...EXAMPLES.filter((e) => e.group === g).map(card)))));
  const overlay = el('div', { class: 'modal', onclick: (e: MouseEvent) => { if (e.target === overlay) close(); } }, panel);
  (host.root ?? document.body).append(overlay);
}
