// bun <klin>/stages/cost.ts [V3], from a game folder.
// Claude only: Codex art is not in state.cost. A running session is added when it ends.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { cfg } from '../server/project';

const ROOT = cfg.data;
const only = process.argv[2];
const versions = existsSync(ROOT) ? readdirSync(ROOT).filter((v) => !only || v === only) : [];

let total = 0;
for (const v of versions) {
  const file = join(ROOT, v, 'state.json');
  if (!existsSync(file)) continue;
  const cost = JSON.parse(readFileSync(file, 'utf8')).cost ?? 0;
  total += cost;
  console.log(`${v}: $${cost.toFixed(2)}`);
}
console.log(`total: $${total.toFixed(2)}`);
