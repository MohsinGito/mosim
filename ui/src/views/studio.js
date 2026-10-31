import { $, api, ago, esc, icon, toast } from '../ui.js';
import { openDrawer, stepChip } from './agent.js';
import { bindDrop, bindPicks, closeSheet, openSheet, picked } from './sheet.js';

const TYPES = [
  ['film', 'Trailer', 'Story of the game, 30-60 s'],
  ['play', 'Video ad', 'Paid UA, hook in 2 s'],
  ['sparkles', 'Meme ad', 'Sarcastic organic social'],
  ['image', 'Static ads', 'Meta, TikTok, Google sizes'],
  ['grid', 'Store screenshots', 'App Store and Play'],
  ['wand', 'AI cinematic', 'Seedance intro or boss reveal'],
  ['book', 'Explainer', 'Story first, then gameplay'],
  ['zap', 'Short', 'TikTok, Reels, Shorts'],
];
const s = { tab: 'deliveries', data: null, image: null };
let root;
let timer = 0;

export function mount(el) {
  root = el;
  el.innerHTML = `<div class="page">
    <div class="page-head"><div><h1>Studio</h1><p>Trailers, ads, shorts and store art from the real game. AI video by Seedance, music and sound by ElevenLabs.</p></div>
      <span class="spacer"></span><button class="btn btn-brand" data-act="new">${icon('plus', 14)}New content</button></div>
    <div data-profile></div>
    <div class="studio-grid">
      <form class="card card-pad" data-seed>
        <div class="section-h tight"><h2>${icon('wand', 15)} Seedance take</h2><span class="spacer"></span><span class="faint small">AI video, saved to the library</span></div>
        <label class="field"><span>Prompt</span><textarea class="textarea" name="prompt" rows="3" placeholder="Slow push-in on the hero in a storm, warm light, in the game art style" required></textarea></label>
        <div class="row wrap gap">
          <div class="field"><span>Length</span><div class="picks sm" data-sec>${[5, 8, 10].map((v) => `<button type="button" class="pick" data-v="${v}" aria-pressed="${v === 5}">${v}s</button>`).join('')}</div></div>
          <div class="field"><span>Size</span><div class="picks sm" data-aspect>${['9:16', '16:9', '1:1', '4:5'].map((v) => `<button type="button" class="pick" data-v="${v}" aria-pressed="${v === '9:16'}">${v}</button>`).join('')}</div></div>
        </div>
        <div class="field"><span>First frame (optional)</span><div class="drop" data-drop tabindex="0" role="button" aria-label="Add a first frame">${icon('upload', 20)}<span>Drop a game frame to animate it</span><input type="file" accept="image/png,image/jpeg,image/webp" hidden></div></div>
        <pre class="code" data-dry hidden></pre>
        <div class="row"><button class="btn" type="button" data-act="dry">${icon('coins', 14)}Cost guess</button><span class="spacer"></span><button class="btn btn-brand" type="submit">${icon('play', 14)}Generate</button></div>
      </form>
      <div class="card card-pad" data-jobs></div>
    </div>
    <div class="section-h"><nav class="seg" data-tabs>${[['deliveries', 'Deliveries'], ['ai', 'AI takes'], ['shots', 'Filmed shots']].map(([k, l]) => `<button data-tab="${k}" aria-selected="${k === s.tab}">${l}</button>`).join('')}</nav><span class="spacer"></span><span class="faint small mono" data-lib></span></div>
    <div class="media-grid" data-media></div>
  </div>`;
  bindPicks(el.querySelector('[data-sec]'), true);
  bindPicks(el.querySelector('[data-aspect]'), true);
  bindDrop(el.querySelector('[data-drop]'), (data) => {
    s.image = data;
    el.querySelector('[data-drop]').firstElementChild.outerHTML = `<img src="${data}" alt="">`;
    el.querySelector('[data-drop] span').textContent = 'First frame added';
  });
  el.addEventListener('click', onClick);
  el.querySelector('[data-seed]').addEventListener('submit', (e) => (e.preventDefault(), seed(false)));
}

export function show() {
  load();
}

async function load() {
  clearTimeout(timer);
  try {
    s.data = await api('/api/studio');
  } catch (e) {
    return toast(e.message, 'error');
  }
  draw();
  if (s.data.pending.length || s.data.jobs.some((j) => j.step === 'running')) timer = setTimeout(() => document.body.dataset.view === 'studio' && load(), 5000);
}

function draw() {
  const d = s.data;
  const b = d.brand ?? {};
  root.querySelector('[data-profile]').innerHTML = d.profile
    ? `<div class="card card-pad profile"><div class="swatches">${['accent', 'text', 'outline'].filter((k) => b[k]).map((k) => `<i style="background:${esc(b[k])}" title="${k} ${esc(b[k])}"></i>`).join('')}</div>
        <div class="grow"><b>${esc(d.name)}</b> <span class="faint small">· port ${esc(d.port)} · ${d.plans.length} plans · ${d.shots.length} filmed shots</span><div class="faint small clip">${esc(d.art)}</div></div>
        <span class="chip chip-done">Profile <span class="mono">${esc(d.profile)}</span></span></div>`
    : `<div class="banner ask">${icon('help', 16)}<span><b>No studio profile yet.</b> The first job creates <code>tools/promotions</code> for this game.</span></div>`;
  root.querySelector('[data-jobs]').innerHTML = `<div class="section-h tight"><h2>${icon('bot', 15)} Content jobs</h2></div>${d.pending.length ? d.pending.map((n) => `<div class="job-row static">${icon('loader', 14, 'spin')}<span class="grow clip">Seedance · ${esc(n)}</span><span class="chip chip-active">Rendering</span></div>`).join('') : ''}
    ${d.jobs.length ? d.jobs.slice(0, 8).map((j) => `<button class="job-row" data-job="${j.id}"><span class="grow"><b class="clip">${esc(j.title)}</b><em class="clip">${esc(j.step === 'running' ? j.last ?? '' : ago(j.updated))}</em></span>${stepChip(j.step)}</button>`).join('') : `<div class="empty small">${icon('film', 24)}<div>No content jobs yet</div><p>New content plans it with you first, then films the real game and edits.</p></div>`}`;
  root.querySelector('[data-lib]').textContent = d.library;
  drawMedia();
}

function drawMedia() {
  const d = s.data;
  const list = d[s.tab] ?? [];
  root.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === s.tab)));
  root.querySelector('[data-media]').innerHTML = list.length
    ? list.map((m) => `<figure class="media"><button class="media-open" data-open="${esc(m.path)}" data-video="${m.video}" aria-label="Open ${esc(m.name)}">
        ${m.video ? `<video src="/media?f=${encodeURIComponent(m.path)}#t=0.5" muted preload="metadata" playsinline></video><span class="media-badge">${icon('play', 11)}</span>` : `<img src="/media?f=${encodeURIComponent(m.path)}" alt="" loading="lazy">`}</button>
        <figcaption class="clip" title="${esc(m.path)}">${esc(s.tab === 'shots' ? m.name : m.path)}</figcaption></figure>`).join('')
    : `<div class="empty">${icon('film', 26)}<div>Nothing here yet</div><p>${s.tab === 'shots' ? 'Shots appear once a job films the game.' : s.tab === 'ai' ? 'Generate a Seedance take above.' : 'Finished jobs deliver here.'}</p></div>`;
  root.querySelectorAll('.media video').forEach((v) => {
    v.parentElement.addEventListener('mouseenter', () => v.play().catch(() => {}));
    v.parentElement.addEventListener('mouseleave', () => v.pause());
  });
}

async function seed(dry) {
  const f = root.querySelector('[data-seed]');
  const body = { prompt: f.elements.prompt.value.trim(), seconds: Number(picked(root.querySelector('[data-sec]'))[0]), aspect: picked(root.querySelector('[data-aspect]'))[0], image: s.image, dry };
  if (!body.prompt) return f.elements.prompt.focus();
  try {
    const r = await api('/api/studio/seedance', body);
    if (dry) {
      const pre = root.querySelector('[data-dry]');
      pre.hidden = false;
      pre.textContent = r.dry;
    } else {
      toast('Seedance is rendering. It lands in AI takes.');
      s.tab = 'ai';
      load();
    }
  } catch (err) {
    toast(err.message, 'error');
  }
}

function play(path, video) {
  const url = `/media?f=${encodeURIComponent(path)}`;
  openSheet({
    title: path.split('/').pop(),
    sub: path,
    html: video ? `<video class="media-full" src="${url}" controls autoplay playsinline></video>` : `<img class="media-full" src="${url}" alt="">`,
    foot: `<a class="btn btn-ghost" href="${url}" download>${icon('download', 14)}Download</a><span class="spacer"></span><button class="btn" data-close>Close</button>`,
  }).querySelector('.sheet-foot [data-close]').onclick = closeSheet;
}

function newJob() {
  const d = openSheet({
    title: 'New content',
    sub: 'The agent plans with you first and waits for your OK before filming.',
    html: `<div class="field"><span>Type</span><div class="tiles" id="sj-type">${TYPES.map(([ic, t, e], i) => `<button type="button" class="tile" data-v="${t}" aria-pressed="${i === 1}">${icon(ic, 18)}<b>${t}</b><em>${e}</em></button>`).join('')}</div></div>
      <label class="field"><span>Name</span><input class="input" id="sj-title" placeholder="Boss giant hook test"></label>
      <label class="field"><span>Brief</span><textarea class="textarea" id="sj-brief" rows="4" placeholder="Who it's for, the one idea to sell, any shots you want, where it runs…"></textarea></label>
      <div class="row wrap gap">
        <div class="field"><span>Lengths</span><div class="picks sm" id="sj-len">${['6s', '15s', '30s', '60s'].map((v) => `<button type="button" class="pick" data-v="${v}" aria-pressed="${v === '15s'}">${v}</button>`).join('')}</div></div>
        <div class="field"><span>Sizes</span><div class="picks sm" id="sj-ratio">${['9:16', '4:5', '1:1', '16:9'].map((v) => `<button type="button" class="pick" data-v="${v}" aria-pressed="${v === '9:16'}">${v}</button>`).join('')}</div></div>
      </div>`,
    foot: `<span class="faint small">Delivers to the game's library</span><span class="spacer"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-brand" id="sj-go">${icon('sparkles', 14)}Plan it</button>`,
  });
  d.querySelector('.sheet-foot [data-close]').onclick = closeSheet;
  bindPicks($('#sj-type'), true);
  bindPicks($('#sj-len'));
  bindPicks($('#sj-ratio'));
  $('#sj-go').onclick = async () => {
    const body = { type: picked($('#sj-type'))[0], title: $('#sj-title').value.trim(), brief: $('#sj-brief').value.trim(), lengths: picked($('#sj-len')), ratios: picked($('#sj-ratio')) };
    if (!body.title) return $('#sj-title').focus();
    if (!body.brief) return $('#sj-brief').focus();
    try {
      const j = await api('/api/studio/new', body);
      closeSheet();
      openDrawer(j.id);
      load();
    } catch (err) {
      toast(err.message, 'error');
    }
  };
  $('#sj-title').focus();
}

function onClick(e) {
  const t = e.target;
  const tab = t.closest('[data-tab]');
  if (tab && root.contains(tab)) return (s.tab = tab.dataset.tab), drawMedia();
  const job = t.closest('[data-job]');
  if (job) return openDrawer(job.dataset.job);
  const open = t.closest('[data-open]');
  if (open) return play(open.dataset.open, open.dataset.video === 'true');
  const act = t.closest('[data-act]')?.dataset.act;
  if (act === 'new') newJob();
  if (act === 'dry') seed(true);
}
