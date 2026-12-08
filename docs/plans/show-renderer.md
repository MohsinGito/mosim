# Show: one renderer for everything

Status: built (steps 1–8; the board's Show card waits on board cards, `board-cards.md` steps 3–5) · 2026-12-06 · decisions: `docs/reports/directions-recipes-renderer-decisions.md` · goes with `docs/plans/directions-recipes.md`

## Why

An agent can only make a hit feel good if it can see the hit. Today it can't. In Claw x Crown, the agent that
built Fights took still pictures of screens and never once looked at how a hit plays over time. It marked the
hit done with four of the feel guide's steps missing.

Mosim already makes pictures in many separate ways, each with its own command, its own code and its own
limits. None of them can show the game at an exact time.

| Today | What it shows | How it's made |
|---|---|---|
| `mosim ui shot` | one screen in one state | headless Chrome on the game's dev server (`releases/replay.rs`) |
| `mosim board shot` | one mockup on a board | Chrome's own `--screenshot` on a file (`board::chrome_shot`) |
| `mosim board grab` | the game at a Scenario, put on a board | the `ui shot` path with another URL |
| `mosim device shot` | a real phone or emulator | adb / simctl |
| `mosim anim render` | a character's move as a sheet of frames | a rig drawer in node, no browser (`anim_tool.rs`) |
| `mosim scenario check` | the game at a Scenario, compared with its approved look | a second headless helper (`headless.rs`) |

There are three browser helpers (`replay.rs`, `headless.rs`, `chrome_shot`) that do nearly the same job. Every
shot is taken after a fixed wait on the wall clock (1.5 to 3 s), so a flash that lasts two frames is never
caught. A feel moment can't be shown at all: `replay::step_url` answers "can't be staged" for `moment:`.

This plan makes one door, `mosim show`, backed by one helper. Agents use it first for anything they want to
see. The user sees the same pictures in Mosim. Every later improvement lands once.

Rules it follows: a tool that shows, never a check that judges. Delete before adding: the old commands and the
extra helpers go. Web games only. Test media is always muted.

## What an agent gets

One command. It takes the thing to show and, when wanted, a time.

```
mosim show ui:shop --state long --device iphone-se     one screen
mosim show actor:chest                                 one actor or scene, straight from its file
mosim show scenario:fight.win --at 2.4                 the real game, 2.4 s into a Scenario
mosim show moment:fight.hit                            a strip of frames across the moment
mosim show moment:fight.hit --from 0.3 --to 0.7 --frames 12
mosim show move:hero/slash                             a character's move, as frames
mosim show board:v0-3/pic-mx935n0d                     a mockup or picture on a board
mosim show clip:.mosim/reference/video/run.mp4 --from 42 --to 44
mosim show device:pixel-8                              a real phone
mosim show moment:fight.hit --beside clip:…run.mp4@42  the clip on top, the game under it, same times
mosim show scenario:fight.win --board v0-3             also puts the picture on that board
```

What comes back is always the same shape:

- **A picture file.** One frame, or a strip of frames in a row with the time printed under each.
- **The single frames**, so the agent can open one at full size.
- **Numbers read from the running game**, printed after the path and saved beside the picture:

```
.mosim/local/show/moment-fight.hit/strip.png · 12 frames · 0.00 to 1.10 s
played: sound 0.00 · particles "bloom" 0.00 · camera "punch" 0.00 · number 0.02 · particles "embers" 0.12
camera: moved 5 px at 0.00 s, back by 0.09 s
not measured: freeze (none played)
```

Only what was measured is printed. Anything else says "not measured"; nothing is guessed.

"Use it first" is taught in the skills as the easy way. It is not forced. When `show` can't show something, the
agent looks on its own, and that case is added to `show` later.

## What the user sees

- The pictures an agent makes with `show` are the same files Mosim draws. The Show card on a board
  (`docs/plans/board-cards.md`; on a recipe's board in `.mockups/design-tab/recipe.html`) is `show` strips: the
  reference clip on one side, the game on the other, played by one button.
- Play › a Scenario's **Moments** gets the same strip under the "Play the moment" button, so the user can step
  through a moment frame by frame without an agent.

## How it works

### One helper

A new module, `crates/engine/src/show/`, owns every picture.

- `capture.rs` + `capture.js`: the one browser helper. It takes a list of jobs: a page (a dev-server URL or a
  file), a device (size, pixel ratio, safe area), what to wait for, and which times to shoot. It is the merge
  of `replay::capture`, `headless::run` and `chrome_shot`, which are then deleted. `chrome.js` stays as the
  shared launch code.
- `target.rs`: turns what was asked (`ui:…`, `moment:…`, `clip:…`) into how to make it. Screens, actors and
  scenes reuse `replay::step_url`. Scenarios reuse the `?mosim=game&scenario=` URL. Moves call the rig drawer
  that `anim render` uses today. Clips call ffmpeg. Devices call the platform plugin.
- `strip.rs`: lays frames in a row with their times (the `png` crate is already in the engine).
- `numbers.rs`: what was read from the game while shooting.

Everything else that makes pictures calls this module: thumbnails (`thumbs.rs`), Reskin (`skins.rs`), the
Scenario play check (`scenarios.rs`), retention bots (`retention/bots.rs`) and boards (`board/mod.rs`).

### Exact time

The game runs on the browser's clock. Chrome can be told to hold that clock and move it forward by an exact
amount (`Emulation.setVirtualTimePolicy` over the same connection the helper already uses). So the helper:

1. Opens the game and lets time run until the Scenario is ready.
2. Moves time forward one frame (1/60 s), takes a picture, reads the numbers, and repeats.

Nothing in the game changes. This matters because feel layers are started with plain timers
(`runtime/src/phaser/feel.ts`, so a freeze can't freeze itself), and those follow the browser's clock too. The
same run gives the same frames every time, because Scenarios already seed the game's randomness
(`runtime/src/link/check.ts`).

**Step 1 result.** Chrome's held clock did not work: frames drew unevenly (9 of 30) and screenshots hung.
The game's own clock wasn't enough either (Claw x Crown times its effects with plain timers). What works is
the page's own clock: `show/clock.js` is put in the page before its code and holds timers, animation frames,
`performance.now()` and `Date.now()`; the helper steps it 1/60 s at a time, only once nothing is loading (the
game's server replies then land at the same game time). On Claw x Crown two runs of 12 frames were identical,
pixel for pixel. Claw x Crown plays its moments with its own code, so `show moment:` can't find them there;
it says so and points to `show scenario:<id> --from/--to`.

**This was the one unproven part, so it was step 1.** If Chrome's held clock doesn't drive the game's drawing
cleanly, the fallback is the game's own clock: Mosim can already pause, step and slow a running game over its
link (`core/link.ts`, `phaser/devlink.ts`, `three/loop.ts`). The feel timers would move onto that clock, and
the helper would step it.

### Showing a moment

A feel file names the Scenario that shows it (`"see": "fight.win"`). `show moment:fight.hit` plays that
Scenario, waits until the game plays the moment (the game already notes each moment by id,
`ContentStore.moment` → `trace.moment`), and starts the strip there. If the moment never plays in that
Scenario, `show` says so. A moment with no `"see"` is told it needs one; that is already what Mosim asks of
every moment.

### Numbers

Two small additions to the runtime, nothing in the game's own code:

- The feel player notes each layer as it starts: moment, layer type, label and time. Today only some camera
  effects, particle bursts and sounds are noted (`phaser/happened.ts`), and the feel file's own flash is not.
- While shooting, the helper reads the camera's position and zoom and the game's time scale at each frame.

From those it prints which layers played and when, how far the camera moved and for how long, and how long any
freeze lasted. An effect written in plain code (not a feel file) still shows in the pictures and in the camera
numbers; its layers are "not measured".

### Clips

Reference videos get a new small function in `crates/intake/src/media.rs`: frames between two times (the
existing ones only cut at scene changes or make whole-video sheets). `--beside` puts a clip's frames above the
game's frames at the same times.

## Files

```
.mosim/local/show/<what>/
  strip.png          the picture that was asked for (or frame.png for one frame)
  f000.png …         each frame at full size
  show.json          what was shown, the times, the device, the numbers
```

Local only (already git-ignored with the rest of `.mosim/local/`). `--board <key>` copies the picture into that
board's `media/` and adds it as an item, as `board grab` does now.

## What goes away

| Gone | Use instead |
|---|---|
| `mosim ui shot` | `mosim show ui:<screen>` |
| `mosim board shot` | `mosim show board:<board>/<item>` |
| `mosim board grab` | `mosim show scenario:<id> --board <board>` |
| `mosim device shot` | `mosim show device:<id>` |
| `mosim anim render` | `mosim show move:<character>/<move>` (its poses, frames, silhouette and x-ray options carry over) |
| `replay::capture*`, `headless::run`, `board::chrome_shot` | `show::capture` |

## What stays

- **`mosim scenario check` and `scenario approve`.** They compare a Scenario with its approved look; that is
  their own job. They use the one helper underneath. To just look at a Scenario, agents use `show`.
- **`mosim rig film` and `rig audit`.** These are rig-building tools (every frame at 1:1, close-ups that follow
  a part), not ways to look at the game.
- **Studio capture and recording, `mosim video look`.** They work on the open game window and on video edits.
  They can come through the same door later; nothing here blocks that.
- **Thumbnails, Reskin pictures, retention bots.** Same results, now through the one helper.

## Steps

Each step leaves Mosim working.

1. **Prove exact frames.** On Claw x Crown's `fight.hit`: hold the clock, step 1/60 s, shoot 12 frames, twice.
   Done when both runs give the same frames (measured with the pixel compare `scenarios.rs` already has) and a
   one-frame camera punch shows in exactly one frame. If it fails, switch to the fallback above before going
   on.
2. **One helper.** Build `show::capture`, move every caller onto it (`cli/tools.rs`, `board/mod.rs`,
   `board/read.rs`, `thumbs.rs`, `skins.rs`, `scenarios.rs`, `retention/bots.rs`), delete the three old helpers. No change
   anyone can see; the existing tests for thumbnails, the play check and boards still pass.
3. **`mosim show` for still pictures:** screens, actors, scenes, Scenarios, board items, devices. Remove
   `ui shot`, `board shot`, `board grab`, `device shot`. Update the skills that name them
   (`sections/test-skill.md`, `board-skill.md`, `mockup-skill.md`, `design/*.md`, `ui/skill.md`) and
   `sections/mosim-skill.md`.
4. **Time.** `--at`, `--from/--to`, `--frames`, the strip, and moments. This is the step that lets an agent see
   a hit.
5. **Moves.** `show move:` in front of the rig drawer; remove `anim render`; update `sections/animation/`.
6. **Clips and `--beside`.** The frames-between-two-times function, `show clip:`, and the two-row strip.
7. **Numbers.** The layer notes in the feel players (Phaser and Three), the camera reading, the printed lines
   and `show.json`.
8. **In the app.** A `show.render` RPC that returns the same files, and the strip under Play › Moments. The
   board's Show card uses the same RPC (`docs/plans/board-cards.md`, step 5).

Tests use a small fixture game and a fake agent CLI, never a paid one. Headless runs pass `--mute-audio`.

Order with recipes: steps 1 to 4 here come first, then the first three recipe steps (agents get recipes, and
the proof on Claw x Crown), then steps 5 to 8 here, then the recipe screens. See "Order with the renderer" in
`docs/plans/directions-recipes.md`.

## Open questions

- **The name.** `mosim show` reads well ("show me this") but `mosim task show` also exists. Alternative:
  `mosim see`, which matches the `"see"` field. My pick: `show`.
- **How many frames by default** for a moment. My pick: the whole moment at 12 frames, with `--frames` and
  `--from/--to` to zoom in.
- **Should `video look` and Studio captures move behind `show` in this plan** or later? My pick: later.
