import type { App } from './app';

export function togglePlay(app: App) {
  const p = app.player;
  if (p.preview) {
    p.state.timeScale = p.state.timeScale > 0 ? 0 : 1;
    app.emit('play', 'tracks');
    return;
  }
  if (p.mode === 'setup' || !p.animation()) return;
  p.playing = !p.playing;
  if (p.playing && p.time >= p.duration - 1e-6 && !p.loop) p.seek(0);
  app.emit('play');
}

export function isPlaying(app: App) {
  const p = app.player;
  return p.preview ? p.state.timeScale > 0 : p.playing;
}

export function stepFrame(app: App, n: number) {
  const p = app.player;
  if (p.preview) return;
  p.playing = false;
  const d = p.duration;
  let t = p.snap(p.time) + n / p.fps;
  if (d > 0) t = t < 0 ? d : t > d + 1e-6 ? 0 : t;
  p.seek(t);
  app.emit('time', 'play');
}

export function goToStart(app: App) {
  app.player.seek(0);
  app.emit('time');
}
