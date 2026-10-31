import { AnimationState } from '../../../engine/core/animation/AnimationState';
import type { TrackEntry } from '../../../engine/core/animation/TrackEntry';
import { button, el, fmt } from '../core/dom';
import { check, numField, select } from '../core/fields';
import type { App } from '../model/app';

interface TrackConfig { anim: string; loop: boolean; mix: number; alpha: number; additive: boolean; reverse: boolean; scale: number; delay: number }

const START_TRACKS = 3;

/** Skeleton Viewer style preview: several AnimationState tracks with per-entry settings. */
export class TracksPanel {
  readonly el = el('div', { class: 'tracks' });
  private readonly configs: TrackConfig[] = [];
  private readonly live: { name: HTMLElement; bar: HTMLElement }[] = [];

  constructor(private readonly app: App) {
    for (let i = 0; i < START_TRACKS; i++) this.configs.push(this.fresh(i === 0 ? app.player.anim : null));
    app.on(['structure', 'tracks'], () => this.render());
    this.render();
  }

  private fresh(anim: string | null): TrackConfig {
    return { anim: anim ?? '', loop: true, mix: 0.2, alpha: 1, additive: false, reverse: false, scale: 1, delay: 0 };
  }

  /** Starts track 0 with the timeline's animation when nothing plays yet. */
  ensurePlaying() {
    const st = this.app.player.state;
    if (st.tracks.some((t) => t)) return;
    const c = this.configs[0];
    if (!c.anim) c.anim = this.app.player.anim ?? this.app.data.animations[0]?.name ?? '';
    if (c.anim) this.play(0, false);
  }

  private apply(e: TrackEntry, c: TrackConfig) {
    e.alpha = c.alpha; e.additive = c.additive; e.reverse = c.reverse; e.timeScale = c.scale;
  }

  private play(i: number, queue: boolean) {
    const c = this.configs[i], st = this.app.player.state;
    const anim = this.app.data.findAnimation(c.anim);
    if (!anim) return;
    const e = queue ? st.addAnimation(i, anim, c.loop, c.delay) : st.setAnimation(i, anim, c.loop);
    e.mixDuration = c.mix;
    this.apply(e, c);
  }

  render() {
    const app = this.app, st = app.player.state, names = app.data.animations.map((a) => a.name);
    this.configs.forEach((c, i) => { const e = st.getTrack(i); if (e?.animation && e.animation !== AnimationState.emptyAnimation) c.anim = e.animation.name; });
    this.live.length = 0;
    const rows = this.configs.map((c, i) => {
      const upd = (patch: Partial<TrackConfig>) => {
        Object.assign(c, patch);
        const cur = st.getTrack(i);
        if (cur) this.apply(cur, c);
      };
      const name = el('span', { class: 'tk-cur' }), bar = el('div', { class: 'tk-bar' });
      this.live.push({ name, bar });
      return el('div', { class: 'tk-row' },
        el('span', { class: 'tk-idx' }, String(i)),
        select([['', '—'], ...names.map((n): [string, string] => [n, n])], c.anim, (v) => { c.anim = v; }, 'tk-anim'),
        check(c.loop, (v) => upd({ loop: v }), 'Loop'),
        el('label', { class: 'tk-f' }, 'Mix', numField(c.mix, (v) => upd({ mix: Math.max(0, v) }), { step: 0.01, min: 0 })),
        el('label', { class: 'tk-f' }, 'Alpha', numField(c.alpha, (v) => upd({ alpha: v }), { step: 0.01, min: 0, max: 1 })),
        el('label', { class: 'tk-f' }, 'Speed', numField(c.scale, (v) => upd({ scale: v }), { step: 0.01 })),
        el('label', { class: 'tk-f' }, 'Delay', numField(c.delay, (v) => upd({ delay: Math.max(0, v) }), { step: 0.01, min: 0 })),
        check(c.additive, (v) => upd({ additive: v }), 'Add'),
        check(c.reverse, (v) => upd({ reverse: v }), 'Rev'),
        button('Set', () => this.play(i, false), { title: 'Play now (setAnimation)' }),
        button('Queue', () => this.play(i, true), { title: 'Play after the current one (addAnimation)' }),
        button('Empty', () => { st.setEmptyAnimation(i, c.mix); }, { title: 'Mix out to the setup pose' }),
        el('div', { class: 'tk-live' }, name, bar));
    });
    const global = el('div', { class: 'tk-global' },
      el('label', { class: 'tk-f' }, 'Global speed', numField(st.timeScale, (v) => { st.timeScale = Math.max(0, v); }, { step: 0.01, min: 0 })),
      el('label', { class: 'tk-f' }, 'Default mix', numField(app.player.stateData.defaultMix,
        (v) => { app.player.stateData.defaultMix = Math.max(0, v); }, { step: 0.01, min: 0 })),
      button('+ Track', () => { this.configs.push(this.fresh(null)); this.render(); }),
      button('Clear all', () => { st.clearTracks(); app.session.skeleton.setupPose(); }),
      button('Reset physics', () => app.player.resetPhysics()));
    this.el.replaceChildren(global, ...rows);
  }

  /** Per frame: current entry and progress for each track. */
  tick() {
    const st = this.app.player.state;
    this.live.forEach((l, i) => {
      const e = st.getTrack(i);
      const text = e?.animation ? `${e.animation.name}${e.mixingFrom ? ' (mixing)' : ''} ${fmt(e.getAnimationTime(), 2)}s` : 'idle';
      if (l.name.textContent !== text) l.name.textContent = text;
      const d = e?.animation?.duration ?? 0;
      l.bar.style.width = `${d > 0 ? ((e!.getAnimationTime() / d) * 100).toFixed(1) : 0}%`;
    });
  }
}
