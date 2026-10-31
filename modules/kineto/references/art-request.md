# Art request for a rig-ready character

Send this through the game's art skill (`request.md` + `reference/`, art comes back in `in/`). Fill in the brackets.

## Size the request first

Ask for the least art that does the job. Pick the tier from the animation list and on-screen size, then list parts
from "Parts per animation". Never send the full template for a tier 0-1 job.

| tier | when | ask for | rig |
|---|---|---|---|
| 0 Prop | bob, pulse, spin, shake, pop-in, coin, pickup, UI | the one image you already have. No request | root + 1 bone, keys only |
| 1 Simple | blink, breathe, squash, wobble, slime, plant, flag | body + only the swaps named in the list | blob plan, 1 mesh, squash |
| 2 Cutout | walk, attack, hit at < ~200 px on screen | body plan "chibi" parts, one part per limb | 2-bone meshes, leg IK |
| 3 Full | hero or boss, run/jump/combo, > ~200 px | split limbs, hands, feet, held item, fx | IK, physics, swaps, fx slots |
| 4 Advanced | outfits, aiming while running, ropes, masks, flipbook fx | tier 3 + per-feature art below | skins, tracks, path, clipping, sequences |

Each tier has a web budget per character on screen (`tools/lib/web-budgets.json`). `kineto budget <dir>` checks it.

| tier | bones | slots | mesh verts | weighted verts | clipping | pages | draw batches | physics |
|---|---|---|---|---|---|---|---|---|
| 0 | 4 | 4 | 64 | 0 | 0 | 1 x 1024 | 1 | 0 |
| 1 | 8 | 10 | 300 | 150 | 0 | 1 x 1024 | 2 | 2 |
| 2 | 30 | 20 | 800 | 500 | 0 | 1 x 2048 | 3 | 4 |
| 3 | 60 | 40 | 2000 | 1200 | 0 | 1 x 2048 | 4 | 12 |
| 4 | 100 | 60 | 3000 | 2000 | 1 | 2 x 2048 | 6 | 20 |

A batch breaks at each blend mode or atlas page change in draw order: keep additive fx slots together.
Clipping is CPU heavy. Art drawn bigger than it shows: `kineto ship --scale`.

Joint rules (ball ends, painted hidden areas, no outline over joins) apply only to parts that rotate at a joint.
A tier 1 slime has none: skip that whole block.

## Parts per animation

Only add a row's parts if that animation is on the list.

| animation | needs |
|---|---|
| idle, breathe | nothing extra |
| blink | `eyes--closed` |
| talk, shout, eat | `mouth--open` (talk: + `mouth--o`, `mouth--e`) |
| hit, hurt | `eyes--hurt` (tier 3: `mouth--hurt`) |
| death, defeat | `eyes--x` or reuse `eyes--closed` |
| happy, victory | `eyes--happy` |
| walk, run | legs apart from the body (tier 2+) |
| attack (melee) | the weapon as its own part, `slash` fx |
| attack (ranged), aim | weapon part, `muzzle` fx (tier 4 flipbook: `muzzle--1..n`) |
| cast | `glow` fx, `hand_f--open` |
| grab, hold | `hand_f--fist` |
| jump, land | `dust` fx |
| outfits, gear swap (tier 4) | one set of parts per outfit, same canvas and joints: `<part>--<outfit>` |
| rope, tail, tentacle on a curve (tier 4) | one long part, no joints; the path bends it |
| masked reveal, portal, window (tier 4) | the mask shape as a plain filled part |

## Template

```md
# <Character> — animation parts
For: <where it shows, how big on screen>
Style: <one line, or "match reference/">

Deliver:
- reference.png — the whole character, assembled, <1024>x<1024>, transparent background.
- One PNG per part, SAME <1024>x<1024> canvas, each part drawn exactly where it sits in reference.png.
  Everything else transparent.

Pose (all files):
- 3/4 view facing right. Neutral standing pose.
- Arms and legs held a little away from the body. Nothing crossing in front of the face or torso.
- Elbows and knees slightly bent.

Joints (tier 2+, drop this block for tier 0-1):
- Each part continues 10-20% past the joint, with a round end that tucks under the part it joins.
  (Upper arm goes under the torso. Head's neck stub goes under the collar.)
- Paint the areas other parts cover. Nothing may be cut off where a part was hidden.
- Limb top ends: a ball joint. A full circle centred on the joint point, outline solid all round.
  It looks the same at any angle, so swinging never shows a corner. Give each centre and radius.
- Body edge over a ball joint: the fill stops on a curve inside the circle; side outlines end on it like a tangent.
- Body edge over a limb top: no outline there. The fill runs on past it and covers the cap,
  but stays inside the limb's outlines. Never paint fill over a limb's outline.
  Outline stays only where skin shows (the notch between the legs).
- Limbs smooth: no wrinkles or creases. The mesh bends them.
- Hands read as hands: mitten with a thumb, pointing forward. The shoulder end has no knob.
- Rest pose per limb: arms hang 20-30° out from the body. Legs under the hips.
- Joint points: <name each joint with x,y on the canvas>.

Parts:
- <list from the body plan below, file name — what it is>

Extras (same canvas, same place):
- eyes--closed.png, mouth--open.png, <hand_f--fist.png> — swaps for blinking, talking, grips.
- Effects as their own files: <slash.png, dust.png>.

Names: lowercase, `_f` front / `_b` back, `--variant` for swaps. No other text in names.
Return: PNGs, transparent background, no shadows baked under the feet.
```

## Why each rule

- Same canvas, in place: parts line up with no guessing. `kineto ingest` fixes small drift against reference.png.
- Limbs away from body: clean cut lines, no part hidden behind another.
- Round overlapping joints: no gaps or seams when the limb turns.
- Painted hidden areas: turning a part never shows a hole.
- Front/back copies: back limbs can be shaded darker and drawn behind.

- Closed, outlined caps; no body line over joins: the limb looks like part of the body, and a cap turned past the body edge still has a clean edge.
- Smooth limbs: wrinkles crumple when a mesh bends.
- Clear hand end: a swing reads only if you can tell hand from shoulder.

## Fix request (art came back and moves wrong)

1. Render a planted pose and a mid-stride frame: `kineto render <dir> walk --sheet --size 600`, same for `run`.
2. Make `reference/compare.png`: key art, current parts, walk frame, run frame, side by side, body crops.
3. Also attach the trimmed limb parts and the current `reference.png`.
4. In `request.md`, for each bad part: what is wrong now (one line), then what to draw.
   Give joint x,y from `rig.json` so the new part fits the rig.
5. Ask for only the bad parts, plus a rebuilt `reference.png`.

## Parts by body plan

- Biped chibi: head, eyes, eyes--closed, mouth, mouth--open, torso, arm_f, arm_b, leg_f, leg_b. Hands and feet stay on their limbs.
- Biped normal: head, eyes, eyes--closed, mouth, torso, upperarm_f/b, forearm_f/b, hand_f/b, thigh_f/b, shin_f/b, foot_f/b. Plus a held item as its own part.
- Quadruped: body (head end to tail root, one piece), head, jaw, leg_fl, leg_fr, leg_bl, leg_br, tail, ear_l, ear_r, eyes, eyes--closed.
- Flyer: the body plan above, plus wing_f, wing_b (spread), wing_f--folded.
- Blob: body (one piece, flat bottom), eyes, eyes--closed, mouth, mouth--open. Optional arms as small stubs.
- Serpent: body (long, gently curved, one piece), head, jaw, eyes.
- Prop/effect: the prop, plus frames as `fx--1.png`, `fx--2.png`... on the same canvas.

## Image generators

- Ask for reference.png first. Then ask for each part as an edit of reference.png: "keep only the <part>, erase everything else to transparent, paint the hidden areas of the <part>, keep its exact size and position".
- Expect a few pixels of drift. `kineto ingest` aligns parts to reference.png and writes the fixed files back (originals in `parts/.original/`).
- Swaps (`--` names) aren't in reference.png, so they're never aligned. Make them as edits of the matching part.
