import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { TextureAtlas } from '../engine/core/TextureAtlas';
import type { Args } from './lib/args';
import { project } from './lib/project';
import { scaleAtlas } from './lib/scale-atlas';
import { as43, scaleSkeletonJson } from './lib/scale-json';
import { writeAtlas } from '../engine/doc/atlas-write';
import { readSkeleton } from '../engine/doc/read';
import { writeSkeletonBinary } from '../engine/doc/write-binary';
import { loadSkeletonData } from '../engine/runtime';
import { installRuntime } from './cmd-install';

const ASSETS = 'public/assets/anim';
const TEMPLATES = join(import.meta.dir, '..', 'templates', 'anim');

/** Puts a character into a game: runtime in src/kineto, export in public/assets/anim/<name>, typed loader in src/anim. */
export async function run(a: Args) {
  const [charDir, gameArg] = a.pos;
  if (!charDir || !gameArg) throw new Error('kineto ship <char-dir> <game-dir>');
  const game = resolve(gameArg);
  if (!existsSync(join(game, 'package.json'))) throw new Error(`${game} has no package.json: pass the game's folder`);
  const p = project(charDir);
  if (!existsSync(p.json)) throw new Error(`No export at ${p.json}. Run kineto rig and kineto motion first`);
  if (!/^[a-z][a-z0-9_]*$/.test(p.name)) throw new Error(`Character name "${p.name}" must be lowercase letters, digits or _ (it becomes a file and a code key). Rename it in rig.json`);

  installRuntime(game);

  // Only what the runtime reads; editor notes (roles, hashes) stay in art-source.
  const scale = a.num('scale', 1);
  if (!(scale > 0)) throw new Error('--scale must be a number above 0, e.g. 0.5');
  const json = scale === 1 ? JSON.parse(readFileSync(p.json, 'utf8')) : scaleSkeletonJson(as43(JSON.parse(readFileSync(p.json, 'utf8'))), scale);
  delete json.skeleton?.kineto;
  const pages = scale === 1 ? null : await scaleAtlas(p.atlas, scale, p.name);
  const atlasText = pages ? writeAtlas(pages.atlas) : readFileSync(p.atlas, 'utf8');
  const dest = join(game, ASSETS, p.name);
  rmSync(dest, { recursive: true, force: true });
  mkdirSync(dest, { recursive: true });
  const binary = a.has('binary');
  if (binary) writeFileSync(join(dest, `${p.name}.skel`), writeSkeletonBinary(readSkeleton(json, p.name)));
  else writeFileSync(join(dest, `${p.name}.json`), JSON.stringify(json));
  // Pages ship as WebP: about a fifth of the PNG, and the game loads every rig at boot.
  let shipped = atlasText;
  for (const page of new TextureAtlas(atlasText).pages) {
    const webp = page.name.replace(/\.png$/i, '.webp');
    const img = pages?.images.get(page.name);
    const src = img ? sharp(Buffer.from(img.data), { raw: { width: img.width, height: img.height, channels: 4 } }) : sharp(join(p.atlas, '..', page.name));
    await src.webp({ quality: 90, alphaQuality: 100 }).toFile(join(dest, webp));
    shipped = shipped.split(page.name).join(webp);
  }
  writeFileSync(join(dest, `${p.name}.atlas`), shipped);

  const anim = join(game, 'src', 'anim');
  mkdirSync(anim, { recursive: true });
  writeFileSync(join(anim, 'characters.ts'), characters(join(game, ASSETS)));
  copyFileSync(join(TEMPLATES, 'index.ts'), join(anim, 'index.ts'));
  const phaser = /"phaser"\s*:/.test(readFileSync(join(game, 'package.json'), 'utf8'));
  if (phaser) copyFileSync(join(TEMPLATES, 'phaser.ts'), join(anim, 'phaser.ts'));

  const names = json.animations ? Object.keys(json.animations) : [];
  console.log(`shipped ${p.name} (${names.join(', ') || 'no animations'})
  ${ASSETS}/${p.name}/   ${binary ? 'skel' : 'json'}, atlas, pages
  src/kineto/          runtime (copied, don't edit)
  src/anim/            characters.ts (generated), index.ts${phaser ? ', phaser.ts' : ''} (copied)

use it:
${phaser
    ? `  import { kineto, preloadCharacter } from './anim/phaser';
  preload: preloadCharacter(this, '${p.name}');
  create:  const ${p.name} = kineto.add(this, x, y, '${p.name}'); ${p.name}.play('${names[0] ?? 'idle'}');`
    : `  import { loadActor } from './anim';
  const ${p.name} = await loadActor('${p.name}'); ${p.name}.x = x; ${p.name}.y = y; ${p.name}.play('${names[0] ?? 'idle'}');
  each frame: ${p.name}.update(dt); ${p.name}.draw(ctx);`}`);
}

/** Every shipped character, its skeleton file and animation names, so play('wlak') is a type error. */
function characters(root: string): string {
  const rows = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort().flatMap((n) => {
    const file = [`${n}.skel`, `${n}.json`].find((f) => existsSync(join(root, n, f)));
    if (!file) return [];
    const path = join(root, n, file);
    const anims = file.endsWith('.skel')
      ? loadSkeletonData(new Uint8Array(readFileSync(path)), new TextureAtlas(readFileSync(join(root, n, `${n}.atlas`), 'utf8'))).animations.map((x) => x.name)
      : Object.keys(JSON.parse(readFileSync(path, 'utf8')).animations ?? {});
    return [`  ${n}: { url: 'assets/anim/${n}/', file: '${file}', animations: [${anims.map((x) => JSON.stringify(x)).join(', ')}] },`];
  });
  return `// Generated by \`kineto ship\` from public/assets/anim. Don't edit.
export const CHARACTERS = {
${rows.join('\n')}
} as const;

export type CharacterName = keyof typeof CHARACTERS;
export type AnimationOf<C extends CharacterName> = (typeof CHARACTERS)[C]['animations'][number];
`;
}
