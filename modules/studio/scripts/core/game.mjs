// The game being worked on, for the Node scripts: profile from game.py, adapter from tools/promotions/adapter.mjs.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fallback from '../film/adapter.mjs';

const SCRIPTS = new URL('.', import.meta.url).pathname;
export const GAME = JSON.parse(execFileSync('python3', [`${SCRIPTS}game.py`]).toString());
export const LIB = GAME.libraryPath;

const own = existsSync(`${GAME.dir}/adapter.mjs`) ? await import(`${GAME.dir}/adapter.mjs`) : {};
export const adapter = { ...fallback, ...own };
