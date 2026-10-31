import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** Characters in a folder of character folders: every `<name>/out/<name>.json`. */
export function castNames(root: string): string[] {
  return readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, d.name, 'out', `${d.name}.json`)))
    .map((d) => d.name)
    .sort();
}

/** Characters across folders, name -> skeleton: `<name>/out/<name>.json` or a shipped `<name>/<name>.json`. First folder wins. */
export function castFiles(roots: string[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const root of roots) {
    if (!existsSync(root)) continue;
    for (const d of readdirSync(root, { withFileTypes: true })) {
      if (!d.isDirectory() || out.has(d.name)) continue;
      const file = [join(root, d.name, 'out', `${d.name}.json`), join(root, d.name, `${d.name}.json`)].find(existsSync);
      if (file) out.set(d.name, file);
    }
  }
  return new Map([...out].sort(([a], [b]) => a.localeCompare(b)));
}
