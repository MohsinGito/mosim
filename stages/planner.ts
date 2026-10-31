#!/usr/bin/env bun
// From a game folder: bun <klin>/stages/planner.ts <scan | questions | check V4>

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, relative } from 'node:path';

import { cfg } from '../server/project';

const REPO = process.cwd();
const RESEARCH = join(homedir(), 'apk-research');
const game = cfg.slug;
const [cmd, version] = process.argv.slice(2);

function die(msg: string): never {
  console.error(msg);
  process.exit(1);
}

const gameDir = () => REPO;

function walk(dir: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const read = (p: string) => readFileSync(p, 'utf8');
const rel = (p: string) => relative(REPO, p);

function versions(g: string): string[] {
  const plans = join(g, cfg.plans);
  if (!existsSync(plans)) return [];
  return readdirSync(plans)
    .filter((n) => /^V\d+$/.test(n) && statSync(join(plans, n)).isDirectory())
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
}

function decisionIds(file: string): number[] {
  if (!existsSync(file)) return [];
  return [...read(file).matchAll(/^\|\s*D(\d+)\s*\|/gm)].map((m) => Number(m[1]));
}

function boxes(dir: string): { done: number; open: number } {
  let done = 0;
  let open = 0;
  for (const f of walk(dir)) {
    done += (read(f).match(/^\s*- \[x\]/gim) ?? []).length;
    open += (read(f).match(/^\s*- \[ \]/gm) ?? []).length;
  }
  return { done, open };
}

function researchSlugs(g: string): string[] {
  const files = [...walk(join(g, 'docs')), join(g, 'AGENTS.md')].filter(existsSync);
  const seen = new Map<string, number>();
  for (const f of files)
    for (const m of read(f).matchAll(/~\/apk-research\/([\w-]+)/g)) seen.set(m[1]!, (seen.get(m[1]!) ?? 0) + 1);
  return [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([s]) => s);
}

function researchLine(slug: string): string {
  const d = join(RESEARCH, slug);
  if (!existsSync(d)) return `~/apk-research/${slug} (cited, missing on this machine)`;
  const has = (p: string) => existsSync(join(d, p));
  const named = has('named') ? readdirSync(join(d, 'named')).filter((n) => n.endsWith('.json')).length : 0;
  const parts = [
    named ? `named/ ${named} tables` : 'no named/',
    has('code/_index.json') ? 'code/ split' : 'no code/',
    ...['map.md', 'GDD.md', 'ECONOMY.md'].filter(has),
  ];
  return `~/apk-research/${slug}: ${parts.join(', ')}`;
}

function scan(): void {
  const g = gameDir();
  const count = (sub: string) => walk(join(g, 'docs', sub)).length;
  console.log(`game: ${game}`);
  console.log(`docs: gdd ${count('gdd')} files, economy ${count('economy')} files`);
  const slugs = researchSlugs(g);
  if (!slugs.length) console.log('research: none cited in docs/ or AGENTS.md');
  for (const s of slugs) console.log(`research: ${researchLine(s)}`);
  if (!slugs.length && existsSync(join(RESEARCH, game))) console.log(`research: ${researchLine(game)} (by game name)`);

  const vs = versions(g);
  let maxD = 0;
  for (const v of vs) {
    const dir = join(g, cfg.plans, v);
    const phases = readdirSync(dir).filter((n) => /^phase-\d+.*\.md$/.test(n)).length;
    const ds = decisionIds(join(dir, 'decisions.md'));
    maxD = Math.max(maxD, ...ds);
    const goal = existsSync(join(dir, 'README.md')) ? read(join(dir, 'README.md')).match(/\*\*Goal:\*\*\s*(.+)/)?.[1] : '';
    const b = boxes(dir);
    const dRange = ds.length ? ` D${Math.min(...ds)}–D${Math.max(...ds)}` : '';
    console.log(`${v}: ${phases} phases, done boxes ${b.done}/${b.done + b.open}${dRange}${goal ? ` — ${goal}` : ''}`);
  }
  const next = vs.length ? `V${Number(vs.at(-1)!.slice(1)) + 1}` : 'V1';
  console.log(`next: ${next}, decisions start at D${maxD + 1}`);
}

// Headings and lines that mark something unsettled in docs written by this repo's agents.
const OPEN_HEADINGS = /^#{2,4}\s*(open questions|weakest answers|left|waits for the user|before v\d+)/i;
const OPEN_LINE = /(wait(s|ing)? for the user|needs the user|\*\*unclear\*\*|unclear\b|not settled|guess(ed)?\b)/i;

function questions(): void {
  const g = gameDir();
  const vs = versions(g);
  const files = [
    ...walk(join(g, 'docs', 'gdd')),
    ...walk(join(g, 'docs', 'economy')),
    ...vs.flatMap((v) => walk(join(g, cfg.plans, v))),
  ];
  const latest = vs.at(-1);
  let total = 0;
  for (const f of files) {
    const lines = read(f).split('\n');
    const hits: string[] = [];
    let inOpen = false;
    lines.forEach((line, i) => {
      if (/^#{1,4}\s/.test(line)) inOpen = OPEN_HEADINGS.test(line);
      const box = /^\s*- \[ \]/.test(line) && latest && f.includes(`/plans/${latest}/`);
      if ((inOpen && /^\s*[-*\d|]/.test(line) && !/^\|[\s-|]+\|$/.test(line)) || OPEN_LINE.test(line) || box)
        hits.push(`  ${i + 1}: ${line.trim().slice(0, 160)}`);
    });
    if (hits.length) {
      console.log(`${rel(f)}`);
      console.log(hits.join('\n'));
      total += hits.length;
    }
  }
  console.log(`\n${total} lines to settle or carry forward.`);
}

function check(): void {
  const g = gameDir();
  if (!version || !/^V\d+$/.test(version)) die('Missing <V>. Example: planner.ts check V4');
  const dir = join(g, cfg.plans, version);
  if (!existsSync(dir)) die(`No ${rel(dir)}.`);
  const errors: string[] = [];
  const warns: string[] = [];

  const readme = join(dir, 'README.md');
  const r = existsSync(readme) ? read(readme) : '';
  if (!r) errors.push('README.md missing');
  for (const [re, name] of [
    [/\*\*Goal:\*\*/, '**Goal:** line'],
    [/^## Why/m, '## Why … section (the measured gap)'],
    [/^## Target/m, '## Target'],
    [/^## Scope/m, '## Scope'],
    [/\*\*Not in V\d+:?\*\*/, '**Not in V…:** list'],
    [/^## Phases/m, '## Phases table'],
  ] as const)
    if (r && !re.test(r)) errors.push(`README: no ${name}`);

  const phaseFiles = readdirSync(dir).filter((n) => /^phase-\d+.*\.md$/.test(n));
  const linked = new Set([...r.matchAll(/\]\((phase-[^)]+\.md)\)/g)].map((m) => m[1]!));
  for (const l of linked) if (!phaseFiles.includes(l)) errors.push(`README links ${l}, file missing`);
  for (const p of phaseFiles) if (!linked.has(p)) errors.push(`${p} not in the README phases table`);
  const nums = phaseFiles.map((p) => Number(p.match(/^phase-(\d+)/)![1])).sort((a, b) => a - b);
  if (nums[0] !== 0) warns.push('no phase 0 (ship and measure the last version)');
  // The last phase is what makes a version complete.
  const last = phaseFiles.find((p) => p.startsWith(`phase-${nums.at(-1)}-`));
  if (!last || !/finish/.test(last)) errors.push('last phase is not phase-N-finish.md (plan-format.md)');
  else {
    const t = read(join(dir, last));
    for (const sec of ['Telemetry', 'Sound', 'Cleanup', 'Check', 'Release'])
      if (!new RegExp(`^## ${sec}`, 'm').test(t)) errors.push(`${last}: no ## ${sec}`);
  }

  // Decisions: unique, continue from the last version, and every D a phase cites exists.
  const vs = versions(g);
  const prev = vs.slice(0, vs.indexOf(version));
  const prevIds = prev.flatMap((v) => decisionIds(join(g, cfg.plans, v, 'decisions.md')));
  const ids = decisionIds(join(dir, 'decisions.md'));
  if (!existsSync(join(dir, 'decisions.md'))) errors.push('decisions.md missing');
  const dup = ids.filter((d, i) => ids.indexOf(d) !== i || prevIds.includes(d));
  if (dup.length) errors.push(`decision ids reused: ${[...new Set(dup)].map((d) => `D${d}`).join(', ')}`);
  const start = prevIds.length ? Math.max(...prevIds) + 1 : 1;
  if (ids.length && Math.min(...ids) !== start) warns.push(`decisions start at D${Math.min(...ids)}, expected D${start}`);
  // Older plans may point forward at a later version's decision.
  const known = new Set(vs.flatMap((v) => decisionIds(join(g, cfg.plans, v, 'decisions.md'))));
  const dec = existsSync(join(dir, 'decisions.md')) ? read(join(dir, 'decisions.md')) : '';
  for (const m of dec.matchAll(/^\|\s*D(\d+)\s*\|([^|]*)\|([^|]*)\|([^|]*)\|/gm)) {
    const [, id, , answer, why] = m;
    if (!answer!.trim() || /\?\s*$|\bask\b|TBD/i.test(answer!)) errors.push(`D${id}: no answer`);
    if (!why!.trim()) warns.push(`D${id}: no why`);
  }

  for (const f of [readme, join(dir, 'decisions.md'), ...phaseFiles.map((p) => join(dir, p))]) {
    if (!existsSync(f)) continue;
    const t = read(f);
    const name = rel(f).split('/').pop();
    t.split('\n').forEach((line, i) => {
      if (/\b(TBD|TODO|XXX|FIXME)\b|\?\?\?|<fill/i.test(line)) errors.push(`${name}:${i + 1} placeholder: ${line.trim().slice(0, 80)}`);
    });
    for (const m of t.matchAll(/\bD(\d+)\b/g)) {
      const id = Number(m[1]);
      if (!known.has(id)) errors.push(`${name} cites D${id}, not in any decisions.md`);
    }
    if (f === readme || f.endsWith('decisions.md')) continue;
    if (!/\*\*Goal:\*\*/.test(t)) errors.push(`${name}: no **Goal:**`);
    const done = t.split(/^## Done when/m)[1];
    if (!done || !/- \[[ x]\]/i.test(done)) errors.push(`${name}: no "## Done when" checklist`);
    if (!/release|finish|ship|measure/.test(name!)) {
      if (!/^## Tests/m.test(t)) warns.push(`${name}: no ## Tests`);
      if (!/^## Feedback/m.test(t)) warns.push(`${name}: no ## Feedback (feel.md)`);
      if (/^## (Client|Screens)/m.test(t) && !/^## UI mockups/m.test(t)) warns.push(`${name}: screens but no ## UI mockups (feel.md)`);
      if (!/\*\*Source:\*\*/.test(t)) warns.push(`${name}: no **Source:** line (gdd/economy sections, tables, code read)`);
    }
  }

  const uniq = (a: string[]) => [...new Set(a)];
  for (const e of uniq(errors)) console.log(`error: ${e}`);
  for (const w of uniq(warns)) console.log(`warn:  ${w}`);
  console.log(`${version}: ${phaseFiles.length} phases, ${ids.length} decisions, ${uniq(errors).length} errors, ${uniq(warns).length} warnings`);
  if (errors.length) process.exit(1);
}

if (cmd === 'scan') scan();
else if (cmd === 'questions') questions();
else if (cmd === 'check') check();
else die('Usage: planner.ts <scan|questions|check V>');
