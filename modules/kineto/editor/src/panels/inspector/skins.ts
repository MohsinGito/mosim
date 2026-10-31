import { button, el } from '../../core/dom';
import type { App } from '../../model/app';
import { group } from './common';

/** Pick one skin, or tick several to combine them (mix and match). */
export function skinsSection(app: App, focus?: string): HTMLElement {
  const s = app.session;
  const set = (names: string[]) => { s.setSkins(names); app.emit('skins'); };
  const rows = s.data.skins.map((skin) => {
    const on = s.skins.includes(skin.name);
    const box = el('input', { type: 'checkbox', checked: on, title: 'Combine with the other ticked skins',
      onchange: () => set(box.checked ? [...s.skins, skin.name] : s.skins.filter((n) => n !== skin.name)) });
    return el('div', { class: `skin-row${on ? ' on' : ''}${skin.name === focus ? ' focus' : ''}` }, box,
      el('span', { class: 'skin-name', title: 'Use only this skin', onclick: () => set([skin.name]) }, skin.name));
  });
  return group(`Skins${s.skins.length > 1 ? ` (${s.skins.length} combined)` : ''}`,
    el('div', { class: 'skin-list' }, ...rows),
    el('div', { class: 'insp-actions' }, button('Clear', () => set([])),
      button('Default', () => set(s.data.defaultSkin ? [s.data.defaultSkin.name] : []))));
}
