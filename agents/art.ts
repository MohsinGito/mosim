#!/usr/bin/env bun
// klin art start <slug>... | wait <slug>... | pack [args]. Codex runs detached so it outlives the caller's shell.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { KLIN, cfg, loadEnv } from '../server/project';

const TOOLS = join(KLIN, 'modules/art');
export const artDir = (slug: string) => join(cfg.art.requests, slug);

export function start(slugs: string[]) {
  for (const slug of slugs) {
    if (!/^[\w-]+$/.test(slug)) throw new Error(`bad slug: ${slug}`);
    const dir = artDir(slug);
    if (!existsSync(join(dir, 'request.md'))) throw new Error(`no brief: ${dir}/request.md`);
    rmSync(join(dir, '.exit'), { force: true });
    const script = `python3 "$0" "$1" > "$2/.codex.out" 2>&1; echo $? > "$2/.exit"`;
    spawn('bash', ['-c', script, join(TOOLS, 'codex_art.py'), slug, dir], { detached: true, stdio: 'ignore' }).unref();
    console.log(`started ${slug}`);
  }
}

// Blocks up to 9 min (under the Bash tool cap). Exit 0 all ok, 2 one failed, 3 still running: call again.
async function wait(slugs: string[]) {
  const end = Date.now() + Number(process.env.ART_WAIT ?? 540) * 1000;
  for (;;) {
    let running = false;
    for (const slug of slugs) {
      const f = join(artDir(slug), '.exit');
      if (!existsSync(f)) running = true;
      else if (readFileSync(f, 'utf8').trim() !== '0') {
        console.log(`${slug} failed: see ${artDir(slug)}/.codex.out`);
        process.exit(2);
      }
    }
    if (!running) return console.log(`art done: ${slugs.join(' ')}`);
    if (Date.now() >= end) {
      console.log('still running');
      process.exit(3);
    }
    await Bun.sleep(15_000);
  }
}

if (import.meta.main) {
  loadEnv();
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'start') start(rest);
  else if (cmd === 'wait') await wait(rest);
  else if (['pack', 'trim', 'fill', 'fp_layers'].includes(cmd))
    process.exit(spawnSync('python3', [join(TOOLS, `${cmd}.py`), ...rest], { stdio: 'inherit' }).status ?? 1);
  else {
    console.log('Usage: klin art start|wait <slug>... | pack|trim|fill|fp_layers [args]');
    process.exit(1);
  }
}
