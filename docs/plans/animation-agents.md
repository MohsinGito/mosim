# Animation an agent can do at the demo bar

Status: steps 1–5 built (2026-12-07); step 6, the test, run three times (2026-12-08, see "Test results") · 2026-12-07 · the bar: Claw X Crown `monster-3206` (boar) and `monster-3286` (bat);
later `monster-3641` and `monster-3643` · the test: Truffle Boarlet in `~/Desktop/Projects/Mohsin/rig-lab/` ·
the first try: `reports/Rig experiment - boarlet bend.gif`, `reports/Rig experiment - boarlet idle.gif`

## Why

A fresh agent (Opus 5.5 in Claude Code) should be able to rig and animate a new character up to the level of
the 3206 boar and the 3286 bat on its first run, without the user asking it again and again. Today it can't.
This plan makes the agent better at seeing and writing motion. It does not add any checks.

### What the demo rigs actually are

Measured from the rigs' own Spine files (`~/.mosim/demos/Claw X Crown/<id>/rig.json.gz`):

| | joints | pieces | pieces that bend | feet with IK | idle: keys / key frames | hit: key frames | run: key frames |
|---|---|---|---|---|---|---|---|
| 3206 boar | 31 | 15 | 13 (weighted) | 4 | 104 / 21 | 5 | 12 |
| 3286 bat | 65 | 11 | 9 (weighted) | 0 | 388 / 25 | 6 | 11 |
| 3641 beast | 167 | 50 | 48 | 8 | 421 / 17 | 8 | 9 |
| Boarlet (first try) | 16 | 11 | 0 | 0 | waves, every frame | none | none |

What makes them good:

- **Few key frames, many joints.** A hit is 5–6 key frames, a run is 11–12. Each key frame poses 22–55 joints.
  The work is in strong poses, not in lots of keys.
- **Long chains.** The bat has 65 joints but only 11 pieces: each wing, ear and tail is a chain of joints, and
  one bending picture covers each chain. The motion rolls down the chain, so each joint arrives a little later
  and moves a little further than the one before it.
- **Each joint keeps its own rhythm.** In the boar's idle the two ear joints are keyed on different frames
  (0, 5, 25, 40… against 0, 10, 30, 40…), with holds, snaps and an overshoot near the end. 91 of its 104 keys
  have their own ease curve.
- **Legs in two parts with planted feet.** The knees bend by themselves while the body bobs.

### Where our agent breaks today

Checked by running Mosim's own tools on the boarlet and the boar:

1. **The test moves could only be waves.** The boarlet's idle and bend came from the rig kit's plan
   (`rig/plan.json` → `moves.waves`, built by `rig/kit/build.py`). Waves give smooth, even swings: no holds,
   no snaps and no poses. That's what the gifs show. The move format can already do pose-to-pose motion, but
   that path wasn't used.
2. **The agent only sees blurred copies of the pro moves.** Importing a demo (`convert.ts`) samples every frame
   into straight-line keys (`thinKeys`): the boar's idle reads "100% linear, 330 keys a second". Mosim already
   has a reader that measures a pro move from its real keys (the boar's idle: "100% eased, 39 keys a second"),
   but `anim::references` only looks in `.mosim/reference/<source>/anim/spine/export/`, not in `~/.mosim/demos/`.
3. **The agent can't see small motion.** `mosim show move:` draws the poses, so a move that has only keys and no
   poses shows one still frame. `--sheet` gives 12 evenly spaced frames, but a 2° head turn or an ear flick looks
   the same in all 12 (checked on the boarlet idle). The agent can't feel timing from pictures. It reads charts
   well, and there is no chart.
4. **Every agent writes its own follow-through.** `craft.md` describes the trick (key the base of a chain and let
   each joint follow like a spring), but there is no command for it, so each agent scripts it from scratch or
   skips it.
5. **Small breaks:** `mosim rig inventory monster-3206` fails because demos sit in game folders
   (`~/.mosim/demos/Claw X Crown/monster-3206`). And bringing a built rig in writes a trimmed render over the
   original painting (`convert.ts` yields `master.png`; 1254×1254 became 1160×1153 in the lab), after which
   `rig compose` crashes on the size mismatch.

### What is already there (keep it, don't rebuild it)

The rig kit already builds two-joint legs with IK targets, chains, autochains and weighted meshes
(`rigging.md`). `mosim anim new --template quadruped|flyer|serpent` exists. Moves already have poses with
`snap / smooth / hold / linear / bezier` spacing, per-joint `offsets`, `feel.overlap`, and layers of per-joint
curve keys with their own frames (`keys.ts`: step, smooth, and slopes in and out). Dangles, `measure --vs`,
`target` and `demos --add` all exist too.

So the format and the rig are mostly fine. What's missing is three things: the agent seeing motion, learning
from pros' real keys, and a tool for follow-through. On the rig side, the first test was held to 10–15 joints on
purpose (see the six-ways report). The next test uses a full skeleton.

### What agents like Opus are good and bad at

- **Good:** reading charts and numbers, comparing two things side by side, mapping one body onto another
  ("this joint is an ear"), and writing a short list of strong poses.
- **Bad:** feeling timing from frames, and typing hundreds of numbers with natural unevenness. Typed keys come
  out as regular waves.

Each piece below plays to the first list and takes the second list off the agent's hands.

Rules this plan follows: tools and information, never checks or gates on the agent's work. Fix each thing in
the place it lives. Delete before adding. The demo rigs are for study only: an agent learns their timing and
structure, but their numbers never go into a game.

## What changes

### 1. The reference reader finds the demos

**Fix:** `anim::references` (`crates/engine/src/anim.rs`) also reads the demos folder, so `ref:<demo>/<move>`
works for any demo (`ref:monster-3206/idle_01`). Then `measure --vs`, `target --vs` and the new `--graph --vs`
all read the pro's real keys. The player, the bake and the move format stay untouched.

**Done when:** `mosim anim measure boarlet idle --vs ref:monster-3206/idle_01` prints the boar's real numbers
(mostly eased, about 39 keys a second) beside ours.

**Later, if wanted: imports keep their keys.** Importing a demo would then keep each joint's own keys instead of
samples. It needs a bezier curve key (`[frame, value, [x1, y1, x2, y2]]`, the numbers pose `spacing` already
takes): across the boar's game about 1 in 8–10 Spine curves can't be written with today's smooth keys. Nothing
in this plan needs it. `lag` writes a spring's turning points, which today's smooth keys already handle.

### 2. A motion graph

**New:** `mosim show move:<char>/<move> --graph`, plus `--vs <char>/<move>` to put a second move beside it.

- One small chart per chain (body, head, each ear, tail, each leg, each wing): angle over time, one line per
  joint in the chain, keys as dots. A hold shows as a flat line, a snap as a steep drop, an overshoot as a bump
  past the target, and lag down the chain as lines shifted later.
- With `--vs`, the reference's charts sit under ours, on the same time scale. With no pairs given, all of the
  reference's chains are shown, each numbered and coloured on an x-ray picture of the reference, so the agent
  can see which chain is the ear. With `--pair ear_l=3` (a chain number, or joint names) the paired charts sit
  side by side. Charts are never matched by names: in the boar's game about half the bones are just numbered
  (`bone24`) and the rest are Chinese words (`erduo` is ear, `weiba` is tail).
- It goes in `show/strip.rs`'s output folder like any other show picture, and `--board` puts it on a board too.

**Done when:** the boar's idle and the boarlet's idle drawn with `--graph --vs` look clearly different at a
glance (holds and snaps against even waves).

### 3. The strip picks the key moments

**Fix:** when a move has fewer than three poses, `show move:` picks the frames where the most motion turns
around (the extremes), not just pose 1. `--sheet` stays evenly spaced. One change in `show/mod.rs` `moves`.

**Done when:** `show move:boarlet_h2b/idle` shows the up and down extremes, not one still.

### 4. Follow-through as a command

**New:** `mosim anim lag <char> <move> <chain…> [--delay f] [--overshoot k] [--grow k]`.

- It reads how the chain's base joint moves in the move (from poses or keys). Then it runs the same spring the
  player uses for dangles down the chain, so each joint arrives later, moves a little further, overshoots and
  settles. A cap on bending keeps wings from curling.
- On a loop it warms the spring up first: it runs a few cycles and keeps the last one, so the end meets the
  start and the loop doesn't pop (the same way `rig-parts build --loop --lead-in` in `demos/parts-main` does it).
  An action starts from rest.
- It writes the result as **keys** in a layer named `lag:<chain>`, keeping only the turning points (a few keys
  per joint, not every frame), as smooth keys. The agent can then see the result in `--graph`, edit it, mute it
  or delete it.
- Same spring as dangles, so there's one physics in Mosim, not two. The difference: dangles move at play time,
  and lag writes keys a person can tweak.

**Done when:** keying only the boarlet's ear base and running `lag` gives an ear chart shaped like the pro's
(late tip, overshoot, settle) in `--graph --vs`, and the looped idle has no pop at the seam.

### 5. One way to write moves

**Remove:** the rig plan's `moves` (`waves`, `keys`, `colors` in `build.py`). `rig build` makes the skeleton,
pieces and meshes. Moves are always move files, written with poses, keys and `lag`, the same as any other
character. Breathing or a steady sway is a layer with a few keys, or a dangle.

This deletes the route that produced the even-wave idles, and the agent has one move format to learn. (Decided:
yes.) The plan's legs (`"ik": [thigh, shin]`) now become pinned foot handles after `build`, so planted feet come
from Mosim's own handles instead of baked wave keys.

### 6. Small fixes found along the way

- `rig inventory` (and anything else taking a demo id) finds demos inside game folders.
- Bringing a built rig in leaves the original painting alone: `convert.ts` stops writing `master.png` over one
  that already exists (the scene still uses it as its reference). It breaks `rig compose` today.
- `rig/kit/inventory.py` adds one line per group: its key frames and how much later each joint down its chain
  arrives. This is the text version of the graph, for a quick read.

### 7. The guides

Short edits only, following the "skills teach purpose and tools" rule:

- `sections/animation/craft.md` (Timing, Overlap): pro moves are a few strong poses on many joints, each chain
  lagging, each joint on its own beat. `--graph --vs` against a demo of the same body type shows the gap, and
  `lag` does the follow-through. Remove the "damped spring script" paragraph, since `lag` replaces it. One line:
  a chain gets `lag` or a dangle, not both, since physics adds on top of keyed motion and the swing doubles.
- `sections/animation/skill.md` (Moves, Tools): one line each for `--graph` and `lag`, and `ref:<demo>/<move>`
  in the measure line. The rig kit line that says `build` makes "a wave idle" loses those words (point 5).
- `sections/animation/rigging.md`: remove the Moves paragraph (point 5).
- `sections/mosim-skill.md`: no change (no tab or panel changes).

## Order

1. Small fixes: demo lookup in `inventory`, the painting left alone (point 6).
2. The reference reader finds the demos (point 1). Everything after this reads real keys.
3. Strip extremes and `--graph` / `--vs` (points 2–3).
4. `lag` (point 4).
5. Remove plan moves, and edit the guides (points 5 and 7).
6. The test.

`npm run lint && npm run typecheck && npm test` after each step. Automated tests use a fake agent CLI.

## The test

Rerun the boarlet in rig-lab with a fresh agent session (Opus 5.5, high effort), given only the painting, the
guides and this brief: "rig and animate this boar to the level of `monster-3206`: idle, run, hit". No
step-by-step instructions and no help partway through. We check:

- the skeleton (about 25–35 joints: legs in two parts with planted feet, two-joint ears, a tail chain, a body
  picture that bends)
- the boarlet's idle, run and hit next to the 3206 boar's, played on loop, judged by the user
- how many times we had to ask again (the goal is none)

Then do the same with a winged body against `monster-3286`. If both pass, the next step is 3641/3643. Those
need 50+ pieces cut from one painting, which is mostly art splitting work, so it gets its own plan.

## Test results

- **Truffle Boarlet ×3:** all three far better than the first boarlet, 18–34 min. The user: good progress, still
  short of the demo; run 1 most promising, run 2 had the best hit (it started in the recoil, hopped, overshot).
- **Three new characters not in the demos (pangolin, radish, anglerfish), four moves, each spelled out frame by
  frame:** the most success so far (the user), 17–30 min. All still move less than the demos.
- **One complex boss (Eclipse Moth Queen), short user-style ask:** 22 meshed pieces, 87 joints, five moves,
  18 min. The agent wrote its move plans last, not first.
- From this, the guide now says plans come first: one `moves/<name>.plan.md` per move, a frame-by-frame timing sheet
  that is the move's contract with the user, written before any keys.
- Every run worked around the same things: no step from a parts sheet to parts in place (sheets come back at another
  scale); the build drops swap looks and looks behave oddly in moves; foot pins don't ride with the body; move format
  details (unlisted joints hold, x/y follow the parent bone) not in the guide; canvas too small for big moves.

## Not in this plan

- **Spine 4.3 sliders and image sequences.** The 3206 and 3286 don't use them. Add them when a target does.
- **A library of motion phrases taken from demos.** The demos are for study only. The graph and `lag` let the
  agent learn from the demos and make its own motion instead.
- **Any check, score or gate on the agent's moves.** Measure, graph and lint stay information.
- **A new body-type system.** The templates and the rig kit already cover it.

## Built

- `--graph`: charts are scaled per chain, with the size printed top right; `--vs` takes a character in the project,
  so a demo comes in first with `mosim anim demos <id> --add`. Pairs take chain numbers or joint names.
- `lag`: `--delay` is a quarter swing in frames, so it also sets how fast the joint wobbles; an action that is still
  swinging at its end says so.
- Bringing a kit rig in uses the plan's canvas (the `skeleton` frame) and leaves `master.png` alone.

## Open

1. Is the test brief above the right bar, or should run, hit and die all be in the first test?
