import { button, el, fmt } from '../core/dom';
import { check, numField, select } from '../core/fields';
import type { App, BottomTab } from '../model/app';
import { goToStart, isPlaying, stepFrame, togglePlay } from '../model/transport';
import { Dopesheet } from './dopesheet';
import { EventsLog } from './events-log';
import { GraphEditor } from './graph';
import { openAnimation } from './inspector/animation';
import { keyAll } from './inspector/bone';
import { Fields } from './inspector/common';
import { TracksPanel } from './tracks';

const TABS: [BottomTab, string][] = [['dopesheet', 'Dopesheet'], ['graph', 'Graph'], ['tracks', 'Tracks'], ['events', 'Events']];
const SPEEDS = ['0.1', '0.25', '0.5', '1', '1.5', '2'];

/** Playback bar and the Dopesheet | Graph | Tracks | Events tabs. */
export function mountBottom(root: HTMLElement, app: App) {
  const bar = el('div', { class: 'playbar' });
  const body = el('div', { class: 'bottom-body' });
  const dsCanvas = el('canvas', { class: 'fill' }), grCanvas = el('canvas', { class: 'fill' });
  const sheet = new Dopesheet(app, dsCanvas), graph = new GraphEditor(app, grCanvas);
  const tracks = new TracksPanel(app), events = new EventsLog(app);
  const pages: Record<BottomTab, HTMLElement> = {
    dopesheet: dsCanvas, graph: el('div', { class: 'fill' }, grCanvas, graph.tools), tracks: tracks.el, events: events.el,
  };
  body.append(...Object.values(pages));
  root.append(bar, body);
  const timeLabel = el('span', { class: 'timecode' });
  const fields = new Fields(app);

  const showTab = () => {
    for (const [t, page] of Object.entries(pages)) page.style.display = t === app.tab ? '' : 'none';
    sheet.visible = app.tab === 'dopesheet';
    graph.visible = app.tab === 'graph';
    if (app.tab === 'tracks') { tracks.ensurePlaying(); tracks.render(); }
  };

  const render = () => {
    const p = app.player, names = app.data.animations.map((a) => a.name);
    const playing = isPlaying(app);
    bar.replaceChildren(
      el('div', { class: 'transport' },
        button('⏮', () => goToStart(app), { title: 'First frame (Home)', disabled: p.preview }),
        button('◂', () => stepFrame(app, -1), { title: 'Previous frame (,)', disabled: p.preview }),
        button(playing ? '❚❚' : '▶', () => togglePlay(app), { title: 'Play / pause (Space)', cls: 'play', on: playing }),
        button('▸', () => stepFrame(app, 1), { title: 'Next frame (.)', disabled: p.preview })),
      ...(p.preview ? [] : [
        select([['', '— animation —'], ...names.map((n): [string, string] => [n, n])], p.anim ?? '',
          (v) => openAnimation(app, v || null), 'anim-pick'),
        check(p.loop, (v) => { p.loop = v; }, 'Loop')]),
      timeLabel,
      el('label', { class: 'mini' }, 'FPS', numField(p.fps, (v) => { p.fps = Math.max(1, Math.round(v)); app.emit('time'); },
        { step: 1, digits: 0, min: 1 })),
      el('label', { class: 'mini' }, 'Speed', select(SPEEDS, String(p.speed), (v) => { p.speed = Number(v); })),
      ...(app.docAnim() ? [button('◆ Key', () => { const b = app.selectedBone(); if (b) keyAll(fields, b); },
        { title: 'Key the selected bone (K)', cls: 'key' })] : []),
      el('div', { class: 'grow' }),
      el('div', { class: 'tabs' }, ...TABS.map(([t, label]) =>
        button(label, () => app.setTab(t), { on: app.tab === t, cls: 'tab' }))),
    );
    updateTime();
    showTab();
  };
  const updateTime = () => {
    const p = app.player;
    if (p.preview) { timeLabel.textContent = `tracks · ×${fmt(p.state.timeScale, 2)}`; return; }
    const f = Math.round(p.time * p.fps), n = Math.round(p.duration * p.fps);
    timeLabel.textContent = `${String(f).padStart(3, ' ')} / ${n}  ·  ${p.time.toFixed(2)}s`;
  };
  app.on(['structure', 'mode', 'play', 'tab', 'tracks', 'keys'], render);
  app.on('time', updateTime);
  render();
  return {
    draw: () => { sheet.draw(); graph.draw(); if (app.tab === 'tracks') tracks.tick(); updateTime(); },
  };
}
