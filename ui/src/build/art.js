import { $, ago, api, artUrl, esc, icon, store, toast } from '../ui.js';
import { openLightbox, refreshLightbox } from './lightbox.js';

const a = { filter: 'all', scope: 'phase' };
const RV = { approved: ['check', 'Approved'], changes: ['pencil', 'Needs changes'], redoing: ['refresh', 'Redoing'] };
const ST = { done: 'done', warning: 'done', generating: 'active', queued: 'wait', failed: 'failed' };

export function sets() {
  const d = store.data;
  const ps = a.scope === 'all' || !store.phase() ? d.phases : [store.phase()];
  return ps.flatMap((p) => p.art.map((s) => ({ ...s, phase: p.n })));
}

const matches = (img) =>
  a.filter === 'all' ||
  (a.filter === 'review' && img.path && !img.review) ||
  (a.filter === 'approved' && img.review?.status === 'approved') ||
  (a.filter === 'changes' && ['changes', 'redoing'].includes(img.review?.status));

export const reviewQueue = () => store.data.phases.flatMap((p) => p.art).flatMap((s) => s.images).filter((i) => i.path && !i.review).length;

function tile(s, img) {
  const rv = img.review?.status;
  return `<button class="tile${rv ? ` r-${rv}` : ''}" data-slug="${s.slug}" data-name="${esc(img.name)}" ${img.path ? '' : 'disabled'} title="${esc(img.brief)}">
    <div class="thumb checker">${img.path ? `<img src="${artUrl(s.slug, img.path, s.ended ?? '')}" alt="${esc(img.name)}" loading="lazy"/>` : `<span class="pending">${s.status === 'generating' ? icon('loader', 18, 'spin') : icon('image', 18)}<em>${s.status === 'generating' ? 'Generating' : 'Not made'}</em></span>`}</div>
    ${rv ? `<span class="badge b-${rv}" title="${RV[rv][1]}">${icon(RV[rv][0], 12)}</span>` : ''}
    <div class="tile-cap"><span class="mono">${esc(img.name.replace(/\.png$/, ''))}</span>${img.state === 'draft' ? '<span class="tstate">draft</span>' : ''}</div>
  </button>`;
}

function redoRow(s, r) {
  const st = r.art.status;
  const ready = ['done', 'warning'].includes(st);
  const blocked = store.busy();
  return `<div class="redo-row">
    ${icon('refresh', 13)}<span class="mono">${esc(r.slug)}</span><span class="faint">${r.files.length} file${r.files.length > 1 ? 's' : ''}</span>
    <span class="chip chip-${ST[st]}">${st === 'generating' ? `${icon('loader', 11, 'spin')}Generating` : st}</span>
    <span class="spacer"></span>
    ${r.integrate ? `<span class="faint">Swapped in ${ago(r.integrate)}</span>` : ready ? `<button class="btn btn-primary sm" data-integrate="${r.slug}" data-slug="${s.slug}" data-phase="${s.phase}" ${blocked ? `disabled title="${esc(blocked)}"` : ''}>${icon('sparkles', 13)}Swap into game</button>` : ''}
  </div>
  ${r.art.images.some((i) => i.path) ? `<div class="redo-grid">${r.art.images.map((i) => tile(r.art, i)).join('')}</div>` : ''}`;
}

function setHtml(s) {
  const imgs = s.images.filter(matches);
  const unreviewed = s.images.filter((i) => i.path && !i.review).length;
  const changes = s.images.filter((i) => i.review?.status === 'changes').length;
  const done = s.images.filter((i) => i.path).length;
  return `<section class="art-set${store.artFocus === s.slug ? ' focus' : ''}" id="set-${s.slug}">
    <header>
      <div class="as-titles"><div class="as-title">${esc(s.title)}</div><div class="as-sub"><span class="mono">${esc(s.slug)}</span> · Phase ${s.phase} · ${done}/${s.images.length} made</div></div>
      <span class="chip chip-${ST[s.status]}">${s.status === 'generating' ? `${icon('loader', 11, 'spin')}Generating` : s.status}</span>
    </header>
    ${s.error ? `<div class="as-alert">${icon('alert', 13)}<span>${esc(s.error)}</span></div>` : ''}
    ${s.warning ? `<div class="as-alert warn">${icon('alert', 13)}<span>${esc(s.warning)}</span></div>` : ''}
    ${unreviewed || changes ? `<div class="as-actions">
      ${unreviewed ? `<button class="btn btn-ghost sm" data-approve-all="${s.slug}">${icon('check', 13)}Approve ${unreviewed} left</button>` : ''}
      ${changes ? `<button class="btn btn-primary sm" data-redo="${s.slug}">${icon('refresh', 13)}Redo ${changes} image${changes > 1 ? 's' : ''}</button>` : ''}
    </div>` : ''}
    ${s.redos.map((r) => redoRow(s, r)).join('')}
    ${imgs.length ? `<div class="art-grid">${imgs.map((i) => tile(s, i)).join('')}</div>` : `<div class="faint small">Nothing in this filter.</div>`}
  </section>`;
}

export function initArt() {
  const panel = $('#panel-art');
  panel.innerHTML = `
    <div class="art-head">
      <div class="seg" id="art-filter" role="group" aria-label="Filter">
        <button data-f="all">All</button><button data-f="review">To review</button><button data-f="approved">Approved</button><button data-f="changes">Changes</button>
      </div>
      <div class="seg" id="art-scope" role="group" aria-label="Scope">
        <button data-s="phase">This phase</button><button data-s="all">All</button>
      </div>
    </div>
    <div class="art-body" id="art-body"></div>`;
  panel.addEventListener('click', async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.f) a.filter = t.dataset.f;
    if (t.dataset.s) a.scope = t.dataset.s;
    if (t.dataset.f || t.dataset.s) return renderArt();
    try {
      if (t.dataset.name) return openLightbox(t.dataset.slug, t.dataset.name);
      if (t.dataset.approveAll) {
        const s = sets().find((x) => x.slug === t.dataset.approveAll);
        for (const i of s.images.filter((i) => i.path && !i.review)) await api('/api/art/review', { slug: s.slug, name: i.name, status: 'approved' });
        toast('All approved');
      }
      if (t.dataset.redo) {
        const r = await api('/api/art/redo', { slug: t.dataset.redo });
        toast(`Redo started: ${r.redo}`);
      }
      if (t.dataset.integrate) {
        await api('/api/art/integrate', { v: store.data.version, phase: t.dataset.phase, slug: t.dataset.slug, redo: t.dataset.integrate });
        toast('An agent is swapping the new art in. Follow it in the Agent tab.');
      }
      store.refresh();
    } catch (err) {
      toast(err.message, 'error');
    }
  });
}

let lastHtml = '';
export function renderArt() {
  const d = store.data;
  if (!d) return;
  document.querySelectorAll('#art-filter button').forEach((b) => b.classList.toggle('on', b.dataset.f === a.filter));
  document.querySelectorAll('#art-scope button').forEach((b) => b.classList.toggle('on', b.dataset.s === a.scope));
  const list = sets();
  const html = list.length
    ? list.map(setHtml).join('')
    : `<div class="empty">${icon('image', 28)}<div>No art here yet</div><p>${a.scope === 'phase' ? 'This phase has no art jobs. Try "All".' : 'Art jobs appear when a build agent writes briefs.'}</p></div>`;
  if (html !== lastHtml) {
    $('#art-body').innerHTML = html;
    lastHtml = html;
  }
  if (store.artFocus) {
    $(`#set-${CSS.escape(store.artFocus)}`)?.scrollIntoView({ block: 'start', behavior: 'smooth' });
    store.artFocus = null;
  }
  refreshLightbox();
}
