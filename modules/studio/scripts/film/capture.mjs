// Films one shot at 1080x1920, 60 fps, with its game events, into the library (replacing any old take).
//   node <scripts>/film/capture.mjs <shot-id> [seconds]
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openGame } from './browser.mjs';
import { GAME, LIB, adapter } from '../core/game.mjs';

const SCRIPTS = new URL('.', import.meta.url).pathname;
const [shotId, secondsArg] = process.argv.slice(2);
const out = mkdtempSync(`${tmpdir()}/cs-shot-`);
mkdirSync(`${out}/frames`, { recursive: true });
const { shot, url, storage } = await adapter.load(shotId, { game: GAME, lib: LIB, out });
const seconds = Number(secondsArg ?? shot.seconds ?? 10);

const { browser, page } = await openGame({ url, storage });
await adapter.ready(page, shot);

const cdp = await page.context().newCDPSession(page);
const frames = [];
cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
  const name = `${String(frames.length).padStart(5, '0')}.jpg`;
  writeFileSync(`${out}/frames/${name}`, Buffer.from(data, 'base64'));
  frames.push([name, metadata.timestamp]);
  cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});
const events = [];
await page.exposeFunction('promoEvent', (e) => events.push({ t: Date.now() / 1000, ...e }));
await adapter.watch(page, shot);
await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95, maxWidth: 1080, maxHeight: 1920, everyNthFrame: 1 });
await page.waitForTimeout(800);
const startedAt = Date.now() / 1000;
await adapter.start(page, shot);
const until = Date.now() + seconds * 1000;
while (Date.now() < until && !adapter.done(events, shot)) await page.waitForTimeout(250);
if (Date.now() < until) await adapter.after(page, shot, until - Date.now());
await cdp.send('Page.stopScreencast');
await browser.close();

writeFileSync(`${out}/timeline.json`, JSON.stringify({ shot, startedAt, frames, events }, null, 1));
const span = frames.at(-1)[1] - frames[0][1];
const counts = {};
for (const e of events) counts[e.e] = (counts[e.e] ?? 0) + 1;
const tally = Object.entries(counts).map(([e, n]) => `${n} ${e}`).join(', ');
console.log(`${shotId}: ${frames.length} frames over ${span.toFixed(1)} s (${(frames.length / span).toFixed(0)} fps)${tally ? `, ${tally}` : ''}`);
execFileSync('python3', [`${SCRIPTS}../core/lib.py`, 'ingest', out, shotId], { stdio: 'inherit' });
