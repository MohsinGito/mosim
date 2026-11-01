// From a game folder: bun <klin>/server/server.ts [V3] → http://localhost:4800
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as act from './actions';
import * as artApi from './art';
import * as audio from './audio';
import * as chars from './characters';
import * as feel from './feel';
import { GAME, KLIN, cfg, getKey, loadEnv, setKey } from './project';
import { ART, ROOT, latestVersion, messages, read, sh, status } from './data';
import * as jobs from './jobs';
import * as play from './play';
import * as projects from './projects';
import { install, setup } from './setup';
import * as studio from './studio';
import * as style from './style';
import { buildUi, replaceOthers, staticFile } from './web';

loadEnv();
const PORT = Number(process.env.PORT ?? 4800);
projects.remember(GAME, cfg.name);
buildUi();
const ok = (data: unknown) => Response.json(data);
const err = (msg: string, code = 400) => Response.json({ error: msg }, { status: code });
const file = (f: string | null, type?: string) =>
  f && existsSync(f) ? new Response(Bun.file(f), { headers: { 'cache-control': 'no-cache', ...(type ? { 'content-type': type } : {}) } }) : err('not found', 404);

// The Kineto runtime, bundled once for the browser: the app plays characters live.
const runtime = await Bun.build({ entrypoints: [join(KLIN, 'modules/kineto/engine/index.ts')], target: 'browser', format: 'esm', minify: true });
const RUNTIME = runtime.success ? await runtime.outputs[0].text() : `throw new Error(${JSON.stringify(runtime.logs.join('\n'))})`;
// Klin Feel for a game's dev page: plays sequences the Play tab sends it.
const feelBuild = await Bun.build({ entrypoints: [join(KLIN, 'modules/feel/browser.ts')], target: 'browser', format: 'iife', minify: true });
const FEEL_JS = feelBuild.success ? await feelBuild.outputs[0].text() : `console.error(${JSON.stringify(feelBuild.logs.join('\n'))})`;
const ANY = { 'access-control-allow-origin': '*', 'cache-control': 'no-cache' };

async function post(req: Request, path: string) {
  // Actions start agents: only this page may call them.
  const origin = req.headers.get('origin');
  if (origin && new URL(origin).host !== new URL(req.url).host) return err('forbidden', 403);
  const b: any = await req.json().catch(() => ({}));
  try {
    switch (path) {
      case '/api/play/start': return ok(await play.start());
      case '/api/play/stop': return ok(await play.stop());
      case '/api/run': return ok(act.start(b.v, b.stage ?? 'build', b));
      case '/api/stop': return ok(act.stop(b.v));
      case '/api/plan/answer': return ok(act.answer(b.v, b.answers, b.model));
      case '/api/plan/check': return ok(act.planCheck(b.v));
      case '/api/step': return ok(act.setStep(b.v, String(b.n), b.step));
      case '/api/message': return ok(act.message(b.v, b.session, b.text ?? ''));
      case '/api/chat/stop': return ok(act.stopChat(b.session));
      case '/api/art/review': return ok(act.reviewImage(b.slug, b.name, b.status, b.note));
      case '/api/art/redo': return ok(act.redoArt(b.slug));
      case '/api/art/integrate': return ok(act.integrateRedo(b.v, String(b.phase), b.slug, b.redo));
      case '/api/art/new': return ok(artApi.request(b));
      case '/api/setup/reveal': return ok(getKey(String(b.id)));
      case '/api/setup/key': return ok(setKey(String(b.id), String(b.value ?? '')) ?? setup(true));
      case '/api/setup/install': return ok(install(String(b.id), b.action === 'update' ? 'update' : 'install'));
      case '/api/jobs/ask': return ok(jobs.create('ask', String(b.text ?? '').slice(0, 80), '', jobs.prompt('ask', { ASK: String(b.text ?? '').trim() || '(empty)' }), b.model));
      case '/api/jobs/say': return ok(await jobs.say(String(b.id), String(b.text ?? '')));
      case '/api/jobs/new': return ok(jobs.blank());
      case '/api/jobs/delete': return ok(jobs.remove(String(b.id)));
      case '/api/jobs/discard': return ok(jobs.discard(String(b.id)));
      case '/api/jobs/stop': return ok(jobs.stop(String(b.id)));
      case '/api/characters/new': return ok(chars.create(b));
      case '/api/characters/animate': return ok(chars.animate(b));
      case '/api/characters/ship': return ok(chars.ship(String(b.name)));
      case '/api/studio/new': return ok(studio.create(b));
      case '/api/studio/seedance': return ok(studio.seedance(b));
      case '/api/audio/new': return ok(audio.create(b));
      case '/api/style/save': return ok(style.save(b));
      case '/api/style/ref': return ok(style.addRef(b));
      case '/api/style/ref/remove': return ok(style.removeRef(String(b.name)));
      case '/api/style/draft': return ok(style.draft(b));
      case '/api/feel/new': return ok(feel.create(b));
      case '/api/feel/save': return ok(feel.save(String(b.slug), b.seq));
      case '/api/feel/revise': return ok(feel.revise(b));
      case '/api/feel/wire': return ok(feel.wire(b));
      case '/api/players/ask': return ok(jobs.create('players', String(b.text ?? '').slice(0, 80), 'players', jobs.prompt('players', { ASK: String(b.text ?? '').trim() || '(empty)' }), b.model));
    }
  } catch (e) {
    return err((e as Error).message ?? String(e), act.isRefused(e) ? 409 : 400);
  }
  return err('not found', 404);
}

await replaceOthers();

// An agent's terminal: keystrokes and resizes in as JSON ({ i } / { r: [cols, rows] }), screen bytes out.
type Tty = { id: string; cols: number; rows: number; t?: Awaited<ReturnType<typeof jobs.terminal>>; closed?: boolean };
const size = (n: unknown, d: number) => Math.max(10, Math.min(500, Number(n) || d));

Bun.serve<Tty>({
  port: PORT,
  hostname: '127.0.0.1',
  idleTimeout: 60,
  websocket: {
    async open(ws) {
      try {
        const t = await jobs.terminal(ws.data.id, ws.data.cols, ws.data.rows, (d) => ws.send(d), () => ws.close());
        if (ws.data.closed) t.close();
        else ws.data.t = t;
      } catch (e) {
        ws.send(`\r\n${(e as Error).message}\r\n`);
        ws.close();
      }
    },
    message(ws, m) {
      try {
        const msg = JSON.parse(String(m));
        if (typeof msg.i === 'string') ws.data.t?.write(msg.i);
        else if (Array.isArray(msg.r)) ws.data.t?.resize(size(msg.r[0], 80), size(msg.r[1], 24));
      } catch {}
    },
    close(ws) {
      ws.data.closed = true;
      ws.data.t?.close();
    },
  },
  async fetch(req, server) {
    const url = new URL(req.url);
    if (url.pathname === '/api/term') {
      // A terminal types into an agent: only this page may open one.
      const origin = req.headers.get('origin');
      if (!origin || new URL(origin).host !== url.host) return err('forbidden', 403);
      const id = (url.searchParams.get('id') ?? '').replace(/[^\w-]/g, '');
      const data: Tty = { id, cols: size(url.searchParams.get('cols'), 120), rows: size(url.searchParams.get('rows'), 40) };
      return server.upgrade(req, { data }) ? undefined : err('expected a websocket', 400);
    }
    const pr = await projects.handle(req, url, GAME, PORT);
    if (pr) return pr;
    const q = (k: string) => url.searchParams.get(k) ?? '';
    const v = q('v') || process.argv[2] || latestVersion();
    if (url.pathname.startsWith('/kineto/api/')) {
      const origin = req.headers.get('origin');
      if (req.method !== 'GET' && origin && new URL(origin).host !== url.host) return err('forbidden', 403);
      const r = await chars.editorRequest(req);
      return r ? new Response(r.body as BodyInit, { status: r.status, headers: { 'content-type': r.type, 'cache-control': 'no-cache' } }) : err('not found', 404);
    }
    if (req.method === 'POST') return post(req, url.pathname);
    try {
      switch (url.pathname) {
        case '/api/project': return ok({ name: cfg.name, slug: cfg.slug, game: process.cwd(), branch: sh('git', ['branch', '--show-current']), version: v, setup: setup() });
        case '/api/play': return ok(await play.status());
        case '/api/state': return v ? ok(status(v)) : err('no version plans found', 404);
        case '/api/session': return ok(messages(q('id')));
        case '/api/setup': return ok(setup(q('fresh') === '1'));
        case '/api/jobs': return ok(jobs.list(q('target') || undefined));
        case '/api/job': return ok(jobs.get(q('id')));
        case '/api/characters': return ok(chars.list());
        case '/api/character': return ok(chars.detail(q('c')));
        case '/api/studio': return ok(studio.overview());
        case '/api/art/all': return ok(artApi.all());
        case '/api/audio': return ok(audio.overview());
        case '/api/style': return ok(style.get());
        case '/style-ref': return file(style.file(q('f')));
        case '/api/feel': return ok(feel.list());
        case '/api/feel/one': return ok(feel.detail(q('s')));
        case '/klin-feel.js': return new Response(FEEL_JS, { headers: { ...ANY, 'content-type': 'text/javascript; charset=utf-8' } });
        case '/audio-file': return file(audio.file(q('f')));
        case '/kineto.js': return new Response(RUNTIME, { headers: { 'content-type': 'text/javascript; charset=utf-8' } });
        case '/char-file': { const f = chars.exportFile(q('c'), q('f')); return file(f, f ? chars.mime(f) : undefined); }
        case '/char-review': { const f = chars.reviewFile(q('c'), q('f')); return file(f, f ? chars.mime(f) : undefined); }
        case '/media': return file(studio.mediaFile(q('f')));
      }
    } catch (e) {
      return err((e as Error).message ?? String(e), 400);
    }
    if (url.pathname.startsWith('/feel-file/')) {
      const [, , slug = '', ...rest] = url.pathname.split('/');
      const f = (() => { try { return feel.file(slug, rest.map(decodeURIComponent).join('/')); } catch { return null; } })();
      return f ? new Response(Bun.file(f.path), { headers: { ...ANY, 'content-type': f.type } }) : err('not found', 404);
    }
    if (url.pathname === '/api/log') {
      const f = basename(q('f'));
      const text = read(join(ROOT, v, f)) ?? '';
      return new Response(text.slice(-200_000), { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (url.pathname === '/api/plan') {
      const f = q('f');
      const allowed = f.startsWith(cfg.plans + '/') && /^V\d+\/[\w.-]+\.md$/.test(f.slice(cfg.plans.length + 1));
      const text = allowed ? read(f) : null;
      return text == null ? err('not found', 404) : new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
    }
    if (url.pathname === '/art') {
      const f = q('f');
      const safe = /^(in|reference|\.runs\/[\w-]+\/generated)\/[\w.-]+\.(png|jpg|webp)$/.test(f);
      return safe ? file(join(ART, basename(q('slug')), f)) : err('not found', 404);
    }
    if (url.pathname === '/shot') {
      // QA screenshots: shots/<player>/<name>.png
      const f = q('f').replace(/^.*\/shots\//, '');
      return /^qa-[\w-]+\/[\w.-]+\.png$/.test(f) ? file(join(ROOT, 'shots', f)) : err('not found', 404);
    }
    return staticFile(url.pathname);
  },
});
console.log(`Klin: http://localhost:${PORT}`);
