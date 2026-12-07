// Copies the JSON Schemas from the repo's schemas/ into this package, so games get editor
// autocomplete from `$schema` without reaching the network. A test fails when they drift.
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const from = join(here, "../../schemas");
const to = join(here, "../schemas");
mkdirSync(to, { recursive: true });
for (const file of readdirSync(from)) {
  if (file.endsWith(".schema.json")) copyFileSync(join(from, file), join(to, file));
}
