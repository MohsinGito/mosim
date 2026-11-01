// Klin with no project open: the UI shows its welcome page (recent projects, open, set up). Opening one replaces this server.
import * as projects from './projects';
import { buildUi, replaceOthers, staticFile } from './web';

const PORT = Number(process.env.PORT ?? 4800);
buildUi();
await replaceOthers();

Bun.serve({
  port: PORT,
  hostname: '127.0.0.1',
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === '/api/project') return Response.json({ home: true, game: '', name: 'Klin' });
    const pr = await projects.handle(req, url, null, PORT);
    if (pr) return pr;
    if (url.pathname.startsWith('/api/')) return Response.json({ error: 'No project open' }, { status: 404 });
    return staticFile(url.pathname);
  },
});
console.log(`Klin: http://localhost:${PORT} (no project open)`);
