#!/usr/bin/env bun
// klin skills: puts Klin's skill stubs into the game's .claude/skills, pointing at this Klin. Old folders go to a backup.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GAME, KLIN } from './project';

const dest = join(GAME, '.claude/skills');
const backup = join(homedir(), '.klin-backup', `skills-${new Date().toISOString().replace(/[:.]/g, '-')}`);
for (const name of readdirSync(join(KLIN, 'skills'))) {
  const target = join(dest, name);
  const text = readFileSync(join(KLIN, 'skills', name, 'SKILL.md'), 'utf8').replaceAll('{{KLIN}}', KLIN);
  if (existsSync(target) && readdirSync(target).some((f) => f !== 'SKILL.md')) {
    mkdirSync(backup, { recursive: true });
    cpSync(target, join(backup, name), { recursive: true });
    rmSync(target, { recursive: true });
  }
  mkdirSync(target, { recursive: true });
  writeFileSync(join(target, 'SKILL.md'), text);
  console.log(`skill ${name} → ${target}`);
}
if (existsSync(backup)) console.log(`Old skill folders backed up in ${backup}`);
