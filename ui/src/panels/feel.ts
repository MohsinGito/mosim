import { PRESETS } from '../../../modules/feel/presets';
import { createFeel, type Layer, type Sequence } from '../../../modules/feel/runtime';
import { ago, api, esc, icon, toast } from '../ui.js';
import { closeSheet, openSheet } from '../views/sheet.js';

type Job = { id: string; step: string; title: string };
type Detail = { slug: string; seq: Sequence; raw: string; request: string; files: Record<string, string[]>; jobs: Job[]; dir: string };
type Item = { slug: string; name: string; moment: string; layers: number; at: number; job: { id: string; step: string } | null };
// What's on the stage: a saved sequence, or a starter that isn't saved yet.
type Current = { slug: string; d: Detail } | { preset: string };

const KEY = 'klin.feel';
const TYPE_IC: Record<string, string> = { shake: 'expand', zoom: 'zoomIn', flash: 'zap', hitstop: 'pause', particles: 'sparkles', ring: 'refresh', sprite: 'film', popup: 'chat', sound: 'music', haptic: 'smartphone', squash: 'compare' };
const VARS = { dmg: 128, amount: 25 };

// How long a layer lasts, for the timeline.
function span(l: Layer) {
  const n = (v: unknown, d: number) => (typeof v === 'number' ? v : Array.isArray(v) ? Math.max(...(v as number[])) : d);
  if (l.type === 'particles') return n(l.emit, 0) + n(l.life, 650);
  if (l.type === 'sprite') return (n(l.frames, 1) / n(l.fps, 30)) * 1000 * n(l.loop, 1);
  if (l.type === 'sound') return 400;
  if (l.type === 'haptic') return 60;
  return n(l.ms, l.type === 'popup' ? 700 : 200);
}

// One line on what a layer does.
function sum(l: Layer) {
  const c = (v: unknown) => (Array.isArray(v) ? v : v ? [v] : []).filter((x) => typeof x === 'string').map((x) => `<i class="fe-dot" style="background:${esc(x)}"></i>`).join('');
  switch (l.type) {
    case 'shake': return `${l.amp ?? 6}px`;
    case 'zoom': return `${Math.round(Number(l.amount ?? 0.04) * 100)}%`;
    case 'flash': return `${c(l.color ?? '#fff')}${l.area === 'circle' ? 'circle' : 'screen'}`;
    case 'hitstop': return `${l.ms ?? 60} ms`;
    case 'particles': return `${c(l.color)}${l.count ?? 12} × ${esc(String(l.texture ?? 'builtin:dot').replace(/^builtin:|^textures\//, ''))}`;
    case 'ring': return c(l.color ?? '#fff');
    case 'sprite': return esc(String(l.sheet ?? '').replace(/^sheets\//, ''));
    case 'popup': return `${c(l.color ?? '#fff')}“${esc(String(l.text ?? ''))}”`;
    case 'sound': return esc(String(l.file ?? '').replace(/^sounds\//, ''));
    default: return '';
  }
}

export function feelPanel(el: HTMLElement, args: string[] = []) {
  el.classList.add('fe');
  let prefs = { intensity: 2, slow: false, loop: false, bg: '' };
  try { prefs = { ...prefs, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }; } catch {}
  const savePrefs = () => {
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { prefs.bg = ''; }
  };
  let items: Item[] = [];
  let cur: Current | null = null;
  let seq: Sequence = { layers: [] };
  let dirty = false;
  let loopTimer = 0;
  let pollTimer = 0;
  let hold = 0;

  el.innerHTML = `
    <aside class="fe-side">
      <div class="fe-side-h"><b>Sequences</b><button class="icon-btn sm" data-new title="New sequence" aria-label="New sequence">${icon('plus', 15)}</button></div>
      <div class="fe-list" data-list></div>
      <div class="fe-side-h"><b>Starters</b></div>
      <div class="fe-list" data-presets>${PRESETS.map((p) => `<button class="fe-item" data-preset="${p.id}">${icon('sparkles', 13)}<span class="clip">${esc(p.label)}</span></button>`).join('')}</div>
    </aside>
    <section class="fe-main">
      <div class="fe-bar">
        <div class="fe-title" data-title></div>
        <span class="spacer"></span>
        <span class="fe-job" data-job></span>
        <nav class="seg fe-seg" data-int title="Intensity">${[1, 2, 3].map((i) => `<button data-i="${i}" aria-selected="${prefs.intensity === i}">${['Subtle', 'Normal', 'Juicy'][i - 1]}</button>`).join('')}</nav>
        <button class="btn btn-ghost sm" data-slow aria-pressed="${prefs.slow}" title="Slow motion (S)">¼×</button>
        <button class="btn btn-ghost sm" data-loop aria-pressed="${prefs.loop}" title="Loop (L)">${icon('refresh', 13)}Loop</button>
        <button class="btn sm" data-replay title="Play (Space)">${icon('play', 13)}Play</button>
        <span class="fe-div"></span>
        <span data-acts></span>
      </div>
      <div class="fe-stage" data-stage tabindex="0">
        <div class="fe-world" data-world>
          <div class="fe-bg" data-bg></div>
          <div class="fe-dummy" data-dummy><i></i><i></i></div>
        </div>
        <div class="fe-tip">Click anywhere to play it there · drop an image for the backdrop${prefs.bg ? ' · <button class="link" data-bg-x>clear backdrop</button>' : ''}</div>
      </div>
      <div class="fe-bottom">
        <div class="fe-layers"><div class="fe-layers-h"><b>Layers</b><span class="faint small" data-len></span></div><div data-layers></div><div class="fe-files" data-files></div></div>
        <div class="fe-code">
          <textarea class="mono" data-json spellcheck="false" aria-label="Sequence JSON"></textarea>
          <div class="fe-code-foot"><span class="fe-err small" data-err></span><span class="spacer"></span><button class="btn sm" data-apply title="⌘S">Apply</button></div>
        </div>
      </div>
    </section>`;

  const q = <T extends HTMLElement = HTMLElement>(s: string) => el.querySelector<T>(s)!;
  const stage = q('[data-stage]');
  const dummy = q('[data-dummy]');
  const json = q<HTMLTextAreaElement>('[data-json]');
  const feel = createFeel({ host: stage, shake: q('[data-world]') });
  const base = () => (cur && 'slug' in cur ? `/feel-file/${cur.slug}/` : '');

  // The stand-in freezes for hit-stop, like the game would.
  const onFeel = (e: Event) => {
    const d = (e as CustomEvent).detail;
    if (d.type !== 'hitstop' || !el.isConnected) return;
    dummy.classList.add('stopped');
    clearTimeout(hold);
    hold = window.setTimeout(() => dummy.classList.remove('stopped'), d.ms / (prefs.slow ? 0.25 : 1));
  };
  window.addEventListener('klin-feel', onFeel);

  function play(at?: { x: number; y: number }) {
    feel.setBase(base());
    const r = stage.getBoundingClientRect(), b = dummy.getBoundingClientRect();
    const p = at ?? { x: b.left - r.left + b.width / 2, y: b.top - r.top + b.height / 2 };
    return feel.play(seq, p, { intensity: prefs.intensity, speed: prefs.slow ? 0.25 : 1, vars: VARS, target: dummy });
  }
  function loop() {
    clearTimeout(loopTimer);
    if (!prefs.loop || !el.isConnected) return;
    const ms = play();
    loopTimer = window.setTimeout(loop, (Math.max(ms, 300) + 700) / (prefs.slow ? 0.25 : 1));
  }
  const replay = () => (prefs.loop ? loop() : play());

  function paintBg() {
    q('[data-bg]').style.backgroundImage = prefs.bg ? `url("${prefs.bg}")` : '';
    stage.classList.toggle('has-bg', !!prefs.bg);
    q('.fe-tip').innerHTML = `Click anywhere to play it there · drop an image for the backdrop${prefs.bg ? ' · <button class="link" data-bg-x>clear backdrop</button>' : ''}`;
  }

  function paintList() {
    const id = cur && 'slug' in cur ? cur.slug : '';
    q('[data-list]').innerHTML = items.length
      ? items.map((i) => `<button class="fe-item${i.slug === id ? ' on' : ''}" data-slug="${esc(i.slug)}">${i.job ? icon('loader', 13, i.job.step === 'running' ? 'spin' : '') : icon('zap', 13)}<span class="clip">${esc(i.name)}</span><em>${i.job?.step === 'waiting' ? 'needs you' : ago(i.at)}</em></button>`).join('')
      : `<div class="fe-none faint small">None yet. Pick a starter or make a new one.</div>`;
    el.querySelectorAll<HTMLElement>('[data-preset]').forEach((b) => b.classList.toggle('on', !!cur && 'preset' in cur && cur.preset === b.dataset.preset));
  }

  function paintHead() {
    const id = cur && 'preset' in cur ? cur.preset : '';
    const p = id ? PRESETS.find((x) => x.id === id) : null;
    const name = p ? p.label : seq.name ?? (cur && 'slug' in cur ? cur.slug : '');
    q('[data-title]').innerHTML = cur ? `<b class="clip">${esc(name)}</b><span class="faint small clip">${p ? 'Starter · not saved' : esc(seq.moment && seq.moment !== name ? seq.moment : (cur as any).d.dir)}</span>` : '<b>Feel</b><span class="faint small">VFX and feedback sequences, previewed here and in the game</span>';
    q('[data-acts]').innerHTML = !cur ? '' : p
      ? `<button class="btn btn-brand sm" data-save-as>${icon('plus', 13)}Save as sequence</button>`
      : `<button class="btn sm" data-in-play title="Play it in every device on the Play tab">${icon('gamepad', 13)}In game</button>
         <button class="btn sm" data-revise>${icon('wand', 13)}Revise</button>
         <button class="btn btn-brand sm" data-wire>${icon('code', 13)}Wire in</button>`;
    const job = cur && 'slug' in cur ? cur.d.jobs.find((j) => j.step === 'running' || j.step === 'waiting') : null;
    q('[data-job]').innerHTML = job ? `<button class="chip chip-${job.step === 'running' ? 'active' : 'wait'}" data-open-job="${esc(job.id)}">${job.step === 'running' ? `${icon('loader', 11, 'spin')}Agent working` : 'Agent needs you'}</button>` : '';
  }

  function paintLayers() {
    const ls = seq.layers ?? [];
    const total = Math.max(300, ...ls.filter((l) => !l.off).map((l) => (l.t ?? 0) + span(l)));
    q('[data-len]').textContent = ls.length ? `${ls.length} layers · ${Math.round(total)} ms` : '';
    q('[data-layers]').innerHTML = ls.length
      ? ls.map((l, i) => {
          const t = l.t ?? 0;
          return `<div class="fe-layer${l.off ? ' off' : ''}">
            <input type="checkbox" data-toggle="${i}" ${l.off ? '' : 'checked'} aria-label="Play ${esc(l.type)}">
            <span class="fe-ly-name">${icon(TYPE_IC[l.type] ?? 'zap', 12)}<b>${esc(l.label ?? l.type)}</b><span class="faint clip">${sum(l)}</span></span>
            <span class="fe-track"><i style="left:${(t / total) * 100}%;width:${Math.max(1.5, (span(l) / total) * 100)}%"></i></span>
          </div>`;
        }).join('')
      : '<div class="fe-none faint small">No layers yet. An agent is writing them, or add some in the JSON.</div>';
    const f = cur && 'slug' in cur ? cur.d.files : null;
    const files = f ? [...(f.textures ?? []), ...(f.sheets ?? []), ...(f.sounds ?? [])] : [];
    q('[data-files]').innerHTML = files.length
      ? files.map((p) => /\.(png|webp)$/.test(p) ? `<span class="fe-file" title="${esc(p)}"><img src="${base()}${p}" alt=""><em class="clip">${esc(p.split('/')[1])}</em></span>` : `<span class="fe-file" title="${esc(p)}">${icon('music', 14)}<em class="clip">${esc(p.split('/')[1])}</em></span>`).join('')
      : '';
  }

  function paintJson() {
    json.value = JSON.stringify(seq, null, 2);
    dirty = false;
    q('[data-err]').textContent = '';
  }
  const paint = () => (paintList(), paintHead(), paintLayers(), paintJson());

  async function persist() {
    if (!cur || !('slug' in cur)) return true;
    try {
      cur.d = await api('/api/feel/save', { slug: cur.slug, seq });
      return true;
    } catch (e) {
      q('[data-err]').textContent = (e as Error).message;
      return false;
    }
  }

  async function loadList() {
    items = await api('/api/feel').catch(() => []);
    paintList();
  }

  async function openSaved(slug: string, again = false) {
    try {
      const d: Detail = await api(`/api/feel/one?s=${encodeURIComponent(slug)}`);
      const changed = !(cur && 'slug' in cur && cur.slug === slug && cur.d.raw === d.raw);
      cur = { slug, d };
      // An agent's edit lands while the user isn't typing: show it and play it.
      if (changed && !dirty) {
        seq = d.seq;
        paint();
        if (again) replay();
      } else (paintList(), paintHead(), changed || paintLayers());
      schedule();
    } catch (e) {
      toast((e as Error).message, 'error');
    }
  }

  function openPreset(id: string) {
    const p = PRESETS.find((x) => x.id === id);
    if (!p) return;
    cur = { preset: id };
    seq = structuredClone(p.seq);
    paint();
    replay();
  }

  // While an agent works on the open sequence, pick up its edits.
  function schedule() {
    clearTimeout(pollTimer);
    const live = cur && 'slug' in cur && cur.d.jobs.some((j) => j.step === 'running');
    pollTimer = window.setTimeout(async () => {
      if (!el.isConnected) return;
      await loadList();
      if (cur && 'slug' in cur) await openSaved(cur.slug, true);
      else schedule();
    }, live ? 2500 : 10000);
  }

  async function apply() {
    let next: Sequence;
    try {
      next = JSON.parse(json.value);
      if (!Array.isArray(next?.layers)) throw new Error('A sequence needs a "layers" list.');
    } catch (e) {
      q('[data-err]').textContent = (e as Error).message;
      return;
    }
    seq = next;
    if (!(await persist())) return;
    dirty = false;
    q('[data-err]').textContent = '';
    paintLayers();
    paintHead();
    replay();
  }

  function newSheet(from?: string) {
    const p = from ? PRESETS.find((x) => x.id === from) : null;
    const d: HTMLElement = openSheet({
      title: p ? `Save “${p.label}”` : 'New feedback sequence',
      sub: 'Name the moment. Describe it and an agent makes it in the game’s style: layers first, then its own textures and sound with Codex and ElevenLabs.',
      html: `<label class="field"><span>Moment</span><input class="input" id="fe-name" value="${esc(p?.label ?? '')}" placeholder="e.g. Coin pickup, Boss crit, Chest open"></label>
        <label class="field"><span>What should it feel like? <em class="faint">(optional: leave empty to just save it)</em></span><textarea class="textarea" id="fe-ask" rows="4" placeholder="e.g. Warm and chunky. Little wax droplets fly out, a soft candle-glow flash, a satisfying tick. Use our own textures."></textarea></label>
        ${p ? '' : `<label class="field"><span>Start from</span><select class="select" id="fe-from"><option value="">Nothing</option>${PRESETS.map((x) => `<option value="${x.id}">${esc(x.label)}</option>`).join('')}</select></label>`}`,
      foot: `<span class="faint small">Previews only · doesn’t touch game code</span><span class="spacer"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-brand" id="fe-go">${icon('wand', 14)}Create</button>`,
    });
    (d.querySelector('.sheet-foot [data-close]') as HTMLElement).onclick = closeSheet;
    const go = d.querySelector<HTMLButtonElement>('#fe-go')!;
    const name = d.querySelector<HTMLInputElement>('#fe-name')!;
    go.onclick = async () => {
      if (!name.value.trim()) return name.focus();
      const pick = p ?? PRESETS.find((x) => x.id === d.querySelector<HTMLSelectElement>('#fe-from')?.value);
      go.disabled = true;
      try {
        // A starter edited on the stage keeps its edits.
        const r = await api('/api/feel/new', { name: name.value.trim(), ask: d.querySelector<HTMLTextAreaElement>('#fe-ask')!.value.trim(), seq: p ? seq : pick?.seq });
        closeSheet();
        await loadList();
        await openSaved(r.slug, true);
        if (r.job) toast('An agent is making it. It shows up here as it goes.');
      } catch (e) {
        toast((e as Error).message, 'error');
        go.disabled = false;
      }
    };
    setTimeout(() => (p ? d.querySelector<HTMLElement>('#fe-ask') : name)?.focus(), 30);
  }

  function askSheet(kind: 'revise' | 'wire') {
    if (!cur || !('slug' in cur)) return;
    const slug = cur.slug;
    const d: HTMLElement = openSheet({
      title: kind === 'revise' ? 'Revise with an agent' : 'Wire it into the game',
      sub: kind === 'revise' ? 'Say what to change. The agent edits the sequence (and its textures or sound); you watch it update here.' : 'An agent finds where this moment happens and builds it with the game’s own tools, keeping these timings and colours.',
      html: `<label class="field"><span>${kind === 'revise' ? 'What to change' : 'Where it plays (optional)'}</span><textarea class="textarea" id="fe-ask" rows="4" placeholder="${kind === 'revise' ? 'e.g. Less shake, more glow. Make our own ember texture. Add a soft whoosh.' : 'e.g. When a candle sells in the shop, at the coin counter'}"></textarea></label>`,
      foot: `<span class="spacer"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-brand" id="fe-go">${icon(kind === 'revise' ? 'wand' : 'code', 14)}${kind === 'revise' ? 'Revise' : 'Wire it in'}</button>`,
    });
    (d.querySelector('.sheet-foot [data-close]') as HTMLElement).onclick = closeSheet;
    const box = d.querySelector<HTMLTextAreaElement>('#fe-ask')!;
    d.querySelector<HTMLButtonElement>('#fe-go')!.onclick = async () => {
      if (kind === 'revise' && !box.value.trim()) return box.focus();
      try {
        const j = await api(`/api/feel/${kind}`, { slug, ask: box.value.trim() });
        closeSheet();
        (window as any).klin.showJob(j.id);
        await openSaved(slug);
      } catch (e) {
        toast((e as Error).message, 'error');
      }
    };
    setTimeout(() => box.focus(), 30);
  }

  // Sends the sequence to the Play tab's devices; a game without klin-feel.js never answers.
  function inPlay() {
    const dock = (window as any).klin.dock;
    if (!dock?.getPanel('play')) return toast('Open the Play tab and start the game first.');
    let heard = false;
    const ack = () => (heard = true);
    window.addEventListener('klin:feel-ack', ack);
    window.dispatchEvent(new CustomEvent('klin:feel-play', { detail: { seq, base: location.origin + base(), intensity: prefs.intensity, speed: prefs.slow ? 0.25 : 1, vars: VARS } }));
    setTimeout(() => {
      window.removeEventListener('klin:feel-ack', ack);
      if (heard) return toast('Played in the game. Put Play beside this tab to watch both.');
      const tag = `<script src="${location.origin}/klin-feel.js"></script>`;
      const d: HTMLElement = openSheet({
        title: 'The game isn’t listening yet',
        sub: 'To preview effects inside the running game, its dev page loads Klin’s small Feel script once. It only runs in development.',
        html: `<div class="field"><span>Add to the game’s dev HTML (e.g. index.html)</span><pre class="fe-snippet mono">${esc(tag)}</pre></div>
          <p class="faint small">Is the game running on the Play tab? Once the script is in, press “In game” again; the effect plays where you last tapped in the game.</p>`,
        foot: `<button class="btn btn-ghost" data-copy>${icon('file', 14)}Copy</button><span class="spacer"></span><button class="btn btn-ghost" data-close>Close</button><button class="btn btn-brand" data-agent>${icon('wand', 14)}Have an agent add it</button>`,
      });
      (d.querySelector('.sheet-foot [data-close]') as HTMLElement).onclick = closeSheet;
      (d.querySelector('[data-copy]') as HTMLElement).onclick = () => void navigator.clipboard.writeText(tag).then(() => toast('Copied'));
      (d.querySelector('[data-agent]') as HTMLElement).onclick = async () => {
        try {
          const j = await api('/api/jobs/ask', { text: `Load Klin's Feel preview script in the game's dev page only (never in production builds): ${tag}. Use the dev-only mechanism the game already has (e.g. Vite's import.meta.env.DEV or a dev HTML), keep it out of the shipped bundle, and run the gate.` });
          closeSheet();
          (window as any).klin.showJob(j.id);
        } catch (e) {
          toast((e as Error).message, 'error');
        }
      };
    }, 700);
  }

  el.addEventListener('click', async (e) => {
    const t = e.target as HTMLElement;
    const hit = (s: string) => t.closest<HTMLElement>(s);
    if (hit('[data-bg-x]')) return (prefs.bg = ''), savePrefs(), paintBg();
    if (t.closest('[data-stage]') && !hit('button')) {
      const r = stage.getBoundingClientRect();
      stage.focus();
      return void play({ x: e.clientX - r.left, y: e.clientY - r.top });
    }
    let b: HTMLElement | null;
    if ((b = hit('[data-slug]'))) return void openSaved(b.dataset.slug!, true);
    if ((b = hit('[data-preset]'))) return openPreset(b.dataset.preset!);
    if (hit('[data-new]')) return newSheet();
    if (hit('[data-save-as]')) return newSheet((cur as { preset: string }).preset);
    if (hit('[data-revise]')) return askSheet('revise');
    if (hit('[data-wire]')) return askSheet('wire');
    if (hit('[data-in-play]')) return inPlay();
    if ((b = hit('[data-open-job]'))) return (window as any).klin.showJob(b.dataset.openJob);
    if (hit('[data-replay]')) return void replay();
    if (hit('[data-apply]')) return void apply();
    if ((b = hit('[data-i]'))) {
      prefs.intensity = Number(b.dataset.i);
      el.querySelectorAll('[data-i]').forEach((x) => x.setAttribute('aria-selected', String(x === b)));
      savePrefs();
      return void replay();
    }
    if ((b = hit('[data-slow]')) || (b = hit('[data-loop]'))) {
      const k = b.dataset.slow != null ? 'slow' : 'loop';
      prefs[k] = !prefs[k];
      b.setAttribute('aria-pressed', String(prefs[k]));
      savePrefs();
      if (k === 'loop' && !prefs.loop) clearTimeout(loopTimer);
      return void replay();
    }
  });

  el.addEventListener('change', async (e) => {
    const t = e.target as HTMLInputElement;
    if (t.dataset.toggle == null) return;
    const l = seq.layers[Number(t.dataset.toggle)];
    if (t.checked) delete l.off;
    else l.off = true;
    paintLayers();
    if (!dirty) json.value = JSON.stringify(seq, null, 2);
    await persist();
    replay();
  });

  json.addEventListener('input', () => (dirty = true));
  json.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key === 's') (e.preventDefault(), void apply());
  });
  stage.addEventListener('keydown', (e) => {
    if (e.key === ' ') (e.preventDefault(), void replay());
    if (e.key === 's') q('[data-slow]').click();
    if (e.key === 'l') q('[data-loop]').click();
  });
  stage.addEventListener('dragover', (e) => (e.preventDefault(), stage.classList.add('over')));
  stage.addEventListener('dragleave', () => stage.classList.remove('over'));
  stage.addEventListener('drop', (e) => {
    e.preventDefault();
    stage.classList.remove('over');
    const f = e.dataTransfer?.files[0];
    if (!f || !/^image\//.test(f.type)) return;
    const r = new FileReader();
    r.onload = () => ((prefs.bg = String(r.result)), savePrefs(), paintBg());
    r.readAsDataURL(f);
  });

  // The stand-in wears the game's main colour.
  void api('/api/style').then((s: { palette: string[] }) => s.palette[0] && dummy.style.setProperty('--c', s.palette[0])).catch(() => {});

  paintBg();
  paint();
  void loadList().then(() => {
    const want = items.find((i) => i.slug === args[0]) ?? items[0];
    if (want) void openSaved(want.slug, !!args[0]);
    else openPreset(PRESETS[0].id);
  });

  return {
    show: (args: string[]) => {
      if (args[0]) void loadList().then(() => openSaved(args[0], true));
    },
    dispose: () => {
      clearTimeout(loopTimer);
      clearTimeout(pollTimer);
      clearTimeout(hold);
      window.removeEventListener('klin-feel', onFeel);
      feel.destroy();
    },
  };
}
