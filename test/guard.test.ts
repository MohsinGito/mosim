import { expect, test } from 'vitest';
import { claudeArgs } from '../agents/claude';

// Releasing is the user's call: every agent Klin starts must carry the release guard.
test('every claude agent blocks release commands', () => {
  const args = claudeArgs('hi', { model: 'x', resume: 'y' });
  const blocked = args.slice(args.indexOf('--disallowedTools') + 1);
  for (const cmd of ['Bash(git push:*)', 'Bash(gh pr:*)', 'Bash(bun run deploy:*)', 'Bash(bun run upload:*)', 'Bash(eas:*)']) expect(blocked).toContain(cmd);
});
