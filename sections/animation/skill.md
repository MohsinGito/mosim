---
name: mosim-animation
description: Load for any work on a game character or how it moves, 2D or 3D. Making a character, its painting or parts, rigging it (skeleton, joints, meshes, dangles), posing and animating it (moves, idles, attacks, timing, polish, moves from video), outfits and looks, sprite-sheet and glTF characters with their clips and clip events, putting a character in the game, and this game's own animation style and move recipes.
---

# Animation

Every character in the game lives in `.mosim/characters/<char>/` and shows in the Animation tab. There are two
kinds:

- **Rigged 2D** (most of this skill): a painting cut into parts, a skeleton that holds them, and moves that pose
  the skeleton. Files: `master.png` (the painting), `parts/`, `body.json`, `scene.json`, `moves/`.
- **Sprite sheet (2D) or glTF (3D)**: frames or a model made elsewhere, with clips and clip events in
  `character.json` (Sprite-sheet and 3D characters, near the end).

`craft.md` beside this skill is about good motion; `rigging.md` is the rig kit's plan format. This game's own
motion style, its move recipes and the user's latest decisions are at the end of this skill.

## Parts from the art agent

The art agent paints the parts: `mosim art new characters/<char>/parts --ref master.png …`, then
`mosim art start <id> --wait`. Name requests `characters/<char>/<what>` so they stay out of the Art tab.

What has worked best so far: all the parts (often 8–15) painted together on one sheet, laid out apart on a
transparent background at one shared scale, with the painting attached for the look. Painted together they match
in style and size, and the parts put back together become the character, so nothing has to match a painting pixel
for pixel. Cutting the painting itself (`mosim rig cut`, `rigging.md`) is still there for when it must stay exact.

- Joints that don't show: where a part tucks under its neighbour, its ink line stops and its plain colour carries
  on deep under that neighbour, with no rim, cap or cup; the part in front keeps its outline. The demo rigs' parts
  (`mosim anim demos`) show this well, and the art agent can look at them. Say which part goes under which, and
  that the hidden ends stay crisp (image models tend to fade them into a blur).
- Fewer seams: a leg with its foot or a wing with its fingers can be one part that bends over several bones.
- To put the sheet together, cut it into one PNG per part (the parts stand apart, so transparency splits them),
  then place each where it joins its parent, a point on the part onto a point on the parent, at the sheet's
  scale. The parts on one canvas in `rig/drawn/` go through `mosim rig compose` and `build`.
- Extra pictures the moves need (closed eyes, a fist) come the same way.

`mosim art use <id> --to .mosim/characters/<char>/parts` places them. `mosim anim assemble <char>` compares the
stack with the painting (red is missing, blue is spill). `mosim art redraw <id> "…"` sends fixes.

## The skeleton

`body.json` holds the skeleton:

```json
{
  "template": "humanoid", "canvas": [196, 300], "origin": [130, 299],
  "joints": [{ "name": "root", "at": [130, 299] },
             { "name": "hip", "at": [130, 198], "parent": "root", "limit": [-20, 20] }],
  "pieces": [{ "name": "head", "image": "parts/head.png", "joint": "head",
               "looks": { "shut": "parts/head--shut.png" } }]
}
```

- Joints: `name`, `parent`, `at` (the pivot, canvas pixels, y down), optional `limit`.
- Pieces: listed back to front, each on one joint; `looks` are swap pictures. A piece can bend over several joints
  (`mosim anim mesh <char> <piece> --bones a,b,c`).
- Things that should swing by themselves (hair, cloth, chains) can be `dangles`:
  `{ "name": "hair", "parent": "head", "points": [[x, y]…], "joints": 3, "preset": "hair" }`.
- A held thing can stick to a hand: `mosim anim follow <char> add …`, and moves turn it on and off.
- `mosim anim lint <char>` tries test poses and reports folds and reach problems.

The rig kit (`mosim rig …`) can help: `regions` and `cut` give rough part outlines to brief from, `build` makes
joints, bending meshes and foot handles from a plan (`rigging.md`).

## Moves

Plans come first. Before keying any move, write one plan per move the character needs: `moves/<name>.plan.md`,
the animator's timing sheet. It is the contract for the move: how you picture it frame by frame before you build
it, and what the user reads and changes; then key the move to it. When the move turns out different, change the
plan with it so the two agree. A professional sheet has the move's purpose in a line; fps, length and
whether it loops; the reference it was timed from and its numbers (`mosim rig inventory <demo> <move>`); then the
key frames in order (anticipation, extreme, impact, overshoot, settle, holds) with what each part does and how
much (degrees, a share of the character's height), how each gap plays (snap, ease, hold), which chains trail and
by how many frames, picture swaps, and beats (signal, fx, sound).

`moves/<name>.move.json`:

```json
{
  "name": "slash", "kind": "action", "fps": 30, "length": 40,
  "poses": [
    { "at": 0 },
    { "at": 6, "spacing": "smooth", "arm_r": { "rotate": -60 }, "chest": { "rotate": -14 } },
    { "at": 9, "spacing": "snap", "arm_r": { "rotate": 70 }, "chest": { "rotate": 20 } },
    { "at": 24, "spacing": "smooth" }
  ],
  "beats": [{ "at": 9, "signal": "hit" }]
}
```

- `kind`: `loop` (end meets start), `action`, `reaction`. An action starts and ends on the rest pose.
- A pose lists only what changes: any joint `rotate`, `x`, `y`, `scale`, `look`. Template bodies also take hand
  and foot goals (`"hand.r": { "to": [x, y], "in": "chest", "pin": true }`). Template feet stay planted by default;
  feet from `mosim rig build` are free until a pose pins them.
- `spacing` is how the gap into a pose plays: `snap`, `smooth`, `hold`, `linear`.
- `curves` add small extra motion on top (a late wrist, a shake): joint → `rotate`/`x`/`y` → `[[frame, change]…]`.
  `order: [{ "at": 6, "front": ["arm_r"] }, { "at": 20 }]` brings a part in front for a while. `colors` tint.
- `beats` fire things at a frame: `signal` (`hit`), `sound`, `fx`, `moment` (a Feel moment).

Tools: `mosim anim pose` (try a pose), `mosim show move:<char>/<move>` (poses, ghosts, arcs, or the extremes of a
move with few poses; `--frames A-B`, `--sheet`, `--silhouette`, `--xray`), `--graph` (each chain's turn over time,
one chart per chain; `--vs <char>/<move>` charts another below, `--pair 2=5` side by side), `mosim anim lag` (a
chain's follow-through as keys), `mosim anim lint` (sliding feet, pops, seams), `mosim rig film <char> <move>`
(every frame at 1:1 with gif), `mosim rig inventory <demo> <move>` (how much a reference in `~/.mosim/demos/`
moves, and on which frames).

## What earlier characters taught

Notes from agents who rigged a ram, a lizard, a ghost and a gargoyle here; each cost the user rounds of feedback.

- **Copy a reference's cut before its motion.** Open its parts first (one body, one mane, one face, whole legs?).
  Good keys can't save a cut that hides half a leg under the body or spreads a beard over three pieces.
- **Bones for what each part must do.** A body bone in the middle that carries everything, and a legs backbone
  (front and hind pair roots on it) so the body can move all legs as one. A thigh hangs from the body through a
  bone. A leg that bends in three places needs three bones, with its picture weighted along all of them so it
  bends along its length, not at one hinge. A test pose that bends every joint (`mosim anim pose`) shows bad
  weights and folding chains before any move; the weights themselves are in each piece's mesh in `body.json`
  (a bow's knot should ride the head alone; only its tassels swing).
- **Use the art agent's parts as drawn.** If a part is wrong, ask for a redraw of just that part; repainting it
  yourself dirtied every part. Whole closed limbs come back reliably; legs split into segments didn't. Show the
  user the stacked parts before building on them.
- **Read the reference's real keys** (`mosim rig inventory`, `--graph --vs`) instead of guessing timing. Turns copy
  1:1; distances scale by the art's height. A run reads as a run when it copies the reference's foot paths.
- **Legs:** lift feet a frame before a one-frame body snap, or the planted legs stretch and whip. Use one way per
  move (keyed legs, or feet on paths solved every frame), not a switch between them frame by frame. Feet lie flat
  on the ground only; in the air they tilt with the shin.
- **Follow-through:** free ends (tassels, a hood point, a tail tip) move because the body moved, a few frames late;
  parts attached to something ride it. A steady wave on a whole chain reads as a fan blowing. Try `mosim anim lag`
  and dangles before writing your own.
- **Props and draw order:** a prop drawn behind the body can't pass in front of it; plan the arm's path around the
  order, or bring the closed prop in front with `order`.
- **Look the way the user does:** `mosim show` is what the Animation tab plays. Put our strip beside the
  reference's, and keep check frames out of the character folder (they grew one to 180 MB).

## Demo characters

`~/.mosim/demos/` holds thousands of finished rigs from other games to study: how a body like yours is
built, how its moves are timed. `mosim anim demos` says where the card list is: a JSON-lines file, one
character per line with `id`, `game`, `looks` (written by an AI from its picture), `body`, `kind` (`playable`
has game moves, `illustration` is a posed artwork, `pet`), `parts` (from the skeleton), `moves` (plain word →
the real move names; many games call attacks `skill`, and many only `run`, never `walk`) and `picture`.
Search it with your own text search; `mosim anim demos <id>…` shows your picks on one picture sheet, and
`--add` copies them into the project to open and study (they never go in the game).

## Rig controls

Each control in `craft.md`'s Rig controls has its command (`add` / `remove`, each with `--help`):

- `mosim anim handle <char> add …`: a handle moves can pose (a gun to aim, a tail tip); `--live` lets the game aim it.
- `mosim anim follow <char> add|suggest …`: joints that copy another (pupils, wheels, a held prop).
- `mosim anim shape <char> add …`: shape keys on a meshed piece (a cheek puff, a blink squash).
- `mosim anim path …`: lines joints are laid along (a tread, a snake). `mosim anim point …`: named spots the game
  reads (muzzle, fx). `mosim anim hitbox …`: hit shapes traced from pieces. `mosim anim mask …`: a piece shown
  only inside a shape.
- `mosim anim dangles <char>` finds long thin pieces that should dangle; `mosim anim mix <char> <from> <to> <s>`
  sets how long one move blends into the next.
- `mosim anim body` and `mosim anim moves` print what the character has; `mosim anim library` lists ready moves
  that fit its template; `mosim anim skills` writes one move per row of a skill table.
- `mosim anim measure <char> <move> --vs ref:<demo>/<move>` and `mosim anim target --vs <demo>` put our numbers
  beside a reference's, read from its own keys;
  `mosim anim profile` shows or picks the genre's timing targets the lint reads.

## Parts from a scene plan

`mosim anim scene <char>` lists the pieces back to front with the user's comments. `mosim anim plan` checks the
piece plan and draws its guide, `mosim anim crops` makes a crop of the master per piece for the art agent, `mosim anim
place` puts the drawn pieces back and applies them to the rig, `mosim anim assemble` compares the stack with the
master, and `mosim anim lift <char> <piece>` turns a piece on its joint and paints red what's missing behind it.
`mosim anim style` measures the master's palette and outline; `mosim anim drift <image>` says how far a new
picture is from it. `mosim anim key` removes a flat background.

## From video

`mosim anim take <char> <move> <video>` imports a recording, `mosim anim keypoints` tracks it, and
`mosim anim track` blocks key poses from the track.

## More

- **More paintings:** when a move needs a view the painting doesn't have (side view, crouch), the art agent can
  paint one in the same style; `mosim anim master <char> add <name> <file> --note "…"`.
- **New look on an existing rig:** ask the art agent directly. Attach the new painting and the rig's parts
  (`parts/<piece>.png`, each already in its place on the full canvas) and say what you want: each part redrawn
  as the new character, same size and place, same file names. Put what comes back in `parts/`; Mosim keeps the
  Scene tab in step. No guide pictures or scripts needed. Where the new look's shape differs a lot (a cape that is
  now cables), tell the user that spot keeps the rig's outline, or give that part its own redraw or new joints.
- **Looks and outfits:** `mosim anim looks <char> hands|faces` and `mosim anim parts <char> --outfit <name>` make a
  guide for the art agent; `mosim anim cut` and `mosim anim outfit` bring the result back.
- **Scene tab:** the user moves and comments on parts there; `mosim anim scene <char>` lists open comments, then `mosim anim comment <char> <id> --done "what changed"`.
- **New character:** `mosim anim new <id>` starts one from a template; the painting comes first (the `mosim-art` skill's Characters part: request
  `characters/<char>/master`, `mosim art use … --to .mosim/characters/<char> --key`).

## Using in the game

The character's sources stay in `.mosim/characters/<id>/`; "Use in game" (or `mosim anim bake <char>`) writes the one
file the game plays, `<id>.rig.json`, in `src/characters/` the first time. The game may move it to any folder: Mosim finds
it by name and keeps it current when moves change. Edit moves in Mosim, not that file; Mosim leaves a copy changed in the
game alone and says so. The player comes with the content loader (`mosim content add`, or `mosim content update` for
an older copy): `import { characters } from "<loader>/characters"`, `await characters.load(["<id>"])`, then
`characters.add(scene, "<id>", x, y)` gives a container with `play(name, { loop, mix })`, `queue(name)`, `wear(outfits)`;
`signal` beats arrive on the scene as `mosim:signal`. It needs Phaser 4. A game on `@mosim/runtime` gets the file in
`.mosim/content/characters/` instead, and actors play it with `{ "type": "sprite", "character": "<id>", "clip": "idle" }`.
`mosim check` reports two characters with the same name and a character the game can't play.

## Sprite-sheet and 3D characters

`.mosim/characters/<id>/character.json` describes one: `id`, `dim` (`2d` sprite sheet, `3d` glTF, or `rig`), the
source file, `clips`, and notes. The sheet or model file stays in the game's asset folder. (A rigged character
can have one too; it only registers it.)

- **Clips:** each has `name`, `loop`, `speed` and `events`. Usual names are `idle`, `walk`, `run`, `attack`,
  `hit`, `die`, `celebrate`; code plays clips by name. A 2D clip is a range of the sheet's `frames`; a 3D clip
  comes from the model file, so a new one is exported there.
- **Events** fire Feel moments: `{ "frame": 12, "moment": "wren.step" }` for 2D, `{ "time": 0.4, "moment": "hit" }`
  for 3D. The moment plays its feel and sound, so footsteps and impacts stay data. A new moment needs a feel file
  and an audio event.
- **Using:** "Use in game" registers the character so actors reference it: a `sprite` (2D) or `mesh` (3D) node
  with `"character": "wren", "clip": "idle"`. Code switches clips through the node it grabbed by `bind`.
- **3D fixes:** scale and forward axis are set in `character.json` (`scale`, `forward`), so the model file stays
  as exported.

## For a task

Checklist items tagged `[animation]`: `mosim task requests animation`, `mosim task show <task> [<n>]` for context,
`mosim task tick <task> <n> --evidence "character:<id> art:<id> …"` when done; the user approves.
