// Klin Feel: plays a feedback sequence (shake, flash, particles, popups, sound…) as an overlay on any web page.
// The Feel tab previews with it; a game can load it to play the same sequences live (see browser.ts).
// Effects a page can't do from outside (hit-stop, squash on a sprite, tint) are also sent as `klin-feel` events
// on window, so game code can act on them.

export type Range = number | [number, number];
export type Layer = {
  type: 'shake' | 'zoom' | 'flash' | 'hitstop' | 'particles' | 'ring' | 'sprite' | 'popup' | 'sound' | 'haptic' | 'squash';
  // Start, in ms from the trigger.
  t?: number;
  label?: string;
  off?: boolean;
  [k: string]: unknown;
};
export type Sequence = { name?: string; moment?: string; notes?: string; layers: Layer[] };
export type At = { x: number; y: number };
export type PlayOptions = {
  // 1 subtle, 2 as authored, 3 over the top.
  intensity?: number;
  // Time scale: 0.25 is slow motion.
  speed?: number;
  // Replaces {name} in popup text.
  vars?: Record<string, string | number>;
  // An element to squash (the preview's stand-in).
  target?: HTMLElement | null;
};
export type FeelOptions = {
  // The overlay covers this element; window when omitted.
  host?: HTMLElement;
  // What shakes and zooms. Defaults to the host (or document.body).
  shake?: HTMLElement;
  // Prefix for texture, sheet and sound files.
  base?: string;
};

const DEFAULT_LIFE: [number, number] = [350, 650];
const K = (i = 2) => [0.55, 1, 1.7][Math.max(1, Math.min(3, Math.round(i))) - 1];
const rnd = (r: Range | undefined, d: number) => (r == null ? d : Array.isArray(r) ? r[0] + Math.random() * (r[1] - r[0]) : r);
const num = (v: unknown, d: number) => (typeof v === 'number' && isFinite(v) ? v : d);
const str = (v: unknown, d: string) => (typeof v === 'string' && v ? v : d);
const pick = <T,>(v: T | T[] | undefined, d: T): T => (Array.isArray(v) ? (v.length ? v[Math.floor(Math.random() * v.length)] : d) : v ?? d);

export const EASE: Record<string, (t: number) => number> = {
  linear: (t) => t,
  out: (t) => 1 - (1 - t) ** 3,
  in: (t) => t ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
  outExpo: (t) => (t >= 1 ? 1 : 1 - 2 ** (-10 * t)),
  outBack: (t) => 1 + 2.70158 * (t - 1) ** 3 + 1.70158 * (t - 1) ** 2,
  outElastic: (t) => (t <= 0 ? 0 : t >= 1 ? 1 : 2 ** (-10 * t) * Math.sin((t * 10 - 0.75) * ((2 * Math.PI) / 3)) + 1),
};
const ease = (n: unknown) => EASE[str(n, 'out')] ?? EASE.out;

// Built-in textures, white on transparent, so a sequence plays before any art exists. Tinted when drawn.
export const BUILTINS = ['dot', 'glow', 'spark', 'star', 'ring', 'smoke', 'square', 'shard'] as const;
function builtin(name: string): HTMLCanvasElement {
  const s = 64;
  const c = document.createElement('canvas');
  c.width = c.height = s;
  const g = c.getContext('2d')!;
  const r = s / 2;
  g.fillStyle = g.strokeStyle = '#fff';
  if (name === 'dot' || name === 'glow' || name === 'smoke') {
    const grad = g.createRadialGradient(r, r, 0, r, r, r);
    const stops = name === 'dot' ? [[0, 1], [0.55, 1], [1, 0]] : name === 'glow' ? [[0, 1], [0.25, 0.6], [1, 0]] : [[0, 0.7], [0.6, 0.35], [1, 0]];
    for (const [o, a] of stops) grad.addColorStop(o, `rgba(255,255,255,${a})`);
    g.fillStyle = grad;
    if (name === 'smoke') for (let i = 0; i < 5; i++) {
      g.beginPath();
      g.arc(r + Math.cos(i * 1.3) * 9, r + Math.sin(i * 1.3) * 9, r * 0.62, 0, Math.PI * 2);
      g.fill();
    }
    else g.fillRect(0, 0, s, s);
  } else if (name === 'spark') {
    // A streak along +x; particles turn it to face where they go.
    const grad = g.createLinearGradient(0, 0, s, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.75, '#fff');
    grad.addColorStop(1, 'rgba(255,255,255,0.4)');
    g.fillStyle = grad;
    g.beginPath();
    g.ellipse(r, r, r, s * 0.09, 0, 0, Math.PI * 2);
    g.fill();
  } else if (name === 'star') {
    g.beginPath();
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4 - Math.PI / 2;
      const d = i % 2 ? r * 0.28 : r * 0.98;
      g.lineTo(r + Math.cos(a) * d, r + Math.sin(a) * d);
    }
    g.fill();
  } else if (name === 'ring') {
    g.lineWidth = s * 0.1;
    g.beginPath();
    g.arc(r, r, r * 0.85, 0, Math.PI * 2);
    g.stroke();
  } else if (name === 'shard') {
    g.beginPath();
    g.moveTo(s, r);
    g.lineTo(s * 0.2, r - s * 0.16);
    g.lineTo(0, r);
    g.lineTo(s * 0.2, r + s * 0.16);
    g.fill();
  } else g.fillRect(s * 0.2, s * 0.2, s * 0.6, s * 0.6);
  return c;
}

type Img = HTMLCanvasElement | HTMLImageElement;
type Particle = { tex: Img; color?: string; x: number; y: number; vx: number; vy: number; age: number; life: number; size: number; end: number; rot: number; spin: number; align: boolean; stretch: number; g: number; drag: number; blend: GlobalCompositeOperation; fade: string };
// Anything drawn over time: draw(age) returns false when finished.
type Fx = { at: number; draw: (g: CanvasRenderingContext2D, age: number, dt: number) => boolean };

export function createFeel(o: FeelOptions = {}) {
  const host = o.host;
  const canvas = document.createElement('canvas');
  canvas.className = 'klin-feel';
  Object.assign(canvas.style, { position: host ? 'absolute' : 'fixed', inset: '0', width: '100%', height: '100%', pointerEvents: 'none', zIndex: '2147483646' });
  (host ?? document.body).append(canvas);
  const g = canvas.getContext('2d')!;
  const shakeEl = () => o.shake ?? host ?? document.body;
  let base = o.base ?? '';

  const images = new Map<string, Img>();
  const tints = new Map<string, HTMLCanvasElement>();
  const sounds = new Map<string, HTMLAudioElement>();
  let fx: Fx[] = [];
  let parts: Particle[] = [];
  let timers: number[] = [];
  let shakes: { at: number; amp: number; ms: number; freq: number; fall: (t: number) => number; seed: number }[] = [];
  let zooms: { at: number; amt: number; ms: number; e: (t: number) => number; ox: number; oy: number }[] = [];
  let clock = 0;
  let last = 0;
  let raf = 0;
  let speed = 1;
  let ratio = 1;

  function texture(name: string): Img {
    const key = name.startsWith('builtin:') ? name : base + name;
    let t = images.get(key);
    if (!t) {
      if (name.startsWith('builtin:')) t = builtin(name.slice(8));
      else {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = key;
        t = img;
      }
      images.set(key, t);
    }
    return t;
  }
  const ready = (t: Img) => !(t instanceof HTMLImageElement) || (t.complete && t.naturalWidth > 0);

  // A white texture in a colour: built once per pair.
  const ids = new WeakMap<Img, number>();
  let nextId = 0;
  function tinted(t: Img, color?: string): Img {
    if (!color || !ready(t)) return t;
    if (!ids.has(t)) ids.set(t, ++nextId);
    const key = `${ids.get(t)}|${color}`;
    let c = tints.get(key);
    if (!c) {
      c = document.createElement('canvas');
      c.width = (t as HTMLImageElement).naturalWidth || t.width;
      c.height = (t as HTMLImageElement).naturalHeight || t.height;
      const cg = c.getContext('2d')!;
      cg.drawImage(t, 0, 0);
      cg.globalCompositeOperation = 'source-atop';
      cg.fillStyle = color;
      cg.fillRect(0, 0, c.width, c.height);
      tints.set(key, c);
    }
    return c;
  }

  function size() {
    const r = canvas.getBoundingClientRect();
    ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * ratio));
    const h = Math.max(1, Math.round(r.height * ratio));
    if (canvas.width !== w || canvas.height !== h) (canvas.width = w), (canvas.height = h);
    return r;
  }

  function tick(now: number) {
    const dt = Math.min(50, now - (last || now)) * speed;
    last = now;
    clock += dt;
    size();
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, canvas.width, canvas.height);

    // Shake and zoom move the page under the overlay. `translate` and `scale` leave the page's own transform alone.
    let sx = 0, sy = 0, sc = 1, ox = 50, oy = 50;
    shakes = shakes.filter((s) => {
      const t = (clock - s.at) / s.ms;
      if (t < 0) return true;
      if (t >= 1) return false;
      const a = s.amp * s.fall(t);
      const p = ((clock - s.at) / 1000) * s.freq * Math.PI * 2;
      sx += a * Math.sin(p + s.seed);
      sy += a * Math.cos(p * 1.31 + s.seed * 2);
      return true;
    });
    zooms = zooms.filter((z) => {
      const t = (clock - z.at) / z.ms;
      if (t < 0) return true;
      if (t >= 1) return false;
      // Up fast, settle back.
      sc *= 1 + z.amt * (t < 0.25 ? z.e(t / 0.25) : 1 - z.e((t - 0.25) / 0.75));
      (ox = z.ox), (oy = z.oy);
      return true;
    });
    const el = shakeEl();
    el.style.translate = sx || sy ? `${sx.toFixed(2)}px ${sy.toFixed(2)}px` : '';
    el.style.scale = sc !== 1 ? sc.toFixed(4) : '';
    el.style.transformOrigin = sc !== 1 ? `${ox}% ${oy}%` : '';

    fx = fx.filter((f) => clock < f.at || f.draw(g, clock - f.at, dt));
    parts = parts.filter((p) => {
      p.age += dt;
      if (p.age >= p.life) return false;
      const s = dt / 1000;
      const k = Math.exp(-p.drag * s);
      p.vx *= k;
      p.vy = p.vy * k + p.g * s;
      p.x += p.vx * s;
      p.y += p.vy * s;
      p.rot += p.spin * s;
      if (!ready(p.tex)) return true;
      const t = p.age / p.life;
      const sz = p.size + (p.end - p.size) * EASE.out(t);
      g.globalAlpha = p.fade === 'none' ? 1 : p.fade === 'late' ? Math.min(1, (1 - t) * 3) : 1 - t;
      g.globalCompositeOperation = p.blend;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.align ? Math.atan2(p.vy, p.vx) : p.rot);
      const len = p.align ? sz * (1 + Math.hypot(p.vx, p.vy) * p.stretch / 400) : sz;
      g.drawImage(tinted(p.tex, p.color), -len / 2, -sz / 2, len, sz);
      g.restore();
      return true;
    });
    g.globalAlpha = 1;
    g.globalCompositeOperation = 'source-over';
    raf = fx.length || parts.length || shakes.length || zooms.length ? requestAnimationFrame(tick) : 0;
    if (!raf) (last = 0), (el.style.translate = el.style.scale = '');
  }
  const run = () => void (raf ||= requestAnimationFrame(tick));

  const emit = (layer: Layer, at: At, k: number) =>
    window.dispatchEvent(new CustomEvent('klin-feel', { detail: { ...layer, x: at.x, y: at.y, intensity: k } }));

  // One layer, starting now. `at` is in the overlay's CSS pixels.
  function start(l: Layer, at: At, k: number, opt: PlayOptions) {
    const box = canvas.getBoundingClientRect();
    switch (l.type) {
      case 'shake':
        shakes.push({ at: clock, amp: num(l.amp, 6) * k, ms: num(l.ms, 200), freq: num(l.freq, 28), fall: l.falloff === 'linear' ? (t) => 1 - t : (t) => (1 - t) ** 2, seed: Math.random() * 10 });
        break;
      case 'zoom':
        zooms.push({ at: clock, amt: num(l.amount, 0.04) * k, ms: num(l.ms, 220), e: ease(l.ease), ox: (at.x / box.width) * 100, oy: (at.y / box.height) * 100 });
        break;
      case 'hitstop':
        emit({ ...l, ms: num(l.ms, 60) * k }, at, k);
        break;
      case 'flash': {
        const ms = num(l.ms, 90), a = Math.min(1, num(l.alpha, 0.6) * Math.sqrt(k)), color = str(l.color, '#fff');
        const round = l.area === 'circle';
        const rad = num(l.radius, 140) * Math.sqrt(k);
        fx.push({ at: clock, draw: (c, age) => {
          const t = age / ms;
          if (t >= 1) return false;
          c.globalAlpha = a * (1 - EASE.in(t));
          c.globalCompositeOperation = str(l.blend, 'source-over') === 'add' ? 'lighter' : 'source-over';
          if (round) {
            const gr = c.createRadialGradient(at.x, at.y, 0, at.x, at.y, rad);
            gr.addColorStop(0, color);
            gr.addColorStop(1, 'transparent');
            c.fillStyle = gr;
            c.fillRect(at.x - rad, at.y - rad, rad * 2, rad * 2);
          } else {
            c.fillStyle = color;
            c.fillRect(0, 0, box.width, box.height);
          }
          c.globalAlpha = 1;
          c.globalCompositeOperation = 'source-over';
          return true;
        } });
        break;
      }
      case 'ring': {
        const ms = num(l.ms, 300), e = ease(l.ease), color = str(l.color, '#fff');
        const [r0, r1] = Array.isArray(l.radius) ? (l.radius as [number, number]) : [8, num(l.radius, 90)];
        const w = num(l.width, 6);
        fx.push({ at: clock, draw: (c, age) => {
          const t = age / ms;
          if (t >= 1) return false;
          const r = (r0 + (r1 - r0) * e(t)) * Math.sqrt(k);
          c.globalAlpha = 1 - EASE.in(t);
          c.globalCompositeOperation = l.blend === 'add' ? 'lighter' : 'source-over';
          c.strokeStyle = color;
          c.lineWidth = Math.max(0.5, w * (1 - t));
          c.beginPath();
          c.arc(at.x, at.y, r, 0, Math.PI * 2);
          c.stroke();
          c.globalAlpha = 1;
          c.globalCompositeOperation = 'source-over';
          return true;
        } });
        break;
      }
      case 'particles': {
        const tex = str(l.texture, 'builtin:dot');
        const n = Math.round(num(l.count, 12) * k);
        const emitMs = num(l.emit, 0);
        const [a0, a1] = Array.isArray(l.angle) ? (l.angle as [number, number]) : [0, 360];
        const spawn = () => {
          const ang = ((a0 + Math.random() * (a1 - a0)) * Math.PI) / 180;
          const sp = rnd(l.speed as Range, 260) * Math.sqrt(k);
          const sz = rnd(l.size as Range, 10) * Math.sqrt(k);
          const off = rnd(l.spread as Range, 0);
          parts.push({
            tex: texture(tex), color: pick(l.color as string | string[], undefined as unknown as string),
            x: at.x + Math.cos(ang) * off, y: at.y + Math.sin(ang) * off,
            vx: Math.cos(ang) * sp, vy: Math.sin(ang) * sp,
            age: 0, life: rnd((l.life as Range) ?? DEFAULT_LIFE, 500),
            size: sz, end: sz * num(l.shrink, 0.2), rot: Math.random() * Math.PI * 2, spin: rnd(l.spin as Range, 0),
            align: l.align === true || (l.align == null && tex === 'builtin:spark'), stretch: num(l.stretch, 1),
            g: num(l.gravity, 0), drag: num(l.drag, 2), blend: l.blend === 'add' ? 'lighter' : 'source-over', fade: str(l.fade, 'out'),
          });
        };
        if (!emitMs) for (let i = 0; i < n; i++) spawn();
        else {
          let made = 0;
          fx.push({ at: clock, draw: (_c, age) => {
            const due = Math.min(n, Math.ceil((age / emitMs) * n));
            while (made < due) spawn(), made++;
            return made < n;
          } });
        }
        break;
      }
      case 'sprite': {
        const sheet = texture(str(l.sheet, ''));
        const frames = Math.max(1, num(l.frames, 1)), cols = num(l.cols, frames), fps = num(l.fps, 30);
        const sz = num(l.size, 160) * Math.sqrt(k);
        const ms = (frames / fps) * 1000 * (l.loop ? num(l.loop, 1) : 1);
        fx.push({ at: clock, draw: (c, age) => {
          if (age >= ms) return false;
          if (!ready(sheet)) return true;
          const img = sheet as HTMLImageElement;
          const fw = (img.naturalWidth || img.width) / cols, fh = (img.naturalHeight || img.height) / Math.ceil(frames / cols);
          const f = Math.floor((age / 1000) * fps) % frames;
          c.globalCompositeOperation = l.blend === 'add' ? 'lighter' : 'source-over';
          const h = sz * (fh / fw);
          c.drawImage(img, (f % cols) * fw, Math.floor(f / cols) * fh, fw, fh, at.x - sz / 2, at.y - h / 2, sz, h);
          c.globalCompositeOperation = 'source-over';
          return true;
        } });
        break;
      }
      case 'popup': {
        const text = str(l.text, '+1').replace(/\{(\w+)\}/g, (_, v) => String(opt.vars?.[v] ?? v));
        const ms = num(l.ms, 700), rise = num(l.rise, 48), pop = num(l.pop, 1.4), color = str(l.color, '#fff');
        const fs = num(l.size, 28) * Math.sqrt(k);
        const dx = rnd(l.jitter as Range, 0) * (Math.random() < 0.5 ? -1 : 1);
        fx.push({ at: clock, draw: (c, age) => {
          const t = age / ms;
          if (t >= 1) return false;
          // Pops in big, settles, floats up and fades.
          const s = t < 0.15 ? 1 + (pop - 1) * EASE.out(t / 0.15) : 1 + (pop - 1) * (1 - EASE.out(Math.min(1, (t - 0.15) / 0.2)));
          c.save();
          c.translate(at.x + dx, at.y - num(l.offset, 30) - rise * EASE.out(t));
          c.scale(s, s);
          c.globalAlpha = t > 0.7 ? 1 - (t - 0.7) / 0.3 : 1;
          c.font = `${str(l.weight, '800')} ${fs}px ${str(l.font, 'system-ui, sans-serif')}`;
          c.textAlign = 'center';
          c.textBaseline = 'middle';
          c.lineJoin = 'round';
          c.lineWidth = num(l.outline, fs / 6);
          c.strokeStyle = str(l.stroke, '#000a');
          if (c.lineWidth > 0) c.strokeText(text, 0, 0);
          c.fillStyle = color;
          c.fillText(text, 0, 0);
          c.restore();
          return true;
        } });
        break;
      }
      case 'sound': {
        const src = base + str(l.file, '');
        let a = sounds.get(src);
        if (!a) sounds.set(src, (a = new Audio(src)));
        const p = a.cloneNode() as HTMLAudioElement;
        p.volume = Math.max(0, Math.min(1, num(l.volume, 0.8)));
        p.preservesPitch = false;
        p.playbackRate = Math.max(0.25, rnd(l.pitch as Range, 1) * speed);
        void p.play().catch(() => {});
        break;
      }
      case 'haptic': {
        const pat = l.pattern === 'light' ? [10] : l.pattern === 'heavy' ? [40, 30, 40] : Array.isArray(l.pattern) ? (l.pattern as number[]) : [20];
        navigator.vibrate?.(pat);
        emit(l, at, k);
        break;
      }
      case 'squash': {
        const el = opt.target;
        if (!el) return emit(l, at, k);
        const [sx, sy] = Array.isArray(l.scale) ? (l.scale as [number, number]) : [1.25, 0.8];
        const amt = (v: number) => 1 + (v - 1) * k;
        const ms = num(l.ms, 220), e = EASE.outElastic;
        fx.push({ at: clock, draw: (_c, age) => {
          const t = age / ms;
          if (t >= 1) return (el.style.scale = ''), false;
          const q = 1 - e(t);
          el.style.scale = `${1 + (amt(sx) - 1) * q} ${1 + (amt(sy) - 1) * q}`;
          return true;
        } });
        break;
      }
    }
  }

  return {
    canvas,
    setBase: (b: string) => void (base = b),
    // Plays a sequence at a point in the overlay. Returns its length in ms (at speed 1).
    play(seq: Sequence, at?: At, opt: PlayOptions = {}) {
      const box = size();
      const p = at ?? { x: box.width / 2, y: box.height / 2 };
      const k = K(opt.intensity);
      speed = opt.speed ?? 1;
      let end = 0;
      for (const l of seq.layers ?? []) {
        if (l.off) continue;
        const t = num(l.t, 0);
        end = Math.max(end, t + num(l.ms, l.type === 'particles' ? 700 : 200));
        if (t <= 0) start(l, p, k, opt);
        else timers.push(window.setTimeout(() => (start(l, p, k, opt), run()), t / speed));
      }
      // Texture files load in the background; a first play may draw them a frame late.
      run();
      return end;
    },
    stop() {
      timers.forEach(clearTimeout);
      timers = [];
      fx = [];
      parts = [];
      shakes = [];
      zooms = [];
    },
    destroy() {
      this.stop();
      cancelAnimationFrame(raf);
      const el = shakeEl();
      el.style.translate = el.style.scale = '';
      canvas.remove();
    },
  };
}

export type Feel = ReturnType<typeof createFeel>;
