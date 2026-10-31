import { chmodSync, existsSync, lstatSync, symlinkSync, unlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Args } from './lib/args';

/** Puts `kineto` on the PATH, next to bun. */
export async function run(_a: Args) {
  const bun = Bun.which('bun');
  if (!bun) throw new Error('bun is not on the PATH');
  const src = join(import.meta.dir, '..', 'bin', 'kineto');
  const dest = join(dirname(bun), 'kineto');
  chmodSync(src, 0o755);
  if (existsSync(dest) || lstatSync(dest, { throwIfNoEntry: false })) {
    if (!lstatSync(dest).isSymbolicLink()) throw new Error(`${dest} exists and isn't a link; remove it first`);
    unlinkSync(dest);
  }
  symlinkSync(src, dest);
  console.log(`linked ${dest} -> ${src}\nnow run \`kineto editor\` from any folder.`);
}
