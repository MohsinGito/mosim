# rig.json

One file per character, next to `parts/`. `kineto rig <dir>` turns it into `out/<name>.json/.atlas/.png`.
All points are canvas pixels, read off `review/parts-overlay.png` and `review/joints.json`.
Start from `kineto autorig <dir>`: it writes a draft of this file.

```json
{
  "name": "knight",
  "canvas": [1024, 1024],
  "origin": [512, 960],
  "scale": 1,
  "fps": 30,
  "bones": [
    { "name": "hip", "parent": "root", "at": [512, 700] },
    { "name": "torso", "parent": "hip", "at": [512, 690], "to": [512, 520] },
    { "name": "foot_f_target", "parent": "root", "at": [540, 950] }
  ],
  "slots": [
    { "part": "arm_b", "bone": "upperarm_b", "mesh": { "bones": ["upperarm_b", "forearm_b"] } },
    { "part": "torso", "bone": "torso", "mesh": true },
    { "part": "head", "bone": "head" }
  ],
  "swaps": [ { "slot": "eyes", "part": "eyes--closed" } ],
  "ik": [ { "bones": ["thigh_f", "shin_f"], "target": "foot_f_target", "bend": "-" } ],
  "physics": [ { "bone": "scarf_1", "rotate": 1, "inertia": 0.5, "strength": 120, "damping": 0.85 } ],
  "roles": { "hip": "hip", "leg_f": ["thigh_f", "shin_f"], "foot_f_target": "foot_f_target" }
}
```

## Fields

- `origin`: canvas point that becomes world 0,0. Put it on the ground between the feet.
- `scale`: world units per canvas px. Lower it to ship smaller than the art.
- `bones`: `root` is made for you at `origin`. `parent` defaults to `root`.
  - `at`: the pivot (joint). Use the overlap centroids in `joints.json`.
  - `to`: the tip. Gives the bone its length and direction. Leave out for points (targets, eyes).
  - `setup`: where the bone stands in the setup pose, if not where the art has it. Meshes stay bound to the art. Use it on a foot target to stand a slanted leg under the hip.
  - Order doesn't matter. A parent loop is an error.
- `slots`: back to front. One part each. Slot name = part name unless `name` is set.
  - no `mesh`: a flat image that turns with its bone.
  - `"mesh": true`: a mesh on its own bone. Lets keys bend and squash it (deform).
  - `"mesh": { "bones": [...] }`: weighted mesh. Bends smoothly across the listed bones (limbs, tails, bodies).
    - `detail`: 10 normal, 20 twice as dense.
    - `soft`: blend size at joints, px. Bigger = rounder bends. Default: about a quarter of the part's width.
    - `pin`: the end tucked under a body part drawn in front is glued to that part's bone (legs to `torso`), so it bends below the body edge and stays under it when the body leans or squashes. Automatic. `"pin": "<bone>"` picks another bone, `false` turns it off.
  - `"hidden": true`: starts empty. For fx (slash, glow): a `swap` layer shows it.
- `swaps`: other images a slot can switch to (blink, mouth shapes, hand poses).
  - Parts named `<slot>--<variant>.png` are added for you.
- `ik`: 1 or 2 bones, parent then child. `bend` `+` or `-` picks the side the joint folds to. Facing right with legs down: `-` = knees forward (`bendPositive: false` in the file). Flip it if a joint folds the wrong way.
- `physics`: secondary motion on one bone. Lists of bones need one entry each, softer toward the tip.
  - `rotate`, `x`, `y`, `scaleX`, `shearX`: how much of each it moves (0..1). Default: `rotate` 1.
  - `inertia` 0..1 how much it lags, `strength` spring pull, `damping` 0..1 per frame kept (lower stops sooner), `mass`, `gravity`, `wind`.
- `transform`, `paths`, `skins`, slot `clip` and `sequence`: tier 4, see below.
- `roles`: maps the standard names in `body-plans.md` to this rig's bones. Motion recipes read it.
- `events`: `{ "step": {}, "hit": { "int": 1 } }` names animations can fire.

## Tier 4

```json
"slots": [
  { "part": "window", "bone": "torso", "clip": { "end": "stars" } },
  { "part": "stars", "bone": "torso" },
  { "part": "muzzle", "bone": "gun", "sequence": { "setup": 0 } },
  { "name": "hat", "bone": "head" }
],
"transform": [ { "name": "mirror_arms", "source": "arm_f", "bones": ["arm_b"], "local": true, "map": { "rotate": { "rotate": { "scale": -1 } } } } ],
"paths": [ { "name": "rope_path", "points": [[300, 400], [360, 440], [480, 410]], "weights": ["rope_a", "rope_b"], "bones": ["rope_1", "rope_2", "rope_3"] } ],
"skins": { "pirate": { "bones": ["hat"] }, "knight": { "parts": { "torso": "armor" } } }
```

- `clip` on a slot: masks every slot from it up to `end` (later in the list). The mask is `part`'s outline (not drawn,
  not packed, kept to `points` corners, default 16) or a `polygon` of canvas points. `inverse` shows only what's outside.
  Clipping costs CPU per masked triangle: one small mask, few slots.
- `sequence` on a slot: a flipbook. Frames are `parts/<part>--1.png..n`, cropped to one shared box, packed as regions
  `<part>--1..n`, played by one region with a sequence. `setup` = frame shown at rest (0-based). Flat images only.
- `transform`: a bone copies values from `source` (4.3 properties).
  - `copy`: properties that drive themselves (`rotate`, `x`, `y`, `scaleX`, `scaleY`, `shearY`). Aim: `"copy": ["rotate"]`.
  - `map`: from -> to -> `{ scale, offset, max }`. Mirrored parts: rotate -> rotate `scale: -1`. Mechanical link:
    rotate -> x (a wheel drives a piston). `max` only applies with `"clamp": true`.
  - `offset` (added to the source), `mix` (number or per property), `local`, `additive`. x/y amounts are canvas px.
- `paths`: a path (slot named after it, on `bone`, default root) and a constraint moving `bones` (a chain) along it.
  - `points`: `[x, y]` anchors get smooth handles; `[x, y, inX, inY, outX, outY]` sets them. `closed`, `constantSpeed`.
  - `weights`: bones the points follow (animate these to bend the path). Without it the path rides `bone`.
  - `positionMode` `percent` (default) / `fixed`, `spacingMode` `length` (default) / `fixed` / `percent` / `proportional`,
    `rotateMode` `tangent` (default) / `chain` / `chainScale`, `position`, `spacing`, `rotation`, `mixRotate`, `mixX`, `mixY`.
    Fixed positions and length/fixed spacings are canvas px.
- `skins`: outfits. The `default` skin holds the shared parts; a skin overrides attachments by key.
  - Parts named `<key>--<skin>` join that skin (`torso--pirate`, `eyes--closed--pirate`). `parts` maps more by hand.
  - A slot with no `part` (e.g. `hat`) is empty in the default skin and filled by skins that have `hat--<skin>`.
  - `bones` and `constraints` listed in a skin only work while it's on.
  - Each outfit part gets its own mesh: deform keys made on the default part don't carry over.
- Sliders aren't built by `rig` (kept as-is when a file has them).

## Rules

- Re-running `rig` keeps the animations in `out/<name>.json`. Keys on bones, slots, constraints or attachments that are gone get dropped, with a warning. So do deform keys on meshes that were rebuilt.
- Every problem is listed at once. Fix them all, run again.
- Check with `kineto render <dir> setup` (or a bent pose) before animating.
