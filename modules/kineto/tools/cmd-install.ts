import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { Args } from './lib/args';

const HEADER = '// Kineto runtime, copied by the kineto skill. Edit the skill\'s engine/, then re-run `kineto ship`.\n';
const ENGINE = join(import.meta.dir, '..', 'engine');
/** What a game imports; everything they import comes along. */
const ENTRIES = ['load.ts', 'phaser.ts', 'runtime.ts', 'core/index.ts', 'render/webgl.ts', 'render/canvas.ts', 'render/geometry.ts'];

/** Engine files reachable from ENTRIES through relative imports, relative to engine/. */
function runtimeFiles(): string[] {
  const seen = new Set<string>();
  const visit = (file: string) => {
    if (seen.has(file)) return;
    seen.add(file);
    const src = readFileSync(file, 'utf8');
    for (const m of src.matchAll(/(?:from|import)\s+'(\.[^']+)'/g)) {
      const base = resolve(dirname(file), m[1]);
      const next = [`${base}.ts`, join(base, 'index.ts')].find(existsSync);
      if (next) visit(next);
    }
  };
  for (const e of ENTRIES) visit(join(ENGINE, e));
  return [...seen].map((f) => relative(ENGINE, f)).sort();
}

/** Copies the runtime into `<game>/<to>`, replacing what's there. */
export function installRuntime(game: string, to = 'src/kineto'): string {
  const dest = resolve(game, to);
  rmSync(dest, { recursive: true, force: true });
  for (const f of runtimeFiles()) {
    mkdirSync(dirname(join(dest, f)), { recursive: true });
    writeFileSync(join(dest, f), HEADER + readFileSync(join(ENGINE, f), 'utf8'));
  }
  return dest;
}

export async function run(a: Args) {
  const game = a.pos[0];
  if (!game || !existsSync(game)) throw new Error('install <game-dir> [--to src/kineto]');
  console.log(`Copied the Kineto runtime to ${installRuntime(game, a.str('to', 'src/kineto'))}. To ship characters too, use \`kineto ship\`.`);
}
