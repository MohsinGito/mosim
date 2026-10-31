import { join, resolve } from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createServer } from 'vite';
import type { Args } from './lib/args';
import { editorApi, SAMPLES } from './lib/editor-api';
import { stopEditors } from './lib/editors';

const KINETO = resolve(import.meta.dir, '..');

// Standalone editor. Inside Klin the app serves the same API and mounts the editor as a panel.
export async function run(a: Args) {
  const api = editorApi(a.pos, a.str('atlas'));
  const port = a.num('port', 5310);
  const middleware = (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const url = new URL(req.url ?? '/', 'http://x');
    if (!url.pathname.startsWith('/api/')) return next();
    const body = () => new Promise<string>((ok) => {
      let b = '';
      req.on('data', (c) => (b += c));
      req.on('end', () => ok(b));
    });
    void api.handle(url, req.method ?? 'GET', body).then((r) => {
      if (!r) return next();
      res.statusCode = r.status;
      res.setHeader('content-type', r.type);
      res.end(r.body);
    });
  };

  const stopped = await stopEditors();
  if (stopped.length) console.log(`Stopped ${stopped.length} running editor${stopped.length > 1 ? 's' : ''} (pid ${stopped.join(', ')}).`);
  const server = await createServer({
    root: join(KINETO, 'editor'),
    configFile: false,
    logLevel: 'warn',
    server: { port, strictPort: false, fs: { allow: [KINETO] } },
    plugins: [{ name: 'kineto-api', configureServer: (s) => { s.middlewares.use(middleware); } }],
  });
  await server.listen();
  const addr = server.resolvedUrls?.local[0] ?? `http://localhost:${port}/`;
  const what = api.single ? `  skeleton ${api.single.skeleton}\n  atlas    ${api.single.atlas}`
    : api.roots.length ? `  cast     ${api.roots.join(', ')} (${api.count()} characters)` : `  examples ${SAMPLES}`;
  console.log(`Kineto editor: ${addr}\n${what}\nCtrl+C to stop.`);
}
