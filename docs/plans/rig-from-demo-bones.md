# Rigs from a demo's bones: handoff

Status: findings and the first tool done (2026-12-08); experiments 06–08 next, not started · follows
`animation-agents.md` and experiments 01–04 · everything below is uncommitted on `main`

## Why

Agents rig and animate monsters at about 6/10 (experiments 01–03) and humanoids at 2/10 (experiment 04, "The
Drifter"). Opus 5.5 in Claude Code, Codex as the art agent, Mosim's full toolset. The question this session
answered: is the problem the rig, the art, or the motion the agent writes?

## What we found (all measured; pictures and clips listed under "Where things are")

1. **The demo heroes need far fewer bones than they have.** Edward (Epic Seven) has 220 bones: about 21 main
   skeleton, 14 helpers (kneecaps, toes, a second forearm bone, elbow helpers, two hip bones that squash), and
   about 185 for coat, collar, hair and face. Aki has 440: 35 main, 56 helpers, about 350 cloth, hair and face.
   Our Drifter had 33: 16 main, 0 helpers, 17 cloth. Of 937 demo humanoids with a run, the median has 135 bones.
2. **Edward's run is carried by about 23 bones.** Drifter repainted onto Edward's skeleton and given Edward's
   run, keeping only the bones each version has:
   - 21 main bones: runs well, but at the widest stride the back leg stretches far too long. Edward's legs
     lengthen as they swing toward the camera (thigh `scaleX` up to about +1.0), and two hip helpers (`bone8`,
     `bone9`) squash to balance that.
   - 21 + those 2 hip helpers (`drifter-lean23`): almost the same as all 220 bones. The only thing missing is
     the coat trailing behind.
3. **Edward's rest pose faces the viewer, like Drifter's.** His run looks side-on because the move swaps in 61
   alternate drawings (16 hand poses, side-view boots and knees), changes which arm and leg are in front, and
   stretches limbs. So the extra hand and foot drawings matter for humanoids; the bone count doesn't.
4. **Motion swap (experiment 05).** Copying the body motion between two different rigs, limb by limb by its
   direction on screen, matched within 1° both ways. Edward with our agent's run still read as a run; the old
   Drifter with Edward's run still looked broken (one stiff coat sheet, knees and elbows parting).
5. **Painting over the demo's rest pose lines everything up.** The art agent repainted Drifter over Edward's
   rest pose (as its edit target) and every part landed on its bone on the first try. Cut into Edward's pieces,
   with hidden parts filled from Edward's drawings recoloured, then the art agent repainted two sheets in place:
   arms and hands (40 drawings) and boots (20 drawings). The repainted drawings matched Edward's outlines at 0.77–0.87 overlap.
6. **The motion is the problem, not the rig.** Claude wrote a step-in punch on the new rig itself. It took 7
   passes. The rig never broke (no folding knees, no parting limbs); every failure was the motion: arm angles
   written relative to a leaning body (the punch pointed at the floor), punching with the arm that crosses the
   face, a fist that scooped up instead of travelling straight, a guard hand over the mouth, coat sway put on
   the collar and scarf bones. Claude's estimate: about 5/10, readable but stiff next to Edward's own skills.
   User's verdict: the problem is the animations, mostly humanoids and complex creatures.

## The strategy (user's decision)

For humanoids and complex creatures, start from the closest demo instead of a blank rig:

1. Find the demo closest in body (same kind, similar build). Other creatures with no close match go the
   regular way.
2. Take only the bones that move its body (about 20–25 for a humanoid, with any helper that balances a stretch).
3. Have the art agent paint the new character over the demo's rest pose.
4. Break that painting into parts, assemble them on those bones.
5. Use the demo's moves as the base (a straight copy for now: these are for testing and making Mosim better).
6. Add the character's own bones for hair, cloth and accessories, then tweak the rig and the moves.
7. A move the demo doesn't have comes from another demo with the same kind of body, copied limb by limb.

## What was built

- `mosim anim bones <demo>`: the bone tree, with how far each bone turns, moves and stretches over the demo's
  moves, and how many pieces hang on it.
- `mosim anim bones <demo> --keep a,b,… --to <char>`: a new character on just those bones (a dropped bone's
  children and pieces go to the nearest kept bone above; mesh weights merge the same way), scaled so the canvas is
  1536 px tall (at least 1024 wide), the demo's moves with only the kept bones' curves (x/y scaled),
  `pose.png` (the demo's rest pose at that size, to paint over) and the demo's pictures in `parts/` as
  placeholders. Body entries other than template, canvas, origin, joints, pieces and hitboxes (outfits, masks,
  dangles, points) are left out and listed.
- Code: `crates/engine/src/anim_bones.rs` (new), `crates/engine/src/lib.rs` (module),
  `crates/cli/src/anim.rs` (`Bones` command and `bones_cmd`).
- Guide: `sections/animation/skill.md`, new section "Starting from a demo's bones" (the steps above, short).
- Checked: `npm run lint` passes; `cargo nextest run -p mosim-engine -p mosim-cli` passes (484). Not run: the
  full `npm test` and typecheck (no TypeScript changed). No unit test for the tool yet. Tried on Edward with the
  23 bones above: the made character ran straight away.
- Known rough edges: `pose.png` includes the demo's ground shadow; turn ranges over 360° are shown raw; moves'
  `looks`, `colors` and `order` still name the demo's pieces (they work while the piece names stay the same).

Deliberately not built yet, until an experiment shows agents need them: "copy a move" between different rigs, and
the repaint sheet for the art agent (lay out the drawings a move needs, put the repainted ones back). Rough
versions exist as scripts (below).

## Next: experiments 06–08

One run each in a fresh project (`mosim init` + `mosim install`) under `.experiments/<nn>-<name>/run-1`; repeat a
run only if the result is unclear. Opus 5.5 coding agent, Codex art agent through `mosim art`, Mosim's background
app running for the project. Same rules as experiments 01–04 (no questions, work only in the game folder, write
`REPORT.md`). The agent gets the guide as it is now, no extra steps in the brief.

| # | character | tests | bar |
|---|---|---|---|
| 06 | The Drifter again, same brief as experiment 04 (idle, run, skill) | can a fresh agent do on its own what Claude did here | `04-humanoid/run-1/bones/run-compare.gif` (the 23-bone row) |
| 07 | a different humanoid with a different build (for example a girl with a skirt and a big sword), plus one move the closest demo doesn't have | picking the demo and bones on its own; a move copied from a different rig | the closest demo's own moves |
| 08 | a complex creature with a close demo (a four-legged beast or a winged boss) | the strategy beyond humanoids | that demo's own moves |

What to look at in each: which demo and bones it picked and why; whether the painting over `pose.png` lined
up; how it broke the painting into parts and made the extra drawings; what it wrote its own scripts for (those are
the next tools); the films next to the bar; how long it took. The user rates the motion.

## Where things are

- `.experiments/05-motion-swap/`: the motion swap (`compare.gif`, `strip.png`, `README.md`) and
  `scripts/`, the throwaway scripts from this session, as they ran (their paths point at this machine and a
  temporary folder; fix them before running again):
  - `swap.ts`: copy body motion between rigs by limb direction (the "copy a move" idea).
  - `dump.ts`, `draw.py`: bone positions per frame, bone pictures and bones-only GIFs.
  - `scale.py`: a demo's rig scaled 3× onto a 1024×1536 canvas.
  - `cut.py`: the new painting cut into the demo's pieces, hidden parts from its drawings recoloured.
  - `sheet.py`, `paste.py`: the repaint sheets for the art agent, and putting the results back.
  - `lean.py`, `lean23.py`: keep only some bones (what `mosim anim bones --keep` now does).
  - `punch.ts`, `probe.ts`: Claude's own punch, written as poses plus a small foot solver.
  - `build.mjs`: bundles a script with the runtime's rig code (`runtime/src/core/rig`) for node.
- `.experiments/04-humanoid/run-1/.mosim/characters/`:
  - `drifter`: experiment 04's agent result (2/10), untouched.
  - `drifter-e`: Drifter on all of Edward's bones, with the repainted pieces; its `punch` move is Claude's
    (canvas widened to 1400).
  - `drifter-lean`: 21 bones; `drifter-lean23`: 21 + the two hip helpers.
  - `demo-edward`, `demo-aki`: the demos.
- `.experiments/04-humanoid/run-1/bones/`: `edward-bones.png`, `aki-bones.png`, `drifter-bones.png` (main
  skeleton orange, helpers blue, the rest grey), their `*-run-bones.gif`, `run-compare.gif`/`.png` (Edward, old
  Drifter, 21, 23 and 220 bones), `punch-by-claude.gif`/`.png`.
- `.experiments/04-humanoid/run-1/.mosim/art/characters/drifter-e/`: the three art requests (master over
  Edward's pose, arms sheet, boots sheet) and what came back.

## Loose ends

- A Mosim background app (`mosim daemon --no-web`) was started for `04-humanoid/run-1` for the art agent and is
  still running (pid in `~/.mosim/daemon.json`). Stop it when done, or reuse it for experiment 06.
- Nothing from this session is committed.
