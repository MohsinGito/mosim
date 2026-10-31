// Runs the game adapter's `probe` (e.g. times a fight at a few levels, to find one worth filming).
//   node <scripts>/film/probe.mjs <args...>
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { openGame } from './browser.mjs';
import { GAME, LIB, adapter } from '../core/game.mjs';

if (!adapter.probe) throw new Error(`${GAME.slug}: no probe in ${GAME.dir}/adapter.mjs`);
await adapter.probe(process.argv.slice(2), { game: GAME, lib: LIB, openGame, tmp: () => mkdtempSync(`${tmpdir()}/cs-probe-`) });
