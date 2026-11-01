import { button, el, fmt } from '../core/dom';
import { numField } from '../core/fields';
import type { App, Tool } from '../model/app';
import { copyPose, type LocalPose } from '../view/manip';
import { deleteKeys, timesOf } from '../model/keys';
import { keyBone, type BoneChannel } from '../model/keying';
import { applyEase, boneTimelines, clearBone, EASES, jumpKey, lastKeyTime, resetBone, retime } from '../model/motion';
import { goToStart, isPlaying, togglePlay } from '../model/transport';
import { createAnimation, deleteAnimation, duplicateAnimation, openAnimation, renameAnimation, uniqueName } from '../panels/inspector/animation';
import { keyAll } from '../panels/inspector/bone';
import type { Fields } from '../panels/inspector/common';
import { icon } from '../panels/icons';
import { save } from '../panels/topbar';
import type { Viewport } from '../view/viewport';
import { pretty, SimpleTimeline } from './timeline';

export interface SimpleSlots {
  top: HTMLElement; clips: HTMLElement; tools: HTMLElement; hint: HTMLElement; part: HTMLElement; side: HTMLElement; bottom: HTMLElement;
}
export interface SimpleOpts {
  /** Host content at the left of the top bar (back link, character name). */
  head?: HTMLElement;
  /** Host content at the top of the right column (the agent ask box). */
  side?: HTMLElement;
  advanced: () => void;
}

const TOOLS: [Tool, string, string, string][] = [
  ['pose', 'Pose', 'V', 'Drag a part to bend it; the body moves the whole character'],
  ['rotate', 'Turn', 'R', 'Drag around a joint to turn the part'],
  ['translate', 'Move', 'T', 'Drag to slide the part'],
  ['scale', 'Size', 'S', 'Drag away from the joint to grow, toward it to shrink'],
];
const SPEEDS: [number, string][] = [[0.25, '¼×'], [0.5, '½×'], [1, '1×'], [2, '2×']];

const iconBtn = (name: string, label: string, fn: (e: MouseEvent) => void, o: { on?: boolean; disabled?: boolean; cls?: string } = {}) => {
  const b = button(icon(name), fn, { title: label, cls: `icon-btn ${o.cls ?? ''}`, on: o.on, disabled: o.disabled });
  b.setAttribute('aria-label', label);
  return b;
};
/** append/replaceChildren would print null: drop the empty slots. */
const kids = (...k: (Node | null | undefined | false)[]) => k.filter((x): x is Node => !!x);
const labelled = (name: string, text: string) => el('span', { class: 'lbl-icon' }, icon(name), text);

/** The simple, video-editor style layout: clips · stage · part + agent, with one timeline underneath. */
export function mountSimple(s: SimpleSlots, app: App, view: Viewport, fields: Fields, o: SimpleOpts) {
  topBar(s.top, app, o);
  stageTools(s.tools, s.hint, app, view);
  clipList(s.clips, app);
  if (o.side) s.side.append(o.side);
  else s.side.remove();
  partCard(s.part, app, fields);
  // The smart tool is the friendliest start: drag bends limbs and moves the body.
  if (app.tool === 'rotate') { app.tool = 'pose'; app.emit('tool'); }
  return bottomBar(s.bottom, app, fields);
}

function topBar(root: HTMLElement, app: App, o: SimpleOpts) {
  const undo = iconBtn('undo', 'Undo (Ctrl/Cmd+Z)', () => app.undo());
  const redo = iconBtn('redo', 'Redo (Ctrl/Cmd+Shift+Z)', () => app.redo());
  const saveBtn = button('', () => void save(app), { cls: 's-save' });
  const viewOnly = app.session.viewOnly ? el('span', { class: 'badge warn', title: app.session.viewOnly }, 'VIEW ONLY') : null;
  root.append(...kids(
    o.head ?? el('div', { class: 'brand' }, el('span', { class: 'logo' }), pretty(app.session.name)),
    viewOnly,
    el('div', { class: 'grow' }),
    undo, redo,
    saveBtn,
    button(labelled('sliders', 'Advanced'), o.advanced, { title: 'Open the full editor: bone tree, inspector, curves, tracks', cls: 's-adv' }),
  ));
  const render = () => {
    const h = app.session.history, dirty = app.session.dirty;
    undo.disabled = !h.canUndo || !app.doc;
    redo.disabled = !h.canRedo || !app.doc;
    saveBtn.disabled = !app.doc || !dirty;
    saveBtn.classList.toggle('dirty', dirty);
    saveBtn.replaceChildren(dirty ? labelled('save', 'Save changes') : labelled('check', 'Saved'));
    saveBtn.title = app.session.assets.source.savable ? 'Save (Ctrl/Cmd+S)' : 'Download a copy (Ctrl/Cmd+S)';
  };
  app.on(['dirty', 'keys', 'structure', 'values'], render);
  render();
}

function stageTools(root: HTMLElement, hint: HTMLElement, app: App, view: Viewport) {
  const render = () => {
    const tools = el('div', { class: 's-tools', role: 'toolbar', 'aria-label': 'Pose tools' },
      ...TOOLS.map(([t, label, key, tip]) => {
        const b = button(labelled(t, label), () => { app.tool = t; app.emit('tool'); }, { on: app.tool === t, title: `${label} (${key}): ${tip}` });
        b.setAttribute('aria-pressed', String(app.tool === t));
        return b;
      }));
    const viewBtns = el('div', { class: 's-tools' },
      iconBtn('bones', 'Show bones (B)', () => { app.debug.bones = !app.debug.bones; app.emit('view'); }, { on: app.debug.bones }),
      iconBtn('ghost', 'Ghost frames before and after (O)', () => { app.debug.onion = !app.debug.onion; app.emit('view'); }, { on: app.debug.onion }),
      iconBtn('fit', 'Frame the character (F)', () => view.fit()));
    root.replaceChildren(tools, viewBtns);
    const bone = app.selectedBone();
    const anim = app.docAnim();
    hint.textContent = !app.doc ? '' : !anim ? 'Pick or make a clip to start posing'
      // With a part selected its card says the rest.
      : bone ? ''
      : 'Click a part to select it, drag to pose it. Keys land at the playhead.';
  };
  app.on(['tool', 'view', 'selection', 'structure', 'mode'], render);
  render();
}

function clipList(root: HTMLElement, app: App) {
  let editing: string | null = null;
  let adding = false;
  const list = el('div', { class: 's-clips', role: 'listbox', 'aria-label': 'Clips' });
  const head = el('div', { class: 's-col-head' });
  const looks = el('div', { class: 's-looks' });
  root.append(head, list, looks);

  const nameInput = (value: string, done: (v: string | null) => void) => {
    const inp = el('input', { type: 'text', class: 's-name-input', value, spellcheck: false, 'aria-label': 'Clip name' });
    let finished = false;
    const finish = (v: string | null) => { if (!finished) { finished = true; done(v); } };
    inp.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(inp.value.trim().replace(/\s+/g, '_'));
      if (e.key === 'Escape') finish(null);
    });
    inp.addEventListener('blur', () => finish(inp.value.trim().replace(/\s+/g, '_')));
    queueMicrotask(() => { inp.focus(); inp.select(); });
    return inp;
  };

  const render = () => {
    const names = app.data.animations.map((a) => a.name), cur = app.player.anim;
    head.replaceChildren(...kids(el('span', {}, 'Clips'), el('span', { class: 's-count' }, String(names.length)), el('div', { class: 'grow' }),
      app.doc && iconBtn('plus', 'New blank clip', () => { adding = true; render(); })));
    list.replaceChildren(
      ...(adding ? [el('div', { class: 's-clip editing' }, icon('plus'), nameInput(uniqueName(app, 'new_clip'), (v) => {
        adding = false;
        if (v && !createAnimation(app, v)) alert(`"${v}" is already a clip.`);
        render();
      }))] : []),
      ...names.map((n) => {
        const a = app.data.findAnimation(n), on = n === cur;
        if (editing === n) {
          return el('div', { class: 's-clip editing on' }, icon('pencil'), nameInput(n, (v) => {
            editing = null;
            if (v && v !== n && !renameAnimation(app, n, v, false)) alert(`"${v}" is already a clip.`);
            render();
          }));
        }
        const row = el('div', { class: `s-clip${on ? ' on' : ''}`, role: 'option', 'aria-selected': String(on), tabindex: 0,
          onclick: () => { if (!on) openAnimation(app, n); },
          onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') openAnimation(app, n); } },
        icon(on && isPlaying(app) ? 'pause' : 'play'),
        el('span', { class: 'nm' }, pretty(n)),
        el('span', { class: 'dur' }, `${fmt(a?.duration ?? 0, 2)}s`),
        app.doc ? el('span', { class: 'acts' },
          iconBtn('pencil', `Rename ${n}`, (e) => { e.stopPropagation(); editing = n; render(); }),
          iconBtn('copy', `Duplicate ${n}`, (e) => { e.stopPropagation(); duplicateAnimation(app, n, false); }),
          iconBtn('trash', `Delete ${n}`, (e) => {
            e.stopPropagation();
            if (confirm(`Delete the clip "${n}"? Undo brings it back.`)) deleteAnimation(app, n);
          }, { cls: 'danger' })) : null);
        return row;
      }),
      ...(!names.length && !adding ? [el('div', { class: 's-empty' }, 'No clips yet.', el('br'), 'Ask the animator, or press + for a blank one.')] : []));
    const skins = app.data.skins.map((k) => k.name).filter((k) => k !== 'default');
    looks.replaceChildren(...(skins.length ? [
      el('label', { class: 's-look' }, el('span', {}, 'Look'),
        el('select', { onchange: (e: Event) => { app.session.setSkins([(e.target as HTMLSelectElement).value]); app.emit('skins'); } },
          ...app.data.skins.map((k) => el('option', { value: k.name, selected: app.session.skins[0] === k.name }, pretty(k.name))))),
    ] : []));
  };
  app.on(['structure', 'play', 'skins'], render);
  render();
}

/** Plain-language transform for the selected part. Every change keys the part at the playhead. */
function partCard(root: HTMLElement, app: App, f: Fields) {
  let last = 0;
  const render = () => {
    if (f.busy > 0 || (root.contains(document.activeElement) && app.selectedBone())) return;
    last = performance.now();
    const bone = app.selectedBone(), anim = app.docAnim(), p = app.player;
    if (!bone) { root.replaceChildren(); return; }
    const title = el('div', { class: 's-card-head' }, labelled('pose', 'Selected part'), el('span', { class: 'grow' }),
      iconBtn('x', 'Deselect (Esc)', () => app.select(null)));
    const cur: LocalPose = copyPose(bone.pose), setup = bone.data.setupPose;
    const apply = (ch: BoneChannel, patch: Partial<LocalPose>) => {
      Object.assign(cur, patch);
      if (anim) keyBone(anim, bone.data.index, cur, setup, ch, p.snap(p.time));
    };
    const o = { structural: true };
    const keys = anim ? boneTimelines(anim, bone.data.index).reduce((n, t) => n + timesOf(t).length, 0) : 0;
    const body = el('div', { class: `s-part-body${anim ? '' : ' readonly'}` },
      f.slide('Turn', cur.rotation, setup.rotation - 180, setup.rotation + 180, (v) => apply('rotate', { rotation: v }), { ...o, step: 1, digits: 1 }),
      f.pair('Move', cur.x, cur.y, (x, y) => apply('translate', { x, y }), { ...o, step: 0.5 }),
      f.pair('Size', cur.scaleX, cur.scaleY, (x, y) => apply('scale', { scaleX: x, scaleY: y }), { ...o, step: 0.01 }));
    root.replaceChildren(...kids(title,
      el('div', { class: 's-part-name' }, pretty(bone.data.name), el('span', {}, keys ? `${keys} key${keys === 1 ? '' : 's'}` : 'not animated')),
      body,
      el('div', { class: 's-row' },
        button(labelled('key', 'Key pose'), () => keyAll(f, bone), { disabled: !anim, title: 'Key this part as it looks now (K)' }),
        button(labelled('reset', 'Rest pose'), () => resetBone(app), { disabled: !anim, title: 'Key this part back to its rest pose here' }),
        iconBtn('trash', 'Remove all keys of this part in this clip', () => clearBone(app), { disabled: !keys, cls: 'danger' })),
      !anim && el('p', { class: 's-muted' }, 'Pick a clip to change this part.')));
  };
  app.on(['selection', 'keys', 'structure', 'mode'], render);
  app.on('time', () => { if (app.selectedBone() && performance.now() - last > 120) render(); });
  render();
}

function bottomBar(root: HTMLElement, app: App, fields: Fields) {
  const bar = el('div', { class: 's-bar' });
  const canvas = el('canvas', { class: 'fill' });
  const tl = new SimpleTimeline(app, canvas);
  tl.onKey = () => { const b = app.selectedBone(); if (b) keyAll(fields, b); };
  root.append(bar, el('div', { class: 's-tl' }, canvas));
  const time = el('span', { class: 's-time' });

  const lengthField = () => {
    const anim = app.docAnim(), end = anim ? lastKeyTime(anim) : 0;
    const inp = numField(end, (v) => {
      const now = anim && lastKeyTime(anim);
      if (!anim || !now || v <= 0.01) return;
      retime(anim, v / now);
      app.edited(true, 'keys');
    }, { step: 0.01, digits: 2, min: 0.05, onStart: () => app.session.checkpoint() });
    inp.disabled = !anim || end <= 0;
    inp.title = 'Clip length in seconds: changing it speeds up or slows down every key';
    return el('label', { class: 's-len' }, 'Length', inp, 's');
  };

  const render = () => {
    const p = app.player, anim = app.docAnim(), playing = isPlaying(app), keys = app.selectedKeys.length;
    const bone = app.selectedBone();
    const play = button(icon(playing ? 'pause' : 'play'), () => togglePlay(app), { cls: 's-play', title: 'Play / pause (Space)', disabled: !p.animation() });
    play.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    bar.replaceChildren(
      el('div', { class: 's-transport' },
        iconBtn('start', 'Back to start (Home)', () => goToStart(app), { disabled: !anim }),
        iconBtn('prevKey', 'Previous key', () => jumpKey(app, -1), { disabled: !anim }),
        play,
        iconBtn('nextKey', 'Next key', () => jumpKey(app, 1), { disabled: !anim })),
      time,
      button(labelled('loop', 'Loop'), () => { p.loop = !p.loop; app.emit('play'); }, { on: p.loop, cls: 's-chip', title: 'Play the clip on repeat' }),
      el('div', { class: 's-seg', role: 'group', 'aria-label': 'Playback speed' }, ...SPEEDS.map(([v, l]) =>
        button(l, () => { p.speed = v; app.emit('play'); }, { on: p.speed === v, title: `Play at ${l} speed` }))),
      el('span', { class: 's-div' }),
      button(labelled('key', 'Add key'), () => { if (bone) keyAll(fields, bone); },
        { disabled: !anim || !bone, cls: 's-chip key', title: bone ? `Key ${pretty(bone.data.name)} at the playhead (K)` : 'Select a part first' }),
      button(labelled('trash', keys > 1 ? `Delete ${keys}` : 'Delete'), () => {
        if (!anim || !keys) return;
        app.session.checkpoint();
        deleteKeys(anim, app.selectedKeys);
        app.selectedKeys = [];
        app.edited(true, 'keys');
      }, { disabled: !keys, cls: 's-chip', title: 'Delete the selected keys (Delete)' }),
      el('span', { class: 's-div' }),
      el('div', { class: 's-ease', role: 'group', 'aria-label': 'Motion between keys' },
        el('span', { class: 's-ease-l', title: 'Select keys in the timeline, then pick how they move' }, 'Motion'),
        ...EASES.map(([name, tip, e]) => button(name, () => applyEase(app, app.selectedKeys, e), { disabled: !keys, cls: 's-chip', title: tip }))),
      el('div', { class: 'grow' }),
      lengthField(),
      el('div', { class: 's-seg' },
        iconBtn('minus', 'Zoom timeline out', () => tl.zoomBy(1 / 1.5)),
        iconBtn('plus', 'Zoom timeline in', () => tl.zoomBy(1.5))),
    );
    updateTime();
  };
  const updateTime = () => {
    const p = app.player;
    const f = Math.round(p.time * p.fps);
    time.replaceChildren(el('b', {}, `${p.time.toFixed(2)}s`), el('span', {}, ` / ${p.duration.toFixed(2)}s`));
    time.title = `Frame ${f}`;
  };
  app.on(['structure', 'mode', 'play', 'keys', 'selection'], render);
  app.on('time', updateTime);
  render();
  return { draw: () => tl.draw(), timeline: tl };
}
