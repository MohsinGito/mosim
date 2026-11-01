import { api, esc, icon, toast } from '../ui.js';

const PRESETS = {
  idle: 'Breathing idle with a small fidget. Loops.',
  walk: 'Walk cycle in place. Loops.',
  run: 'Run cycle in place, leaning in. Loops.',
  attack: 'Wind up, strike, hold the hit, recover.',
  hit: 'Gets hit: snap back, wobble, settle.',
  death: 'Falls and stays down.',
  jump: 'Crouch, jump, hang, land with squash.',
  cast: 'Gathers power, then releases a spell.',
  victory: 'Happy win pose with a little bounce.',
  talk: 'Talks: mouth and head bob, small gestures. Loops.',
};
const LOOPS = ['idle', 'walk', 'run', 'talk'];
const FEEL = ['Snappy', 'Heavy', 'Bouncy', 'Floaty', 'Cute', 'Menacing', 'Sneaky', 'Proud'];
// The Kineto feedback table, in the user's words.
const FIXES = ['Too floaty', 'Too stiff', 'Too weak', 'Too busy', 'Twitchy', 'Not in character', 'Boring', 'Too slow', 'Too fast'];

const chips = (list, attr) => list.map((v) => `<button type="button" class="pick" data-${attr}="${esc(v)}" aria-pressed="false">${esc(v)}</button>`).join('');
const pretty = (s) => String(s ?? '').replaceAll('_', ' ');

/**
 * One box for every request to the animation agent: change the clip on screen, or make a new one.
 * ctx: { name, clip(): string|null, clips(): string[], beforeSend(): Promise, onStarted(job) }
 */
export function askBox(ctx) {
  const el = document.createElement('section');
  el.className = 'aa';
  el.setAttribute('aria-label', 'Ask the animator');
  let mode = ctx.clip() ? 'change' : 'new';
  let running = null;

  el.innerHTML = `
    <div class="aa-head">${icon('sparkles', 15)}<span>Ask the animator</span></div>
    <div class="aa-live" data-live hidden></div>
    <div class="aa-seg" role="tablist" aria-label="What to ask for">
      <button type="button" role="tab" data-mode="change">${icon('pencil', 13)}Change clip</button>
      <button type="button" role="tab" data-mode="new">${icon('plus', 13)}New clip</button>
    </div>
    <form class="aa-form" novalidate>
      <div data-show="change">
        <div class="aa-target" data-target></div>
        <div class="aa-label">What feels off?</div>
        <div class="picks sm" data-group="fix">${chips(FIXES, 'v')}</div>
      </div>
      <div data-show="new">
        <div class="aa-label">Start from</div>
        <div class="picks sm" data-group="preset">${Object.keys(PRESETS).map((p) => `<button type="button" class="pick" data-preset="${p}" aria-pressed="false">${p}</button>`).join('')}</div>
        <label class="aa-field"><span>Clip name</span><input class="aa-input" name="anim" placeholder="spin_attack" autocomplete="off" spellcheck="false"></label>
      </div>
      <label class="aa-field"><span data-ask-label>Describe it</span><textarea class="aa-input" name="ask" rows="3"></textarea></label>
      <div data-show="new">
        <div class="aa-label">Feel</div>
        <div class="picks sm" data-group="feel">${chips(FEEL, 'v')}</div>
        <label class="switch aa-loop"><input type="checkbox" name="loop">Loops</label>
      </div>
      <button class="aa-send" type="submit">${icon('send', 14)}<span data-send-label>Send to animator</span></button>
      <p class="aa-note"><kbd>⌘</kbd><kbd>↵</kbd> sends · unsaved edits are saved first</p>
    </form>`;

  const form = el.querySelector('form');
  const $ = (q) => el.querySelector(q);

  const render = () => {
    const clip = ctx.clip();
    if (mode === 'change' && !clip) mode = 'new';
    el.querySelectorAll('[data-mode]').forEach((b) => {
      b.setAttribute('aria-selected', String(b.dataset.mode === mode));
      if (b.dataset.mode === 'change') b.disabled = !clip;
    });
    el.querySelectorAll('[data-show]').forEach((s) => (s.hidden = s.dataset.show !== mode));
    $('[data-target]').innerHTML = clip ? `Changing <b>${esc(pretty(clip))}</b>, the clip on the stage` : '';
    $('[data-ask-label]').textContent = mode === 'change' ? 'Notes (optional)' : 'What happens in it?';
    form.elements.ask.placeholder = mode === 'change'
      ? 'The sword should land a beat later, and the head follows through…'
      : 'Big overhead swing, a tiny hop before the hit, dust on landing…';
    $('[data-send-label]').textContent = mode === 'change' ? `Fix “${pretty(clip)}”` : 'Make the clip';
    const send = $('.aa-send');
    send.disabled = !!running;
    const live = $('[data-live]');
    live.hidden = !running;
    if (running) {
      live.innerHTML = `${icon('loader', 13, 'spin')}<span class="aa-live-t"><b>${esc(running.title)}</b><em>${esc(running.last || 'Starting…')}</em></span><button type="button" class="aa-watch" data-job="${esc(running.id)}">Watch</button>`;
    }
  };

  el.addEventListener('click', (e) => {
    const m = e.target.closest('[data-mode]');
    if (m && !m.disabled) { mode = m.dataset.mode; render(); return; }
    const p = e.target.closest('[data-preset]');
    if (p) {
      el.querySelectorAll('[data-preset]').forEach((x) => x.setAttribute('aria-pressed', String(x === p)));
      const name = p.dataset.preset;
      form.elements.anim.value = ctx.clips().includes(name) ? `${name}_2` : name;
      form.elements.ask.value = PRESETS[name];
      form.elements.loop.checked = LOOPS.includes(name);
      return;
    }
    const chip = e.target.closest('[data-group] [data-v]');
    if (chip) chip.setAttribute('aria-pressed', String(chip.getAttribute('aria-pressed') !== 'true'));
    const watch = e.target.closest('[data-job]');
    if (watch) window.klin.showJob(watch.dataset.job);
  });
  form.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); form.requestSubmit(); }
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (running) return;
    const picked = (g) => [...el.querySelectorAll(`[data-group="${g}"] [aria-pressed="true"]`)].map((x) => x.dataset.v);
    const notes = form.elements.ask.value.trim();
    let body;
    if (mode === 'change') {
      const fix = picked('fix');
      const ask = [fix.length ? `It feels: ${fix.join(', ').toLowerCase()}. Fix that.` : '', notes].filter(Boolean).join('\n\n');
      if (!ask) return toast('Pick what feels off, or write a note.', 'error');
      body = { name: ctx.name, anim: ctx.clip(), ask, revise: true, feel: [] };
    } else {
      const anim = form.elements.anim.value.trim().toLowerCase().replace(/\s+/g, '_');
      if (!anim) { form.elements.anim.focus(); return toast('Name the clip, or pick a starting point.', 'error'); }
      if (!notes) { form.elements.ask.focus(); return toast('Say what happens in the clip.', 'error'); }
      body = { name: ctx.name, anim, ask: notes, feel: picked('feel'), loop: form.elements.loop.checked, revise: false };
    }
    const send = $('.aa-send');
    send.disabled = true;
    try {
      await ctx.beforeSend();
      const j = await api('/api/characters/animate', body);
      toast(`Animator started: ${body.anim}`);
      form.reset();
      el.querySelectorAll('[aria-pressed="true"]').forEach((x) => x.setAttribute('aria-pressed', 'false'));
      ctx.onStarted(j);
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      render();
    }
  });

  render();
  return {
    el,
    /** Running agent job for this character, or null. */
    setRunning(job) { running = job; render(); },
    refresh: render,
  };
}
