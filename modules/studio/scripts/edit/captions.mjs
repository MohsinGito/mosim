// Explainer-style captions as transparent 1080x1920 PNGs in the game's brand, one per chunk; lay them on with a cut's `overlay`.
//   node <scripts>/edit/captions.mjs <chunks.json> <out dir>     chunks: [{"id": "01a", "text": "YOU <em>DIE</em>"}]
import { chromium } from 'playwright-core';
import { readFileSync, mkdirSync } from 'node:fs';
import { GAME } from '../core/game.mjs';

const [chunksPath, out] = process.argv.slice(2);
const chunks = JSON.parse(readFileSync(chunksPath, 'utf8'));
mkdirSync(out, { recursive: true });
const B = { text: '#ffffff', outline: '#111111', accent: '#ffc928', ...GAME.brand };
const font = B.font ? `@font-face { font-family: Brand; src: url(data:font/woff2;base64,${readFileSync(B.font).toString('base64')}); }` : '';
const css = `${font}
html, body { margin: 0; width: 1080px; height: 1920px; background: transparent; overflow: hidden; }
.c { position: absolute; left: 120px; right: 120px; top: 1060px; text-align: center; font-family: Brand, 'Arial Black', sans-serif;
  font-size: 120px; line-height: 1.0; color: ${B.text}; -webkit-text-stroke: 20px #000; paint-order: stroke fill;
  filter: drop-shadow(0 8px 0 #000) drop-shadow(0 12px 22px rgba(0,0,0,.6)); }
.c em { font-style: normal; color: ${B.accent}; }`;

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });
for (const c of chunks) {
  await page.setContent(`<style>${css}</style><div class="c">${c.text}</div>`);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${out}/${c.id}.png`, omitBackground: true });
}
await browser.close();
console.log(`${chunks.length} captions -> ${out}`);
