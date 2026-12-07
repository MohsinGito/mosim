# Handoff: agents that rig and animate at the demo bar

2026-12-08. For the next agent picking this up. The user is not technical: answer in 1–3 plain lines.

## Goal

A fresh agent (Opus 5.5 in Claude Code, Codex as Mosim's art agent) makes a **new** character, rigs it and animates
it near Claw X Crown `monster-3206` (boar, 15 pieces, 31 joints) and `monster-3286` (bat, 11 pieces, 65 joints) with
no help. Later `monster-3641` / `3643` (50+ pieces). Demos live in `~/.mosim/demos/<game>/<id>/` (`rig.json.gz` is
the real Spine file; card list `~/.mosim/demos/cards.jsonl`). Copying a demo's rig or motion is out: characters are new.

## What we learned (measured, not guessed)

- **The pro boar's quality is construction + acting, not art.** Its atlas is tiny. Eyes, snout, tusks, hair are
  separate pieces on a plain body blob; 13 weighted meshes; legs with IK; ears and tail are 2-bone chains.
  Its idle: body/legs/tail are simple waves (≈1°), the acting is in the head and ears (uneven flicks up to ~33°,
  tip lags base, holds). ~100 keys, almost all eased.
- **First boarlet failed for two reasons:** pieces cut from the painting (ghost outlines, belly gap) and the rig
  kit's wave moves (every part the same slow sine). The art agent's own parts sheet was good; the lab threw it away
  because it scored "matches the painting pixel for pixel".
- **Mosim's engine is at Spine Pro parity** (meshes, weights, IK, transform/path/physics constraints = handles,
  follows, paths, dangles; clipping, events, tints, skins, mixing, layers). Missing only Spine 4.3 sliders and image
  sequences; neither is used by 3206/3286. More features won't fix quality; tools around the agent do.
- **Agents read charts and stills well, can't feel timing, and type regular waves.** So: give them graphs and a
  follow-through tool, not rules.
- Checked facts used in the plan: in Claw X Crown, 51% of bones are numbered (`bone24`) and the rest pinyin
  (`erduo` = ear), so never pair by names; ~1 in 8 Spine curves have handles not at thirds (needs real beziers if
  imports ever keep keys); a spring baked to keys needs warm-up cycles or loops pop (rig-c does the same, `--lead-in`).

## What was built

Plan: `docs/plans/animation-agents.md` (steps 1–5 built, uncommitted in the working tree at handoff):
`mosim show move:<c>/<m> --graph [--vs <c>/<m>] [--pair …]` (one chart per chain, numbered on a picture), the
strip picks extremes, `mosim anim lag` (follow-through as keys, loops meet), the rig plan's wave moves removed,
demo lookup fixes, guide edits. Known leftovers: `mosim rig --help` still says "build joints and wave moves";
demos added with `mosim anim demos <id> --add` still import as dense linear keys (`measure` says "linear 100%"),
while the older reference reader (`.mosim/reference/…`) reads real keys; graph charts each scale to their own
height, so a 1° wiggle looks as big as a 33° flick (the number in the corner is the truth).

Older reports for background: `reports/` (six ways to split a character, See-through and rig-c, AI layering).

## Experiments (done, concluded 2026-12-08)

- **Truffle Boarlet ×3, idle/run/hit vs `monster-3206`): all far better than the first boarlet,
  18–34 min. User: good progress, still short of the demo; run 1 most promising (its hit bland), run 2 the best hit.
- **New characters** (pangolin vs 3206, radish vs 3229, anglerfish vs 3244; not in the demos; idle/run/attack/hit,
  every move written out frame by frame in the job, timed from the demos): **the most success so far** (user),
  17–30 min. All three still move less than the demos (smaller swings, less travel).
- **Complex boss** (Eclipse Moth Queen, a boss as complex as 3641 without naming it; short user-style ask;
  idle/run/attack/skill/hit): 22 meshed pieces, 87 joints, 19 chains, 18 min. It wrote its move plans after the
  moves, so plan-first wasn't tested; the 3641-class bosses have ~50 pieces and 160–220 bones.

What came of them: **plans first.** The guide (`sections/animation/skill.md` → Moves, and a line in
`sections/mosim-skill.md`) now says: before keying any move, write one `moves/<name>.plan.md` per move, the
animator's timing sheet (purpose, fps/length/loop, the reference's numbers, key frames with how much each part moves,
spacing, trailing chains, swaps, beats). It is the move's contract with the user; the agent keys the move to it and
keeps the two in step. It is information, never a check that compares the move to the plan.

What every run worked around (fix at the cause, smallest change, ask before a new system):

1. Parts sheet → parts in place (all runs): no step for it; sheets come back at another scale (0.5–0.8×, small parts
   2–3× off); `rig fit` sizes wrong. Every run wrote split + placement scripts. A "sheet → parts" step is a new system:
   ask the user first.
2. Swap looks (all runs): `rig build` drops them; a look keyed in a pose was ignored (move-level `looks` worked);
   `null` hides the piece instead of restoring it; a look on a meshed piece doesn't follow the mesh.
3. Move format (most runs): joints not listed in a pose keep their last value; a joint's x/y follow its parent bone;
   one pose's spacing applies to all its joints, so agents wrote dense per-frame keys from scripts. Missing from the
   guide at least.
4. Feet (2 runs): foot pins stay on the ground spot and don't ride with `root`; moving the body stretches the legs.
5. Canvas (all runs): films are clipped to the master's canvas; padding later breaks meshes and the plan.
6. One-offs: the build cuts two-shape pieces and hidden pixels; the cut leaves thin strands; the app rewrites rig
   files right after a build (films miss pieces); tints only darken (no glow); lint lockstep/loop-seam notes that
   didn't match the frames.

## Next

1. Fix the workarounds above at their cause, one at a time, starting with 2 and 3 (they break things and cost every
   run time); ask the user before 1 (a new system).
2. Then the next experiment, with plans first, against the bat `monster-3286` and a 3641-class boss.

## How the user wants this run

- Tools and information for agents, never checks, gates or rules on their work; no name matching; smallest change.
- The user is the reviewer of motion (side-by-sides), not a second agent. Experiments in `.experiments/<nn-name>/run-N`.
- Helper subagents use Sonnet; experiment runs standing in for Mosim's agent use Opus.
- Headless tests stay light and muted; never test with a real paid agent CLI in automated tests.
- To film a demo for comparison: copy its `character/` folder into a scratch project's `.mosim/characters/` and run
  `mosim rig film <id> <move>` there.
