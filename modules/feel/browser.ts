// The script a game's dev page loads to play Feel sequences live: <script src="http://localhost:4800/klin-feel.js"></script>
// Klin's Play tab posts { klinFeel: { seq, base, at?, intensity?, speed?, vars? } } to the game's frames.
// Game code can also call window.KlinFeel.play(seq, at) itself, and listen for `klin-feel` events (hit-stop, squash).
import { createFeel, type At, type Feel, type PlayOptions, type Sequence } from './runtime';

const script = document.currentScript as HTMLScriptElement | null;
// Only the Klin server that served this script may play effects.
const KLIN = script?.src ? new URL(script.src).origin : '';
let feel: Feel | null = null;
let tap: (At & { at: number }) | null = null;

const get = () => (feel ??= createFeel());
// No point given: where the player last tapped (if recent), else the centre.
const where = (at?: At) => at ?? (tap && performance.now() - tap.at < 4000 ? tap : undefined);

window.addEventListener('pointerdown', (e) => void (tap = { x: e.clientX, y: e.clientY, at: performance.now() }), true);
window.addEventListener('message', (e) => {
  const m = e.data?.klinFeel;
  if (!m?.seq || (KLIN && e.origin !== KLIN)) return;
  const f = get();
  f.setBase(m.base ?? '');
  f.play(m.seq, where(m.at), { intensity: m.intensity, speed: m.speed, vars: m.vars });
  // Lets the Feel tab know the game heard it.
  (e.source as Window | null)?.postMessage({ klinFeelAck: true }, e.origin);
});

(window as any).KlinFeel = {
  createFeel,
  play: (seq: Sequence, at?: At, o?: PlayOptions & { base?: string }) => {
    const f = get();
    if (o?.base != null) f.setBase(o.base);
    return f.play(seq, where(at), o);
  },
};
