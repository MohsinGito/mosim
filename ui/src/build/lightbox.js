import { $, api, artUrl, esc, icon, store, toast } from '../ui.js';

const BGS = ['checker', 'dark', 'light'];
const lb = { slug: null, i: 0, bg: 'checker', actual: false, ref: null, mode: null };

function findSet(slug) {
  for (const p of store.data.phases)
    for (const s of p.art) {
      if (s.slug === slug) return s;
      const r = s.redos.find((x) => x.slug === slug);
      if (r) return r.art;
    }
  return null;
}

const items = () => (findSet(lb.slug)?.images ?? []).filter((i) => i.path);
const current = () => items()[lb.i];

export function openLightbox(slug, name) {
  lb.slug = slug;
  lb.i = Math.max(0, items().findIndex((i) => i.name === name));
  lb.ref = null;
  lb.mode = null;
  lb.actual = false;
  $('#lightbox').hidden = false;
  document.body.classList.add('lb-open');
  draw();
  $('#lightbox .lb-close')?.focus();
}

function close() {
  $('#lightbox').hidden = true;
  document.body.classList.remove('lb-open');
  lb.slug = null;
}

let sig = '';
export function refreshLightbox() {
  if (!lb.slug || lb.mode === 'changes') return;
  const now = JSON.stringify(findSet(lb.slug));
  if (now !== sig) draw();
}

function go(step) {
  const n = items().length;
  if (!n) return;
  lb.i = (lb.i + step + n) % n;
  lb.mode = null;
  draw();
}

async function setReview(status, note = '') {
  const img = current();
  if (!img) return;
  try {
    await api('/api/art/review', { slug: lb.slug, name: img.name, status, note });
    img.review = status === 'clear' ? null : { status, note };
    lb.mode = null;
    const next = items().findIndex((x, k) => k > lb.i && !x.review);
    if (status !== 'clear' && next >= 0) lb.i = next;
    draw();
    store.refresh();
  } catch (e) {
    toast(e.message, 'error');
  }
}

function draw() {
  const set = findSet(lb.slug);
  const list = items();
  const img = list[lb.i];
  if (!set || !img) return close();
  sig = JSON.stringify(set);
  const rv = img.review;
  const refs = set.references ?? [];
  const src = artUrl(lb.slug, img.path, set.ended ?? '');
  const reviewed = list.filter((x) => x.review).length;
  $('#lightbox').innerHTML = `
    <div class="lb-top">
      <div class="lb-crumb"><span class="mono faint">${esc(lb.slug)}</span>${icon('right', 14)}<b class="mono">${esc(img.name)}</b><span class="faint">${lb.i + 1} / ${list.length}</span><span class="lb-progress"><i style="width:${(reviewed / list.length) * 100}%"></i></span><span class="faint">${reviewed} reviewed</span></div>
      <div class="lb-actions">
        <div class="seg" role="group" aria-label="Background">${BGS.map((b) => `<button data-bg="${b}" class="${lb.bg === b ? 'on' : ''}" title="Background: ${b} (B)"><i class="sw sw-${b}"></i></button>`).join('')}</div>
        ${refs.length ? `<button class="btn btn-ghost sm ${lb.ref ? 'on' : ''}" data-cmp>${icon('compare', 14)}Compare</button>` : ''}
        <button class="btn btn-ghost sm" data-zoom>${lb.actual ? '100%' : 'Fit'}</button>
        <button class="icon-btn lb-close" data-close aria-label="Close (Esc)">${icon('x', 18)}</button>
      </div>
    </div>
    <div class="lb-main">
      <button class="lb-nav prev" data-nav="-1" aria-label="Previous">${icon('left', 22)}</button>
      <div class="lb-stage bg-${lb.bg}${lb.actual ? ' actual' : ''}">
        <figure><img id="lb-img" src="${src}" alt="${esc(img.name)}"/><figcaption id="lb-size">${esc(img.name)}</figcaption></figure>
        ${lb.ref ? `<figure class="ref"><img src="${artUrl(lb.slug, lb.ref)}" alt="reference"/><figcaption>Reference · ${esc(lb.ref.split('/').pop())}</figcaption></figure>` : ''}
      </div>
      <button class="lb-nav next" data-nav="1" aria-label="Next">${icon('right', 22)}</button>
      <aside class="lb-side">
        <section><h5>Brief</h5><p>${esc(img.brief || 'No brief line for this file.')}</p></section>
        <section><h5>File</h5><div class="kv"><span>State</span><span>${img.state === 'draft' ? 'Draft (not delivered)' : 'Delivered'}</span><span>Size</span><span id="lb-dim">—</span><span>Set</span><span class="mono">${esc(set.title)}</span></div></section>
        ${refs.length ? `<section><h5>References</h5><div class="refs">${refs.map((r) => `<button class="ref-thumb checker ${lb.ref === r ? 'on' : ''}" data-ref="${esc(r)}" title="${esc(r)}"><img src="${artUrl(lb.slug, r)}" alt=""/></button>`).join('')}</div></section>` : ''}
        <section class="review">
          <h5>Review</h5>
          ${rv ? `<div class="rv-state rv-${rv.status}">${icon(rv.status === 'approved' ? 'check' : rv.status === 'redoing' ? 'refresh' : 'pencil', 14)}<span>${rv.status === 'approved' ? 'Approved' : rv.status === 'redoing' ? 'Being redone' : 'Needs changes'}</span></div>${rv.note ? `<blockquote>${esc(rv.note)}</blockquote>` : ''}` : `<div class="rv-state">Not reviewed yet</div>`}
          ${lb.mode === 'changes' ? `
            <label class="field"><span>What should change?</span><textarea id="rv-note" rows="4" placeholder="e.g. Flame too small, make the outline thicker. Goes into the redo brief.">${esc(rv?.note ?? '')}</textarea></label>
            <div class="rv-btns"><button class="btn btn-ghost" data-cancel>Cancel</button><button class="btn btn-warn" data-save>${icon('pencil', 14)}Save <kbd>⌘↵</kbd></button></div>`
          : `<div class="rv-btns">
              <button class="btn btn-ok" data-approve>${icon('check', 15)}Approve <kbd>A</kbd></button>
              <button class="btn btn-warn" data-changes>${icon('pencil', 15)}Changes <kbd>C</kbd></button>
            </div>
            ${rv && rv.status !== 'redoing' ? `<button class="link" data-clear>Clear review</button>` : ''}`}
        </section>
      </aside>
    </div>
    <div class="lb-strip">${list.map((x, k) => `<button class="strip-thumb checker ${k === lb.i ? 'on' : ''} ${x.review ? `r-${x.review.status}` : ''}" data-k="${k}" title="${esc(x.name)}"><img src="${artUrl(lb.slug, x.path, set.ended ?? '')}" alt="" loading="lazy"/></button>`).join('')}</div>`;
  const el = $('#lb-img');
  const dims = () => ($('#lb-dim').textContent = `${el.naturalWidth} × ${el.naturalHeight}px`);
  el.complete ? dims() : (el.onload = dims);
  $('#lightbox .strip-thumb.on')?.scrollIntoView({ inline: 'center', block: 'nearest' });
  if (lb.mode === 'changes') $('#rv-note')?.focus();
}

export function initLightbox() {
  const root = $('#lightbox');
  root.addEventListener('click', (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.close != null) return close();
    if (t.dataset.nav) return go(Number(t.dataset.nav));
    if (t.dataset.k) {
      lb.i = Number(t.dataset.k);
      lb.mode = null;
      return draw();
    }
    if (t.dataset.bg) lb.bg = t.dataset.bg;
    if (t.dataset.zoom != null) lb.actual = !lb.actual;
    if (t.dataset.cmp != null) lb.ref = lb.ref ? null : findSet(lb.slug).references[0];
    if (t.dataset.ref) lb.ref = lb.ref === t.dataset.ref ? null : t.dataset.ref;
    if (t.dataset.approve != null) return setReview('approved');
    if (t.dataset.changes != null) lb.mode = 'changes';
    if (t.dataset.cancel != null) lb.mode = null;
    if (t.dataset.save != null) return saveNote();
    if (t.dataset.clear != null) return setReview('clear');
    draw();
  });
  document.addEventListener('keydown', (e) => {
    if (root.hidden) return;
    const typing = e.target.tagName === 'TEXTAREA';
    if (e.key === 'Escape') return typing ? ((lb.mode = null), draw()) : close();
    if (typing) {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) saveNote();
      return;
    }
    const k = e.key.toLowerCase();
    if (k === 'arrowright') go(1);
    else if (k === 'arrowleft') go(-1);
    else if (k === 'a') setReview('approved');
    else if (k === 'c') {
      lb.mode = 'changes';
      draw();
      e.preventDefault();
    } else if (k === 'b') {
      lb.bg = BGS[(BGS.indexOf(lb.bg) + 1) % BGS.length];
      draw();
    } else if (k === 'f') {
      lb.actual = !lb.actual;
      draw();
    }
  });
}

function saveNote() {
  const note = $('#rv-note')?.value.trim() ?? '';
  if (!note) return toast('Say what should change, so the redo knows.', 'error');
  setReview('changes', note);
}
