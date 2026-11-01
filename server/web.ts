// What the app and the welcome page share: the built UI, and being the only Klin server running.
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';

const KLIN = resolve(import.meta.dir, '..');
const UI = join(KLIN, 'ui');
const WEB = join(UI, 'dist');
const TYPES: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };

// The UI is built once and rebuilt when its sources (or the Kineto editor's) are newer than the build.
export function buildUi() {
  const newest = (d: string): number => !existsSync(d) ? 0 : Math.max(0, ...readdirSync(d, { withFileTypes: true }).map((e) =>
    e.name === 'node_modules' || e.name === 'dist' ? 0 : e.isDirectory() ? newest(join(d, e.name)) : statSync(join(d, e.name)).mtimeMs));
  const built = existsSync(join(WEB, 'index.html')) ? statSync(join(WEB, 'index.html')).mtimeMs : 0;
  if (built < Math.max(newest(UI), newest(join(KLIN, 'modules/kineto/editor/src')), newest(join(KLIN, 'modules/kineto/engine')))) {
    console.log('Building the UI…');
    const b = spawnSync('bun', ['x', 'vite', 'build', '--config', join(UI, 'vite.config.ts'), '--logLevel', 'warn'], { cwd: KLIN, stdio: 'inherit' });
    if (b.status !== 0) console.log('UI build failed; see above.');
  }
}

export function staticFile(pathname: string) {
  const path = normalize(pathname === '/' ? '/index.html' : pathname);
  if (!/^\/[\w/.-]+\.(html|css|js|svg|woff2)$/.test(path) || path.includes('..') || !existsSync(join(WEB, path)))
    return Response.json({ error: 'not found' }, { status: 404 });
  return new Response(Bun.file(join(WEB, path)), { headers: { 'cache-control': 'no-cache', 'content-type': (TYPES[extname(path)] ?? 'text/plain') + '; charset=utf-8' } });
}

// A fresh start replaces any older copy of this app, whichever project (or none) it had open.
export async function replaceOthers() {
  const sh = (cmd: string, args: string[]) => spawnSync(cmd, args, { encoding: 'utf8' }).stdout?.trim() ?? '';
  // macOS pgrep skips its own ancestors unless -a: a server opened from the app is the old server's child.
  const all = process.platform === 'darwin' ? ['-a'] : [];
  const others = sh('pgrep', [...all, '-f', '^[^ ]*bun [^ ]*server/(server|welcome)\\.ts']).split('\n').map(Number).filter((p) => p && p !== process.pid);
  for (const p of others) {
    try {
      process.kill(p, 'SIGTERM');
    } catch {}
  }
  for (let i = 0; i < 20 && others.some((p) => sh('ps', ['-o', 'pid=', '-p', String(p)])); i++) await Bun.sleep(100);
  if (others.length) console.log(`Stopped old copy (pid ${others.join(', ')})`);
}
