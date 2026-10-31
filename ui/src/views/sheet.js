import { $, esc, icon } from '../ui.js';

// One modal at a time; `html` is the body, `foot` the action row. Returns the dialog.
export function openSheet({ title, sub = '', html, foot = '' }) {
  const d = $('#sheet');
  d.innerHTML = `
    <div class="sheet-head"><div class="grow"><h2 id="sheet-title">${esc(title)}</h2>${sub ? `<p>${esc(sub)}</p>` : ''}</div>
      <button class="icon-btn" data-close aria-label="Close">${icon('x', 16)}</button></div>
    <div class="sheet-body">${html}</div>
    ${foot ? `<div class="sheet-foot">${foot}</div>` : ''}`;
  d.querySelector('[data-close]').onclick = () => d.close();
  if (!d.open) d.showModal();
  return d;
}

export const closeSheet = () => $('#sheet').open && $('#sheet').close();

// Toggle buttons with aria-pressed; `single` keeps one pressed.
export function bindPicks(root, single = false) {
  root.addEventListener('click', (e) => {
    const b = e.target.closest('[aria-pressed]');
    if (!b || !root.contains(b)) return;
    if (single) root.querySelectorAll('[aria-pressed]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    else b.setAttribute('aria-pressed', String(b.getAttribute('aria-pressed') !== 'true'));
    root.dispatchEvent(new Event('change'));
  });
}
export const picked = (root) => [...root.querySelectorAll('[aria-pressed="true"]')].map((b) => b.dataset.v);

// A file input + drop zone that reads one image as a data URL.
export function bindDrop(el, onImage) {
  const input = el.querySelector('input[type=file]');
  const read = (f) => {
    if (!f || !/^image\/(png|jpeg|webp)$/.test(f.type)) return;
    if (f.size > 12e6) return alert('Image is over 12 MB.');
    const r = new FileReader();
    r.onload = () => onImage(r.result, f.name);
    r.readAsDataURL(f);
  };
  el.addEventListener('click', () => input.click());
  el.addEventListener('keydown', (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), input.click()));
  input.addEventListener('change', () => read(input.files[0]));
  el.addEventListener('dragover', (e) => (e.preventDefault(), el.classList.add('over')));
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('over');
    read(e.dataTransfer.files[0]);
  });
}
