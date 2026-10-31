#!/usr/bin/env node
// Browser driver for QA agents. One background `open` per agent, then `send` commands to it.
//   node <klin>/stages/driver.mjs open --player qa-ui --port 9301 [--device se|promax] [--path /]
//   node <klin>/stages/driver.mjs send --port 9301 ss home
// The game's QA adapter (klin.json qa.adapter) signs each player in, so agents never share a save.
import { createServer } from 'node:http';
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const GAME = process.env.KLIN_GAME ?? process.cwd();
const load = (from) => { try { return createRequire(from)('playwright-core'); } catch { return null; } };
const { chromium } = load(join(GAME, 'package.json')) ?? load(import.meta.url);

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (k, d) => {
  const i = args.indexOf(`--${k}`);
  return i >= 0 ? args[i + 1] : d;
};
const port = Number(opt('port', 9301));
const BASE = opt('base', process.env.KLIN_CLIENT_URL || 'http://localhost:5173');
const WIDTH = Number(process.env.KLIN_DESIGN_WIDTH || 720);
const DEVICES = {
  se: { width: 375, height: 667 },
  promax: { width: 430, height: 932 },
  desktop: { width: 1680, height: 1050 },
};

if (cmd === 'send') {
  const body = args.slice(1).filter((a, i, all) => a !== '--port' && all[i - 1] !== '--port');
  const res = await fetch(`http://localhost:${port}/`, { method: 'POST', body: JSON.stringify(body) });
  console.log(await res.text());
  process.exit(res.ok ? 0 : 1);
}

if (cmd !== 'open') {
  console.log('usage: driver.mjs open --player <id> --port <n> [--device se|promax] [--path /] | send --port <n> <command...>');
  process.exit(1);
}

const player = opt('player', 'qa');
const OUT = join(process.env.KLIN_DATA ?? join(GAME, '.klin'), 'shots', player);
mkdirSync(OUT, { recursive: true });

const browser = await chromium.launch({ headless: opt('headed') ? false : true });
const context = await browser.newContext({
  viewport: DEVICES[opt('device', 'se')],
  deviceScaleFactor: 2,
  hasTouch: true,
  isMobile: true,
});
const page = await context.newPage();
const log = [];
page.on('console', (m) => ['error', 'warning'].includes(m.type()) && log.push(`console.${m.type()}: ${m.text()}`));
page.on('pageerror', (e) => log.push(`PAGEERROR: ${e.stack ?? e.message}`));
page.on('requestfailed', (r) => log.push(`REQFAILED: ${r.method()} ${r.url()} ${r.failure()?.errorText}`));
page.on('response', (r) => r.status() >= 400 && log.push(`HTTP ${r.status()}: ${r.request().method()} ${r.url()}`));

// adapter.setup({ context, page, player }) → { api(method, path, body), doc() }
const adapter = process.env.KLIN_QA_ADAPTER ? await import(pathToFileURL(process.env.KLIN_QA_ADAPTER).href) : null;
const game = (await adapter?.setup({ context, page, player })) ?? {};
const noApi = async () => 'this game has no QA adapter api';

await page.goto(BASE + opt('path', '/'));

async function canvasBox() {
  const box = await page.locator('canvas').first().boundingBox();
  if (!box) throw new Error('no canvas on the page');
  return box;
}
// Taps are in design px (klin.json qa.designWidth wide); height scales by the same factor.
async function toCss(x, y) {
  const box = await canvasBox();
  const s = box.width / WIDTH;
  return [box.x + Number(x) * s, box.y + Number(y) * s];
}
const api = (m, p, b) => (game.api ?? noApi)(m, p, b);

const commands = {
  async ss(name = `shot-${Date.now()}`) {
    const file = join(OUT, `${name}.png`);
    await page.screenshot({ path: file });
    return file;
  },
  async tap(x, y) {
    const [cx, cy] = await toCss(x, y);
    await page.mouse.click(cx, cy);
    return `tapped design ${x},${y}`;
  },
  async taps(x, y, n = 5) {
    const [cx, cy] = await toCss(x, y);
    for (let i = 0; i < Number(n); i++) await page.mouse.click(cx, cy, { delay: 10 });
    return `tapped ${n}x`;
  },
  async drag(x1, y1, x2, y2) {
    const [a, b] = await toCss(x1, y1);
    const [c, d] = await toCss(x2, y2);
    await page.mouse.move(a, b);
    await page.mouse.down();
    await page.mouse.move(c, d, { steps: 12 });
    await page.mouse.up();
    return 'dragged';
  },
  async click(x, y) {
    await page.mouse.click(Number(x), Number(y));
    return `clicked css ${x},${y}`;
  },
  async wait(ms = 1000) {
    await page.waitForTimeout(Number(ms));
    return `waited ${ms}`;
  },
  async goto(path = '/') {
    await page.goto(BASE + path);
    return page.url();
  },
  async reload() {
    await page.reload();
    return 'reloaded';
  },
  async device(name) {
    await page.setViewportSize(DEVICES[name]);
    return `viewport ${name}`;
  },
  async offline(on = 'on') {
    await context.setOffline(on === 'on');
    return `offline ${on}`;
  },
  async eval(...js) {
    return page.evaluate(js.join(' '));
  },
  async doc() {
    return game.doc ? game.doc() : api('GET', '/', null);
  },
  async api(method, path, body) {
    return api(method.toUpperCase(), path, body);
  },
  async logs() {
    return log.splice(0);
  },
  async canvas() {
    return canvasBox();
  },
};

createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', async () => {
    const [name, ...rest] = JSON.parse(raw || '[]');
    try {
      if (name === 'close') {
        res.end('closed');
        await browser.close();
        process.exit(0);
      }
      if (!commands[name]) throw new Error(`unknown command ${name}; have: ${Object.keys(commands).join(', ')}, close`);
      const out = await commands[name](...rest);
      res.end(typeof out === 'string' ? out : JSON.stringify(out, null, 1));
    } catch (e) {
      res.statusCode = 500;
      res.end(String(e?.stack ?? e));
    }
  });
}).listen(port, () => console.log(`driver ready: player ${player}, port ${port}, shots in ${OUT}`));
