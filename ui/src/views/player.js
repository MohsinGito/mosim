// Plays a character live with the Kineto runtime.
const K = import('../../../modules/kineto/engine/index.ts');
const cache = new Map();
const live = new Set();
let last = 0;

function loop(t) {
  const dt = Math.min(0.05, (t - (last || t)) / 1000);
  last = t;
  for (const p of live) p.tick(dt);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

const load = (name) => {
  if (!cache.has(name)) cache.set(name, K.then((k) => k.loadCharacter(`/char-file?c=${name}&f=`, name)));
  return cache.get(name);
};
export const forget = (name) => cache.delete(name);

export async function createPlayer(canvas, name, { anim, autoplay = true, pad = 0.12 } = {}) {
  const k = await K;
  const ch = await load(name);
  const actor = new k.Actor(ch);
  const ctx = canvas.getContext('2d');
  const box = new Float32Array(4);
  const p = { actor, playing: autoplay, speed: 1, anim: null, loop: true, onFrame: null, ghost: false };
  const names = ch.data.animations.map((a) => a.name);
  const skins = ch.data.skins.map((s) => s.name);
  let fit = null;

  // Fit once per animation from its whole motion, so the camera never pumps.
  function measure() {
    const b = [Infinity, Infinity, -Infinity, -Infinity];
    const grow = () => {
      k.skeletonBounds(actor.skeleton, box);
      if (!Number.isFinite(box[0])) return;
      b[0] = Math.min(b[0], box[0]); b[1] = Math.min(b[1], box[1]); b[2] = Math.max(b[2], box[2]); b[3] = Math.max(b[3], box[3]);
    };
    const a = p.anim && ch.data.findAnimation(p.anim);
    if (a) {
      actor.play(p.anim, p.loop);
      for (let i = 0; i < 12; i++) (actor.update(a.duration / 12 || 0.05), grow());
      actor.play(p.anim, p.loop);
    }
    actor.update(0);
    grow();
    fit = Number.isFinite(b[0]) ? b : [-100, 0, 100, 200];
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    const dpr = Math.min(2, devicePixelRatio || 1);
    const w = Math.max(1, Math.round(r.width * dpr)), h = Math.max(1, Math.round(r.height * dpr));
    if (canvas.width !== w || canvas.height !== h) (canvas.width = w), (canvas.height = h);
    const [x0, y0, x1, y1] = fit;
    const bw = x1 - x0, bh = y1 - y0;
    actor.scale = Math.min((w * (1 - pad * 2)) / bw, (h * (1 - pad * 2)) / bh);
    actor.x = w / 2 - (x0 + bw / 2) * actor.scale;
    actor.y = h / 2 + (y0 + bh / 2) * actor.scale;
  }

  function draw() {
    resize();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (p.ghost) {
      ctx.strokeStyle = '#ffffff14';
      ctx.beginPath();
      ctx.moveTo(0, actor.y);
      ctx.lineTo(canvas.width, actor.y);
      ctx.stroke();
    }
    actor.draw(ctx);
  }

  p.tick = (dt) => {
    if (!canvas.isConnected) return live.delete(p);
    if (p.playing) actor.update(dt * p.speed);
    draw();
    const e = actor.state.tracks[0];
    p.onFrame?.(e ? { time: e.trackTime, duration: e.animationEnd || e.animation?.duration || 0 } : null);
  };
  p.play = (a = names.includes('idle') ? 'idle' : names[0], loop = true) => {
    if (!a) return;
    p.anim = a;
    p.loop = loop;
    measure();
    actor.play(a, loop);
  };
  p.skin = (s) => {
    actor.skeleton.setSkin(s);
    actor.skeleton.setupPoseSlots();
    measure();
    actor.play(p.anim, p.loop);
  };
  // Scrub to a time in the current animation (pauses).
  p.seek = (t) => {
    p.playing = false;
    actor.play(p.anim, p.loop);
    actor.update(t);
    draw();
  };
  p.start = () => live.add(p);
  p.stop = () => live.delete(p);
  p.still = (t = 0.35) => {
    actor.update(t);
    draw();
  };
  p.names = names;
  p.skins = skins;
  p.play(anim && names.includes(anim) ? anim : undefined);
  if (autoplay) p.start();
  else p.still();
  return p;
}
