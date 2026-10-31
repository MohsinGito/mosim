import { button, el, fmt } from '../core/dom';
import type { App } from '../model/app';

const SHOWN = 120;

/** Fired animation events, newest first, with the clock time they fired. */
export class EventsLog {
  readonly el = el('div', { class: 'evlog' });
  private readonly list = el('div', { class: 'ev-list' });
  private shown = -1;

  constructor(private readonly app: App) {
    this.el.append(el('div', { class: 'ev-head' }, el('span', {}, 'Fired events'),
      button('Clear', () => { app.player.log.length = 0; this.shown = -1; this.render(); })), this.list);
    app.on('events', () => this.render());
    this.render();
  }

  render() {
    const { log, fired } = this.app.player;
    if (fired === this.shown && log.length) return;
    this.shown = fired;
    if (!log.length) {
      this.list.replaceChildren(el('div', { class: 'note' }, 'Events fire while an animation plays (timeline or tracks).'));
      return;
    }
    const rows = log.slice(-SHOWN).reverse().map((e) => el('div', { class: 'ev-row' },
      el('span', { class: 'ev-t' }, `${fmt(e.at, 2)}s`),
      el('span', { class: 'ev-track' }, e.track < 0 ? '' : `track ${e.track}`),
      el('span', { class: 'ev-anim' }, e.anim),
      el('span', { class: 'ev-name' }, e.name),
      el('span', { class: 'ev-vals' }, [e.int ? `int ${e.int}` : '', e.float ? `float ${fmt(e.float, 3)}` : '', e.text].filter(Boolean).join(' · '))));
    this.list.replaceChildren(...rows);
  }
}
