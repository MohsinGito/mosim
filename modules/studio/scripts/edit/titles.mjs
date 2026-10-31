// A plan's titles and end card in the game's brand (game.json `brand`, `logo`, `endButton`): still PNGs, plus 60 fps animated frames with --anim.
//   node <scripts>/edit/titles.mjs <plan.json> [--anim]     -> <library>/titles/<plan name>/
// Still: title-<id>.png, end-card.png. Animated: anim-<id>/0000.png..., end-anim/0000.png... (edit.py prefers these).
// Presets: plan.titleAnim = slam | pop | rise | stamp | wipe. Freedom: a title can be {lines, anim, html, css};
// plan.css adds any CSS (new @keyframes too); plan.titleMs sets the animation length;
// plan.endHtml replaces the end card ({logo} = logo src); plan.endButton "" hides the button.
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdirSync, rmSync } from 'node:fs';
import { GAME, LIB } from '../core/game.mjs';

const SCRIPTS = new URL('.', import.meta.url).pathname;
const [planPath, flag] = process.argv.slice(2);
const anim = flag === '--anim';
const plan = JSON.parse(readFileSync(planPath, 'utf8'));
const out = `${LIB}/titles/${plan.name}`;
mkdirSync(out, { recursive: true });
const b64 = (f) => readFileSync(f).toString('base64');
const B = { text: '#ffffff', outline: '#111111', accent: '#ffc928', endBg: '#111111', button: ['#7cf04a', '#2fae1c', '#1a5e0c'], ...GAME.brand };
const font = B.font ? `@font-face { font-family: Brand; src: url(data:font/woff2;base64,${b64(B.font)}); }` : '';
const logo = GAME.logo ? b64(GAME.logo) : '';
const bg = plan.endBackground;
if (bg) execFileSync('python3', [`${SCRIPTS}../core/lib.py`, 'frame', bg.shot, bg.at, String(bg.offset), `${out}/end-bg.png`]);
const background = bg ? b64(`${out}/end-bg.png`) : '';
const FPS = 60;
const TITLE_MS = plan.titleMs ?? 500;
const END_MS = Math.round((plan.endSeconds ?? 2.6) * 1000);

const css = `
${font}
:root { --font: ${B.font ? 'Brand' : "'Arial Black', Impact, sans-serif"}; }
html, body { margin: 0; width: 1080px; height: 1920px; background: transparent; overflow: hidden; }
* { animation-play-state: paused !important; }
.t { position: absolute; left: 65px; right: 65px; top: 300px; text-align: center; font-family: var(--font);
  font-size: 118px; line-height: 1.02; color: ${B.text}; letter-spacing: 1px;
  -webkit-text-stroke: 22px ${B.outline}; paint-order: stroke fill;
  filter: drop-shadow(0 10px 0 ${B.outline}) drop-shadow(0 16px 26px rgba(0,0,0,.55)); }
.t span { display: block; }
.t em { font-style: normal; color: ${B.accent}; }
.shade { position: absolute; left: 0; right: 0; top: 180px; height: 520px;
  background: radial-gradient(ellipse at 50% 50%, rgba(0,0,0,.45), rgba(0,0,0,0) 70%); }
.end { position: absolute; inset: 0; background: ${B.endBg} url(data:image/png;base64,${background}) center / cover; filter: blur(14px) brightness(.55); transform: scale(1.08); }
.logo { position: absolute; left: 50%; top: 560px; width: 760px; transform: translateX(-50%); filter: drop-shadow(0 18px 30px rgba(0,0,0,.6)); }
.btn { position: absolute; left: 50%; top: 1130px; transform: translateX(-50%); padding: 26px 90px 34px;
  font-family: var(--font); font-size: 104px; color: #fff; border-radius: 60px; white-space: nowrap;
  background: linear-gradient(${B.button[0]}, ${B.button[1]}); border: 10px solid ${B.outline};
  box-shadow: inset 0 -14px 0 rgba(0,0,0,.22), 0 14px 0 ${B.outline}; -webkit-text-stroke: 14px ${B.button[2]}; paint-order: stroke fill; }
.tag { position: absolute; left: 65px; right: 65px; top: 1370px; text-align: center; font-family: var(--font); font-size: 70px;
  color: ${B.text}; -webkit-text-stroke: 14px ${B.outline}; paint-order: stroke fill; }
.flash { position: absolute; inset: 0; background: #fff; pointer-events: none; }
`;

const motion = `
@keyframes slam { 0% { transform: scale(1.9); opacity: 0; filter: blur(8px); } 55% { transform: scale(.94); opacity: 1; filter: blur(0); } 75% { transform: scale(1.03); } 100% { transform: scale(1); } }
@keyframes pop { 0% { transform: scale(0) rotate(-6deg); } 60% { transform: scale(1.12) rotate(2deg); } 100% { transform: scale(1) rotate(0); } }
@keyframes rise { 0% { transform: translateY(70px); opacity: 0; } 100% { transform: translateY(0); opacity: 1; } }
@keyframes stamp { 0% { transform: scale(2.6) rotate(-8deg); opacity: 0; } 50% { transform: scale(.92) rotate(2deg); opacity: 1; } 100% { transform: scale(1) rotate(-2deg); } }
@keyframes wipe { 0% { clip-path: inset(0 100% 0 0); transform: translateX(-30px); } 100% { clip-path: inset(0 0 0 0); transform: translateX(0); } }
@keyframes fadein { from { opacity: 0; } to { opacity: 1; } }
@keyframes fadeout { from { opacity: 1; } to { opacity: 0; } }
@keyframes drop { 0% { transform: translate(-50%, -700px) scale(.8); } 60% { transform: translate(-50%, 30px) scale(1.04); } 80% { transform: translate(-50%, -10px) scale(.99); } 100% { transform: translate(-50%, 0) scale(1); } }
@keyframes btnpop { 0% { transform: translateX(-50%) scale(0); } 70% { transform: translateX(-50%) scale(1.12); } 100% { transform: translateX(-50%) scale(1); } }
@keyframes pulse { 0%, 100% { transform: translateX(-50%) scale(1); } 50% { transform: translateX(-50%) scale(1.06); } }
.anim .t span { animation: var(--anim, ${plan.titleAnim ?? 'slam'}) 300ms cubic-bezier(.2,.9,.3,1.2) both; transform-origin: 50% 60%; }
.anim .t span:nth-child(2) { animation-delay: 90ms; }
.anim .t span:nth-child(3) { animation-delay: 180ms; }
.anim .shade { animation: fadein 200ms both; }
.anim .flash { animation: fadeout 220ms both; }
.anim .logo { animation: drop 520ms cubic-bezier(.3,.8,.4,1) 80ms both; }
.anim .btn { animation: btnpop 320ms cubic-bezier(.2,.9,.3,1.3) 480ms both, pulse 800ms ease-in-out 900ms infinite; }
.anim .tag { animation: fadein 300ms 700ms both; }
`;

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1080, height: 1920 } });

async function frames(dir, ms, transparent) {
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const n = Math.round((ms / 1000) * FPS);
  for (let i = 0; i < n; i += 1) {
    await page.evaluate((t) => document.getAnimations().forEach((a) => { a.currentTime = t; }), (i * 1000) / FPS);
    await page.screenshot({ path: `${dir}/${String(i).padStart(4, '0')}.png`, omitBackground: transparent });
  }
}

const show = async (body, cls = '') => {
  await page.setContent(`<style>${css}${motion}${plan.css ?? ''}</style><body class="${cls}">${body}</body>`);
  await page.evaluate(() => document.fonts.ready);
};

for (const [id, spec] of Object.entries(plan.titles ?? {})) {
  const t = Array.isArray(spec) ? { lines: spec } : spec;
  const text = `<div class="t" style="${t.anim ? `--anim:${t.anim}` : ''}">${(t.lines ?? []).map((l) => `<span>${l}</span>`).join('')}</div>`;
  const body = `${t.css ? `<style>${t.css}</style>` : ''}${t.html ?? `<div class="shade"></div>${text}`}`;
  await show(body);
  await page.screenshot({ path: `${out}/title-${id}.png`, omitBackground: true });
  if (anim) {
    await show(body, 'anim');
    await frames(`${out}/anim-${id}`, TITLE_MS, true);
  }
}
const button = plan.endButton ?? GAME.endButton;
const end = plan.endHtml?.replaceAll('{logo}', `data:image/png;base64,${logo}`) ?? `<div class="end"></div>${logo ? `<img class="logo" src="data:image/png;base64,${logo}">` : `<div class="t" style="top:640px">${GAME.name}</div>`}${button ? `<div class="btn">${button}</div>` : ''}<div class="tag">${plan.endTag ?? ''}</div>`;
await show(end);
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/end-card.png` });
if (anim) {
  await show(`${end}<div class="flash"></div>`, 'anim');
  await page.waitForTimeout(300);
  await frames(`${out}/end-anim`, END_MS, false);
}
await browser.close();
console.log(`${Object.keys(plan.titles ?? {}).length} titles and the end card in ${out}${anim ? ' (animated too)' : ''}`);
