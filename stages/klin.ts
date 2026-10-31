#!/usr/bin/env bun
// Run from a game folder: bun <klin>/stages/klin.ts <plan|build|qa|fix> V3 [--all] [--phase N] [--commit] [--items 1,2] [--model id]
import { loadEnv } from '../server/project';
import { args, init } from './agent';
import { build } from './build';
import { plan } from './plan';
import { fix, qa } from './qa';

const STAGES: Record<string, () => Promise<unknown>> = { plan, build, qa, fix };
const stage = args[0];
const version = args.find((a) => /^V\d+$/i.test(a))?.toUpperCase();
if (!STAGES[stage] || !version) throw new Error('Usage: klin.ts <plan|build|qa|fix> V3 [flags]');

loadEnv();
init(version, stage);
await STAGES[stage]();
// The live timers would keep the process alive.
process.exit(0);
