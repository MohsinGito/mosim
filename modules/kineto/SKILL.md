---
name: kineto
description: Kineto, our own 2D skeletal animation engine (bones, meshes, weights, IK, physics, crossfades), in one self-contained skill. Plans and requests rig-ready character art, rigs it, writes professional animations (idle, walk, run, attack, hit, death, jump, cast, victory) with pose-to-pose motion specs, checks them with motion lint and arc/spacing renders, opens a visual editor to preview and tweak, and plays them in web games (Phaser 4/3, WebGL or Canvas 2D) on the Kineto runtime. Reads Kineto JSON format 3.8-4.3, writes 4.3. Works from a one-line ask: reads the game, picks body plan, art tier, animation set, personality and signature moves itself, and asks only for missing art. Use whenever someone wants a character or creature animated, made to feel alive, juicier or more expressive, skeletal or cutout animation, a bone rig, frames replaced by bones, an animation preview or editor, or a skeleton file played in a game, for any 2D game.
---

# Kineto

Bone animation for any 2D game: art in parts, a rig, motion specs, review, editor, runtime.
Part of Klin (`modules/kineto`). Needs `bun`; dependencies are Klin's (`bun install` in Klin's root).

- `bun <this folder>/tools/kineto.ts <command>`, or `klin kineto <command>` from a game folder.
- Once per machine, `bun <this folder>/tools/kineto.ts link` puts `kineto` on PATH.
- The editor is the Klin app's Kineto panel. `kineto editor <folders>` still runs it on its own page.

## Work on your own

The user names a character and a goal ("animate the rat boss"). You decide the rest. Ask only for what you can't see or make.

- **Read the game first.** Art style, the character's job, size on screen, camera, other characters. Scene code, docs, existing art. Infer; don't ask.
- **Plan in five lines, then go:** body plan, tier, animation set, personality line, one signature move. Stop only if art is missing.
- **Missing art is the one real stop.** Write the full art request yourself (every bracket filled, joints included) and send it through the game's art skill.
- **One finished image already?** Don't wait for parts: animate it now as tier 0-1 (bob, squash, blink via mesh), like `gloop`. Offer the full rig as the next step.
- **Start from the closest example, not from zero.** Copy its motions, then make them this character's (`motion-craft.md`, Acting).
- **Review yourself before showing.** Lint clean, sheet, arcs and gif looked at, obvious fixes made. Then open the editor.
- **Show it:** editor URL, the gif paths, one line per animation (what it does, its signature beat). Ask what feels off, not whether it's ok.

Default animation set by job (add or drop to fit the game):

| job | set |
|---|---|
| player hero | idle, run, jump, attack, hit, death, victory |
| enemy | idle, walk, attack, hit, death |
| boss | arrive, idle, walk, light attack, heavy attack, special (roar / cast), hit, death |
| NPC, shopkeeper | idle, talk, happy, react |
| mascot, menu or UI character | idle, blink, happy, tap react |
| prop, pickup, button | idle bob, pop in, collect |

Closest example to copy from:

| character | example | has |
|---|---|---|
| human, humanoid, armed | `ronin` | idle, run, combo, quickdraw (`iaido`), hit, death |
| four legs | `ember` | idle, walk, run, attack, howl, hit, death |
| wings, floating, caster | `mothra` | idle, fly, attack, cast, hit, death, victory |
| slime, blob, one-image prop | `gloop` | idle, blink, hop, walk, talk, attack, bubbles, hit, death, victory |
| snake, dragon, worm, tentacle | `zephyr` | idle, slither, fly, bite, roar, thunder, loop, hit, death |

Short recipes in `references/recipes/` cover the basics per body plan.

User feedback, in their words, to what to change:

| they say | change |
|---|---|
| floaty, slow, mushy | cut frames from the recover, not the strike; `in` on falls; shorter holds |
| stiff, robotic | overlap 1-3 f, arcs, `drift` in holds, break left/right symmetry |
| weak, no punch | longer windup, 1-2 f strike, hold the contact 2-3 f, `shake` + `settle` |
| too much, busy | fewer keys, bigger and fewer poses, smaller passes |
| twitchy, jittery | fewer keys, wider spacing, `auto` instead of `hold` |
| doesn't feel like the character | revisit the personality line (`motion-craft.md`, Acting) |
| boring | add a signature beat or an idle fidget; push poses 20-30% further |

## The flow

1. **Plan.** Character, body plan (`references/body-plans.md`), animation list, size on screen, personality line. Pick them yourself (see above).
2. **Request art.** `references/art-request.md`. Send it through the game's art skill. Wait for the art.
3. **Set up the folder:** `<game>/art-source/anim/<name>/`. Put `parts/*.png` (one canvas, in place) and `reference.png` there.
4. **Ingest:** `kineto ingest <dir>`. Checks parts and fixes drift against `reference.png`. Writes `review/parts-overlay.png` (grid + outlines) and `review/joints.json` (suggested joints).
5. **Rig.** `kineto autorig <dir>` drafts `rig.json` from part names and shapes: joints, meshes, leg IK, physics on chains, draw order from `reference.png`. Read its warnings, check it against the overlay, fix by hand (`references/rig-spec.md`). Then `kineto rig <dir>` writes `out/<name>.json/.atlas/.png`. Check it with `kineto render <dir> setup`.
6. **Animate.** Read `references/motion-craft.md` first. Shared stances and faces go in `poses.json` (`references/motion-spec.md`). Copy a recipe from `references/recipes/` into `motions/<anim>.json` and make it fit the character (`references/motion-spec.md`). Then `kineto motion <dir>`.
7. **Review, every animation:**
   - `kineto render <dir> <anim> --blocking`: key poses only, held. Judge timing here before the passes.
   - `kineto lint <dir>`: loop seams, pops, foot sliding, IK reach, frozen holds, lockstep, linear spacing.
   - `kineto budget <dir>`: which art tier's web budget it fits, and what is over.
   - `kineto render <dir> <anim>`: writes `review/<anim>-sheet.png`, `-arcs.png`, `-onion.png` and `.gif`. Look at them. Fix and repeat until it reads well.
   - Already have it polished on another character? `kineto retarget <from> <dir> [anim...]` copies it over, then review it the same way.
8. **Editor:** `kineto editor <dir>`, then open http://localhost:5310. With no `<dir>` it opens the examples. Show the user. They can tweak keys there, and Save writes `out/<name>.json`.
   - Layout: tools left (Pose V, Rotate R, Translate T, Scale S, Shear H; Shift constrains), tree + inspector right, Dopesheet | Graph | Tracks | Events below. Setup | Animate with Tab.
   - Setup edits the setup pose; Animate drags auto-key at the playhead (K keys the bone). Inspector edits constraints, slot colours, skins (tick several to combine) live.
   - Tracks is a Skeleton Viewer: several AnimationState tracks with mix, alpha, additive, reverse, speed, queue. View menu: bones, names, meshes, bounds, paths, clipping, points, IK, physics, onion, trails.
   - `.skel` files and JSON the doc model can't edit open view-only (badge). Examples live in `examples/<name>/`: `ronin` (biped: skins, aim IK, one-hand katana, combo, quickdraw, kneel-and-fall death; blade trails and fx in the example), `ember` (quadruped), `mothra` (flyer: wing meshes, staff, spell fx in the example), `gloop` (one image: body and arms in one weighted mesh, physics, clipping), `zephyr` (serpent: chain on the body's centerline, physics whiskers, loop-the-loop ring, path skin; storm fx in the example). Full character folders to copy from, and in the file picker; `?sample=<name>` opens one, `?example=<id>` opens a scripted example (Examples button). Scripted examples live in `editor/src/examples/`, one file per group.
9. **Ship:** `kineto ship <dir> <game-dir>`. See "In a game".

## Commands

| command | does |
|---|---|
| `info <dir\|json>` | bones, slots, constraints (ik, transform, path, slider, physics), skins, events, animations |
| `ingest <dir> [--no-align] [--skip a,b] [--follow part=lead,...]` | check, align, overlay, joint hints. Swaps (and `--follow` parts) move with their lead |
| `autorig <dir> [--force] [--name n]` | draft `rig.json` (bipeds). `--force` replaces an existing one |
| `rig <dir>` | `rig.json` + parts to the export. Keeps existing animations |
| `motion <dir> [anim...] [--force]` | compile motion specs. Skips animations edited in the editor unless `--force` |
| `pose <dir> <anim\|setup> <frame> <name> [--bones a,@role] [--force]` | save a pose (bones + swaps) to `poses.json`, e.g. after tweaking in the editor |
| `retarget <from> <to> [anim...] [--as name] [--mode world] [--scale n] [--map a=b,c=d] [--force]` | copy animations to another character. Bones match by name, then role |
| `render <dir> <anim\|setup> [--sheet] [--gif] [--onion] [--arcs b1,b2] [--mix from] [--blocking] [--once] [--skin name] [--step n] [--size px]` | review images (all four by default) |
| `lint <dir> [anim...] [--loop\|--once]` | motion checks. Exits 1 on errors |
| `budget <dir\|json> [--tier n]` | web cost (bones, vertices, clipping, pages, draw batches, physics) vs the art tier budgets. Exits 1 when over |
| `editor [dir\|json\|skel] [--port 5310]` | visual editor (default: the examples). A folder of characters (`art-source/anim`) gets a picker. Stops any running editor first |
| `ship <dir> <game-dir> [--binary] [--scale f]` | export + runtime + typed loader into the game (see "In a game"). `--binary`: 4.3 `.skel` instead of `.json` (about a third the size, faster to parse). `--scale 0.5`: skeleton and atlas pages at half size, for art drawn bigger than it shows |
| `install <game-dir> [--to src/kineto]` | runtime only |
| `link` | put `kineto` on your PATH (next to bun) |

Any Kineto JSON (3.8-4.3) with an `.atlas` next to it works too: pass the `.json` path (`--atlas` if the name differs).

## In a game

`kineto ship <char-dir> <game-dir>` does all of it. Re-run it after any change to the character.

| what | where |
|---|---|
| art source (parts, rig, motions, poses, review) | `<game>/art-source/anim/<name>/` |
| export (json or skel, atlas, pages) | `<game>/public/assets/anim/<name>/` |
| runtime: Kineto core, renderers, loader (copied, don't edit) | `<game>/src/kineto/` |
| typed loader: `characters.ts` (generated), `index.ts`, `phaser.ts` (Phaser games) | `<game>/src/anim/` |

Plain canvas:

```ts
import { loadActor } from './anim';
const hero = await loadActor('hero');    // play('wlak') won't compile
hero.x = 360; hero.y = 900; hero.play('walk');
// each frame: hero.update(dt); hero.draw(ctx);   flip = face left, queue() = play next
```

Phaser 4 or 3.60+ (WebGL):

```ts
import { kineto, preloadCharacter } from './anim/phaser';
// preload: preloadCharacter(this, 'hero');
const hero = kineto.add(this, 360, 900, 'hero');
hero.play('walk');                       // hero.state: setAnimation / addAnimation / setMix, events
```

Skins and layered tracks (same calls on both):

```ts
hero.skeleton.setSkin('pirate'); hero.skeleton.setupPoseSlots();   // outfit; any time, not per animation
// mix and match: const s = new Skin('look'); s.addSkin(data.findSkin('pirate')!); s.addSkin(data.findSkin('hat_red')!);
hero.state.setAnimation(0, 'run', true);
hero.state.setAnimation(1, 'aim', true); // higher track wins on the bones it keys: aim arms over the run legs
hero.state.setEmptyAnimation(1, 0.2);    // fade the layer out
```

Key only the bones a layer owns (arms for `aim`), or it overrides the lower track's legs too.

## Rules

- Characters face right. y is up. `-` IK bend = knees forward.
- Never ease every key. Read `motion-craft.md`.
- Don't call an animation done until `lint` is clean (or each warning is understood) and you've looked at its sheet, arcs and gif.
- Never write loader or playback code in a game, or edit `src/kineto` or `src/anim` there. Change the skill, then `ship`.
- Never hand-edit `out/*.json` keys. Change `motions/` or use the editor.
- Cleanup: stop the editor servers you started.

## Gotchas

- Swap parts (blink, mouth) are named `<slot>--<variant>.png`. Ingest moves each with its slot's part. Parts not in `reference.png`: `--skip` (fx), or `--follow snowball=arm_f` to move with a part.
- A bone's `x`/`y` follow its parent's direction: under an upright trunk, `x` is up. Use `wx`/`wy` to move on screen.
- An IK leg pulled straight can't reach its target, so the foot slides. Lower the hip or shorten the step (lint: `ik-reach`).
- A planted foot in an in-place cycle needs `[x, "linear"]`, or it speeds up and slows down (lint: `foot-slide`).
- `wave` periods must divide `frames`, or the loop pops (lint: `loop-seam`).
- Lint guesses loop vs one-shot from the name for files not made by `motion`. Force it with `--loop` or `--once`.
- Fx (glow, slash): a slot with `"hidden": true`, shown by a `swap` layer, faded with a `color` layer's alpha. It mixes out cleanly.
- Gaps at the hip when legs swing: `rig` pins leg tops under the torso for you. If it warns "cut straight across", the art has a flat cut there: ask for a curved fill (`art-request.md`, Joints).
- Feet tilting with the shin: give the foot its own bone parented to the foot target (`autorig` does this). A slanted leg can stand under the hip with `setup` on its target (`rig-spec.md`).
- Legs drawn straight leave IK no slack. Bend the knees a little in `rig.json`.
- Feet splayed in the art: `mirror` swaps the values, so each foot lands in the other's spot. Key each foot around its own spot.
- Physics is simulated in fixed steps, and renders pre-roll one loop, so frame 0 is already settled.
- `autorig` reads names from `references/body-plans.md` (`arm_f`, `thigh_b`, `tail`...). Unknown parts ride the nearest bone, and it says which. Bipeds only.
- `autorig` always sets knees to `-` (forward), and warns when a knee is drawn bent backwards.
- Without `reference.png`, `autorig` guesses the draw order from names. Check the setup render.
- `retarget` scales moves by height (`--scale` to override). `relative` keeps each rig's rest pose. `--mode world` points bones the source's way: use it when rest poses differ a lot.
- `retarget` drops mesh deform and draw order keys, and swaps for images the target lacks. It lists what it dropped.
- A retargeted animation counts as changed, so `motion` won't overwrite it without `--force`.
- Exports live in `public/`, not `src/`: the atlas names its PNG, and Vite renames files imported from `src/`.
- Character names are lowercase letters, digits or `_` (`ship` refuses others): they become a folder, a file and a code key.
- The plain canvas `Actor` shows faint seams between mesh triangles. Fine for a few characters; use Phaser/WebGL for crisp or many.
- In Phaser, the object is an `Extern`: Phaser yields its GL state, Kineto draws, Phaser rebinds. Keep it on a WebGL game. Canvas mode draws nothing.
- Runtime API (`Skeleton`, `AnimationState`, `Physics`...): world transforms live on `bone.appliedPose`. Skip `update()` for offscreen actors.

## Test

`bunx vitest run` in Klin's root (determinism, file round trip, on the examples).
