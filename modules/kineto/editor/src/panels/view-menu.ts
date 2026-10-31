import { listen } from '../core/host';
import { button, el } from '../core/dom';
import type { App } from '../model/app';
import { DEBUG_LABELS } from '../view/debug';
import { icon } from './icons';

/** View dropdown: debug toggles for the viewport. */
export function viewMenu(app: App): HTMLElement {
  const menu = el('div', { class: 'menu' });
  const fill = () => menu.replaceChildren(...DEBUG_LABELS.map(([k, label, key]) => {
    const box = el('input', { type: 'checkbox', checked: app.debug[k], onchange: () => {
      app.debug[k] = box.checked;
      app.emit('view');
    } });
    return el('label', { class: 'menu-item' }, box, el('span', {}, label), key ? el('kbd', {}, key) : null);
  }));
  const wrap = el('div', { class: 'dropdown' });
  const toggle = button(el('span', { class: 'lbl-icon' }, icon('eye'), 'View'), (e) => {
    e.stopPropagation();
    fill();
    wrap.classList.toggle('open');
  }, { title: 'Viewport overlays' });
  menu.addEventListener('click', (e) => e.stopPropagation());
  listen(window, 'click', () => wrap.classList.remove('open'));
  app.on('view', () => { if (wrap.classList.contains('open')) fill(); });
  wrap.append(toggle, menu);
  return wrap;
}
