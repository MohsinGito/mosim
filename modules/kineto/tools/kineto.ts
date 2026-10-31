#!/usr/bin/env bun
import { parseArgs } from './lib/args';

const COMMANDS: Record<string, { file: string; help: string }> = {
  info: { file: './cmd-info', help: 'info <char-dir|json>              bones, slots, animations, constraints' },
  ingest: { file: './cmd-ingest', help: 'ingest <char-dir>                 parts/ -> aligned, trimmed, packed atlas + setup skeleton' },
  autorig: { file: './cmd-autorig', help: 'autorig <char-dir> [--force]       parts/ -> draft rig.json (bones, joints, meshes, leg IK, draw order)' },
  rig: { file: './cmd-rig', help: 'rig <char-dir>                    rig.json -> bones, meshes, weights, IK, physics' },
  motion: { file: './cmd-motion', help: 'motion <char-dir> [name...]       motions/*.json -> animations' },
  pose: { file: './cmd-pose', help: 'pose <char-dir> <anim|setup> <frame> <name>  save a pose to poses.json' },
  retarget: { file: './cmd-retarget', help: 'retarget <from> <to> [anim...]     copy finished animations to another character' },
  render: { file: './cmd-render', help: 'render <char-dir> <anim> [--sheet|--gif|--onion|--arcs]  review images' },
  lint: { file: './cmd-lint', help: 'lint <char-dir> [anim...]         motion checks: foot slide, pops, seams, loops' },
  budget: { file: './cmd-budget', help: 'budget <char-dir|json> [--tier n]  web cost vs the art tier budgets (bones, vertices, pages, batches)' },
  editor: { file: './cmd-editor', help: 'editor [char-dir]                 opens the visual editor (default: the examples)' },
  ship: { file: './cmd-ship', help: 'ship <char-dir> <game-dir>        character + runtime + typed loader into a game' },
  link: { file: './cmd-link', help: 'link                              puts `kineto` on your PATH (once per machine)' },
  install: { file: './cmd-install', help: 'install <game-dir>                runtime only (ship does this too)' },
};

const args = process.argv.slice(2);
if (args[0] === 'run') args.shift(); // `kineto run editor` works too
const [cmd, ...rest] = args;
const entry = cmd ? COMMANDS[cmd] : undefined;
if (!entry) {
  console.log('kineto <command>\n\n' + Object.values(COMMANDS).map((c) => '  ' + c.help).join('\n'));
  process.exit(cmd ? 1 : 0);
}
const mod = await import(entry.file);
await mod.run(parseArgs(rest));
