// Default way to film a game: open a URL from game.json `shots`, tap, record. A game's adapter.mjs overrides any of these.
// Shot: {"path": "/?level=3", "seconds": 12, "taps": [[0.5, 0.6, 800]]} (taps: x, y as screen fractions, wait ms, hold ms).
// Shot "home" works with no profile: the game's start page for 10 s.

export async function load(id, { game }) {
  const shot = game.shots?.[id] ?? (id === 'home' ? {} : undefined);
  if (!shot) throw new Error(`no shot "${id}" in ${game.dir}/game.json shots (or no adapter.mjs load)`);
  return { shot: { id, ...shot }, url: `http://localhost:${game.port}${shot.path ?? '/'}` };
}

export async function ready(page) {
  await page.waitForLoadState('networkidle').catch(() => {});
  await page.waitForTimeout(3000);
}

/** Hooks game events: in the page, call window.promoEvent({e: 'name', detail?}); plans anchor cuts on them. Default: none. */
export async function watch() {}

export async function start(page, shot) {
  const { width, height } = page.viewportSize();
  for (const [x, y, wait = 600, hold = 0] of shot.taps ?? []) {
    await page.mouse.move(width * x, height * y);
    await page.mouse.down();
    if (hold) await page.waitForTimeout(hold);
    await page.mouse.up();
    await page.waitForTimeout(wait);
  }
}

/** True ends the take early (e.g. the fight is won). */
export const done = () => false;

/** After `done`: clear reward screens etc. while `msLeft` lasts. */
export async function after() {}
