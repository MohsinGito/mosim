import { spawn } from 'node:child_process';
import { openSync } from 'node:fs';
import { NO_RELEASE } from './guard';

export type ClaudeOpts = { model?: string; resume?: string };

// Every Klin agent is one `claude -p` with the release guard.
export function claudeArgs(text: string, o: ClaudeOpts = {}) {
  return [
    '-p', text,
    '--permission-mode', 'auto',
    '--output-format', 'stream-json',
    '--verbose',
    '--disallowedTools', ...NO_RELEASE,
    ...(o.model ? ['--model', o.model] : []),
    ...(o.resume ? ['--resume', o.resume] : []),
  ];
}

// The same guard for an interactive `claude` (Klin's agent jobs, in tmux). A prompt goes after `--`.
export function claudeTui(o: ClaudeOpts & { session?: string; settings?: string; name?: string }) {
  return [
    '--permission-mode', 'auto',
    '--disallowedTools', ...NO_RELEASE,
    ...(o.model ? ['--model', o.model] : []),
    ...(o.settings ? ['--settings', o.settings] : []),
    ...(o.name ? ['--name', o.name] : []),
    ...(o.resume ? ['--resume', o.resume] : o.session ? ['--session-id', o.session] : []),
  ];
}

export function claudeDetached(text: string, log: string, o: ClaudeOpts = {}) {
  const fd = openSync(log, 'a');
  const p = spawn('claude', claudeArgs(text, o), { detached: true, stdio: ['ignore', fd, fd] });
  p.unref();
  return p.pid;
}

// Splits a stream-json stdout into parsed events.
export function events(onEvent: (e: any) => void) {
  let buf = '';
  return (chunk: Buffer | string) => {
    buf += chunk.toString();
    const lines = buf.split('\n');
    buf = lines.pop()!;
    for (const line of lines) {
      try {
        onEvent(JSON.parse(line));
      } catch {}
    }
  };
}

// One short line of what the agent is doing now.
export function lastAction(e: any, width = 80) {
  let last = '';
  for (const c of e.message?.content ?? []) {
    if (c.type === 'tool_use') last = `${c.name} ${String(c.input?.command ?? c.input?.file_path ?? c.input?.description ?? '').slice(0, width - 10)}`;
    else if (c.type === 'text' && c.text.trim()) last = c.text.trim().split('\n')[0].slice(0, width);
  }
  return last;
}
