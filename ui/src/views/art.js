import { $, ago, api, artUrl, esc, icon, toast } from '../ui.js';
import { bindDrop, closeSheet, openSheet } from './sheet.js';

const STATUS = { queued: 'todo', generating: 'active', done: 'done', warning: 'wait', failed: 'failed' };
let root;
let list = [];
let timer = 0;

export function mount(el) {
  root = el;
  el.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Art</h1><p>Every Codex request for this game. Approve, ask for changes, or brief something new.</p></div>
      <span class="spacer"></span><button class="btn btn-brand" data-act="new">${icon('plus', 14)}New art request</button></div>
    <div class="art-grid" data-grid></div>
  </div>`;
  el.addEventListener('click', onClick);
}

export function show() {
  load();
}

async function load() {
  clearTimeout(timer);
  try {
    list = await api('/api/art/all');
  } catch (e) {
    return toast(e.message, 'error');
  }
  const grid = root.querySelector('[data-grid]');
  grid.innerHTML = list.length
    ? list.map((a) => {
        const imgs = a.images.filter((i) => i.path).slice(0, 4);
        return `<button class="art-card card" data-slug="${esc(a.slug)}">
          <div class="art-thumbs n${imgs.length}">${imgs.map((i) => `<img src="${artUrl(a.slug, i.path)}" alt="" loading="lazy">`).join('') || `<div class="char-ph">${icon(a.status === 'generating' ? 'loader' : 'image', 26, a.status === 'generating' ? 'spin' : '')}</div>`}</div>
          <div class="char-meta"><div class="row"><b class="grow clip">${esc(a.title)}</b><span class="chip chip-${STATUS[a.status] ?? 'todo'}">${esc(a.status)}</span></div>
          <div class="small faint row"><span class="mono clip grow">${esc(a.slug)}</span><span>${a.images.length} img · ${ago(a.at)}</span></div></div>
        </button>`;
      }).join('')
    : `<div class="empty">${icon('palette', 28)}<div>No art requests yet</div><p>New art request writes a brief and starts Codex in the background.</p></div>`;
  if (list.some((a) => a.status === 'generating')) timer = setTimeout(() => document.body.dataset.view === 'art' && load(), 6000);
}

function detail(slug) {
  const a = list.find((x) => x.slug === slug);
  if (!a) return;
  const d = openSheet({
    title: a.title,
    sub: `${a.slug} · ${a.status}${a.error ? ` · ${a.error}` : ''}`,
    html: `<div class="art-detail">${a.images.map((i) => `<figure class="art-img">
        ${i.path ? `<a href="${artUrl(a.slug, i.path)}" target="_blank" rel="noopener"><img src="${artUrl(a.slug, i.path)}" alt="${esc(i.name)}"></a>` : `<div class="char-ph">${icon('loader', 22, 'spin')}</div>`}
        <figcaption><b class="mono">${esc(i.name)}</b><em>${esc(i.brief)}</em>
        ${i.path ? `<div class="row"><button class="btn btn-ok sm" data-rv="approved" data-name="${esc(i.name)}" aria-pressed="${i.review?.status === 'approved'}">${icon('check', 12)}OK</button><button class="btn btn-warn sm" data-rv="changes" data-name="${esc(i.name)}" aria-pressed="${i.review?.status === 'changes'}">${icon('pencil', 12)}Change</button></div>` : ''}
        ${i.review?.note ? `<em>Note: ${esc(i.review.note)}</em>` : ''}</figcaption></figure>`).join('')}</div>`,
    foot: `<span class="faint small">Redo sends only the images marked Change</span><span class="spacer"></span><button class="btn" data-close>Close</button><button class="btn btn-brand" id="art-redo">${icon('refresh', 14)}Redo changed</button>`,
  });
  d.querySelector('.sheet-foot [data-close]').onclick = closeSheet;
  d.querySelector('.art-detail').onclick = async (e) => {
    const b = e.target.closest('[data-rv]');
    if (!b) return;
    const note = b.dataset.rv === 'changes' ? prompt('What should change?') ?? '' : '';
    try {
      await api('/api/art/review', { slug, name: b.dataset.name, status: b.dataset.rv, note });
      await load();
      detail(slug);
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#art-redo').onclick = async () => {
    try {
      const r = await api('/api/art/redo', { slug });
      toast(`Codex is redrawing: ${r.redo}`);
      closeSheet();
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

function newRequest() {
  const refs = [];
  const row = (n = '', d = '') => `<div class="row file-row"><input class="input mono" placeholder="badge_hot.png" value="${esc(n)}" aria-label="File name"><input class="input grow" placeholder="Square, transparent. Orange badge with a flame. No text." value="${esc(d)}" aria-label="What it shows"><button type="button" class="icon-btn" data-rm aria-label="Remove">${icon('x', 14)}</button></div>`;
  const d = openSheet({
    title: 'New art request',
    sub: 'Codex draws it in the background. You review it here.',
    html: `<div class="row gap"><label class="field grow"><span>Title</span><input class="input" id="ar-title" placeholder="Store badges"></label>
        <label class="field"><span>Slug</span><input class="input mono" id="ar-slug" placeholder="store-badges"></label></div>
      <label class="field"><span>For</span><input class="input" id="ar-for" placeholder="Offer cards, readable at 60 design pixels"></label>
      <label class="field"><span>Style</span><input class="input" id="ar-style" placeholder="Match the references: outlines, palette, shading"></label>
      <div class="field"><span>Images</span><div id="ar-files">${row()}</div><button type="button" class="btn btn-ghost sm" id="ar-add">${icon('plus', 12)}Add image</button></div>
      <div class="field"><span>References</span><div class="drop" id="ar-drop" tabindex="0" role="button" aria-label="Add a reference image">${icon('upload', 20)}<span>Drop style or identity references</span><input type="file" accept="image/png,image/jpeg,image/webp" hidden></div><div class="row wrap" id="ar-refs"></div></div>`,
    foot: `<span class="spacer"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-brand" id="ar-go">${icon('wand', 14)}Start Codex</button>`,
  });
  d.querySelector('.sheet-foot [data-close]').onclick = closeSheet;
  $('#ar-title').oninput = () => ($('#ar-slug').value = $('#ar-title').value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''));
  $('#ar-add').onclick = () => $('#ar-files').insertAdjacentHTML('beforeend', row());
  $('#ar-files').onclick = (e) => e.target.closest('[data-rm]')?.closest('.file-row').remove();
  bindDrop($('#ar-drop'), (data) => {
    refs.push(data);
    $('#ar-refs').insertAdjacentHTML('beforeend', `<img class="ref-thumb" src="${data}" alt="">`);
  });
  $('#ar-go').onclick = async () => {
    const files = [...document.querySelectorAll('#ar-files .file-row')].map((r) => {
      const [n, dsc] = r.querySelectorAll('input');
      return { name: n.value.trim(), desc: dsc.value.trim() };
    });
    try {
      const r = await api('/api/art/new', { slug: $('#ar-slug').value.trim(), title: $('#ar-title').value.trim(), for: $('#ar-for').value, style: $('#ar-style').value, files, refs });
      toast(`Codex started: ${r.slug}`);
      closeSheet();
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
}

function onClick(e) {
  const card = e.target.closest('[data-slug]');
  if (card) return detail(card.dataset.slug);
  if (e.target.closest('[data-act="new"]')) newRequest();
}
