#!/usr/bin/env bun
// Claude Code hook for a Klin agent job: bun job-hook.ts <job.json>, the hook event on stdin.
// Keeps the job's step (working, needs you, done) and last action current for the app. Never blocks Claude.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const file = process.argv[2];
const e = JSON.parse((await Bun.stdin.text()) || '{}');
if (!file || !existsSync(file)) process.exit(0);
const job = JSON.parse(readFileSync(file, 'utf8'));

const detail = (i: any = {}) => String(i.description ?? i.command ?? i.file_path ?? i.pattern ?? i.skill ?? '').split('\n')[0];

// The last thing Claude said, from its transcript.
function lastText(path?: string) {
  if (!path || !existsSync(path)) return '';
  const lines = readFileSync(path, 'utf8').trimEnd().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const m = JSON.parse(lines[i]);
      if (m.type !== 'assistant' || m.isSidechain) continue;
      const text = (m.message?.content ?? []).filter((c: any) => c.type === 'text').map((c: any) => c.text).join('\n').trim();
      if (text) return text;
    } catch {}
  }
  return '';
}

switch (e.hook_event_name) {
  case 'UserPromptSubmit':
    Object.assign(job, { step: 'running', note: undefined, last: 'Thinking…' });
    if (job.untitled && String(e.prompt ?? '').trim()) Object.assign(job, { title: String(e.prompt).trim().split('\n')[0].slice(0, 120), untitled: undefined });
    break;
  case 'PreToolUse':
    Object.assign(job, { step: 'running', last: `${e.tool_name} ${detail(e.tool_input)}`.trim().slice(0, 90) });
    break;
  case 'PostToolUse':
    job.step = 'running';
    break;
  case 'Notification':
    // A permission prompt needs the user; the 60 s idle nudge doesn't change anything.
    if (e.notification_type === 'permission_prompt' || /permission/i.test(e.message ?? '')) Object.assign(job, { step: 'waiting', last: e.message });
    break;
  case 'Stop': {
    const text = String(e.last_assistant_message ?? '') || lastText(e.transcript_path);
    job.result = text.replace(/^STATUS:.*$/im, '').trim() || job.result;
    job.step = /^STATUS:\s*done\s*$/im.test(text) ? 'done' : 'waiting';
    break;
  }
  default:
    process.exit(0);
}
job.updated = Date.now();
writeFileSync(file, JSON.stringify(job, null, 2));
