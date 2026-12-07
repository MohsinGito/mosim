/**
 * Sound a game plays with plain `<audio>`/`<video>` elements, outside its engine's mixer, so clips
 * hear it too. Every element the page plays is noted; once a recording asks for sound, each one is
 * fed into the recording as well as the speakers. Elements from another site without CORS would go
 * silent if fed through, so those are left as they are.
 */

const playing = new Set<HTMLMediaElement>();
const fed = new WeakSet<HTMLMediaElement>();
let tap: { ctx: AudioContext; into: AudioNode } | undefined;
let watching = false;

function canFeed(el: HTMLMediaElement): boolean {
  if (el.crossOrigin !== null) return true;
  const src = el.currentSrc || el.src;
  if (!src) return false;
  try {
    const url = new URL(src, location.href);
    return url.protocol === "blob:" || url.protocol === "data:" || url.origin === location.origin;
  } catch {
    return false;
  }
}

function feed(el: HTMLMediaElement): void {
  if (!tap || fed.has(el) || tap.ctx.state !== "running" || !canFeed(el)) return;
  try {
    const node = tap.ctx.createMediaElementSource(el);
    node.connect(tap.ctx.destination);
    node.connect(tap.into);
    fed.add(el);
  } catch (err) {
    console.debug("[mosim] couldn't record a page sound", err);
  }
}

/** Starts noting the media elements the page plays (once; dev only). */
export function watchPageSound(): void {
  if (watching || typeof HTMLMediaElement === "undefined") return;
  watching = true;
  const play = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function (this: HTMLMediaElement) {
    if (!playing.has(this)) {
      playing.add(this);
      const done = () => playing.delete(this);
      this.addEventListener("ended", done, { once: true });
      this.addEventListener("emptied", done, { once: true });
    }
    feed(this);
    return play.call(this);
  };
}

/** Feeds the page's media sound into `into` (a node on `ctx`) from now on, the ones playing too. */
export function tapPageSound(ctx: AudioContext, into: AudioNode): void {
  tap = { ctx, into };
  for (const el of playing) feed(el);
  if (typeof document !== "undefined")
    for (const el of document.querySelectorAll<HTMLMediaElement>("audio, video"))
      if (!el.paused) feed(el);
}
