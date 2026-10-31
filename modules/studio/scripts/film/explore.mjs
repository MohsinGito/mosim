// Finds where to tap before writing a shot: opens a shot (its URL and save), runs steps, screenshots, one contact sheet.
//   node <scripts>/film/explore.mjs <shot-id> "<steps>" [out-dir]
// Steps, ";"-separated (x, y are screen fractions): "start" (the shot's own start: clear pop-ups, its taps),
// "t x y [wait]" tap, "h x y ms" press and hold, "w ms" wait, "s name" screenshot.
// Example: node explore.mjs save-top "start; t 0.1 0.96 2500; s tavern; t 0.5 0.055 2000; s forge"
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { openGame } from './browser.mjs';
import { GAME, LIB, adapter } from '../core/game.mjs';

const [shotId, steps = 's open', out = `/tmp/cs/${GAME.slug}/explore/${shotId}`] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const { shot, url, storage } = await adapter.load(shotId, { game: GAME, lib: LIB, out });
const { browser, page } = await openGame({ url, storage });
await adapter.ready(page, shot);
const { width: W, height: H } = page.viewportSize();
const shots = [];
for (const raw of steps.split(';').map((s) => s.trim()).filter(Boolean)) {
  const [k, ...a] = raw.split(/\s+/);
  const n = a.map(Number);
  if (k === 'start') await adapter.start(page, { ...shot, taps: [] });
  if (k === 'w') await page.waitForTimeout(n[0]);
  if (k === 't') {
    await page.mouse.click(W * n[0], H * n[1]);
    await page.waitForTimeout(n[2] ?? 800);
  }
  if (k === 'h') {
    await page.mouse.move(W * n[0], H * n[1]);
    await page.mouse.down();
    await page.waitForTimeout(n[2]);
    await page.mouse.up();
    await page.waitForTimeout(400);
  }
  if (k === 's') {
    const path = `${out}/${String(shots.length).padStart(2, '0')}-${a[0]}.jpg`;
    await page.screenshot({ path, type: 'jpeg', quality: 60 });
    shots.push(path);
  }
}
await browser.close();
if (shots.length) {
  const inputs = shots.flatMap((p) => ['-i', p]);
  const scale = shots.length > 1 ? shots.map((_, i) => `[${i}]scale=300:-1[v${i}]`).join(';') : 'scale=300:-1';
  const stack = shots.length > 1 ? `;${shots.map((_, i) => `[v${i}]`).join('')}hstack=${shots.length}` : '';
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...inputs, '-filter_complex', `${scale}${stack}`, `${out}/sheet.jpg`]);
  console.log(`${out}/sheet.jpg (${shots.length} screens, left to right in step order)`);
}
