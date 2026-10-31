# Plan file

`tools/promotions/plans/<job>.json` (in the game). Frames are at 60 fps. Every field but `name` and `cuts` is optional.

## Plan

| Field | Meaning |
|---|---|
| `name` | job id; titles go to `<library>/titles/<name>/` |
| `cuts` | the cuts, in order (below) |
| `versions` | cutdowns: `{"15s": [0, 1, 4, 9, 16], "6s": [1, 9]}` (cut indices); `edit.py --version 15s` |
| `grade` | `none` (default), `pop` (more contrast and colour + soft vignette), `warm`, `cool` |
| `musicLevel` | music volume, `1` = default, `0.8` = 20% quieter |
| `musicShift` | seconds to skip into the track; set it when the track is hand-cut and its final hit isn't on the end card |
| `beats` | `true`: each cut is stretched or trimmed (max a quarter) so the next cut lands on a music beat |
| `titles` | `{id: ["LINE ONE", "<em>GOLD</em> LINE"]}` (max 3 lines), or `{id: {lines, anim, html, css}}` for your own design |
| `titleAnim` | `slam` (default), `pop`, `rise`, `stamp`, `wipe`, or any `@keyframes` name from `css` |
| `titleMs` | title animation length, default 500 |
| `css` | extra CSS for titles and end card (new styles, new `@keyframes`) |
| `presets` | your own cut presets for this plan, on top of `scripts/edit/presets.json` |
| `openSfx` | cue at 0 s when cut 0 has none, default `impact`; `false` = none |
| `voLevel`, `voDuck` | voice level (default 1.6) and music level under it (default 0.4; 0.22 = clear voice). The dip eases in 0.3 s before a line and out 0.6 s after; close lines share one dip |
| `endCard` | `true` (default) |
| `endSeconds` | end card length, default 2.6 |
| `endButton` | button text, default the game's `endButton` (`PLAY FREE`); `""` hides it (store versions) |
| `endTag` | line under the button |
| `endHtml` | your own end card HTML; `{logo}` = the logo's src |
| `endBackground` | `{shot, at, offset}`: blurred frame behind the end card |
| `endSfx` | sound on the end card, default the game's `endSfx` |
| `stills` | screenshots: `{name, shot, at, offset, title?}` |

## Cut

| Field | Meaning |
|---|---|
| `preset` | a name or a list from `presets.json` / plan `presets`; the cut's own fields win |
| `shot` | library shot id |
| `at` | anchor: `start` (the action), an event (`died`), or event:detail (`ability:<id>`); `#2` = the 2nd one (`died#3`). Events come from the game's adapter |
| `offset` | frames from the anchor (negative = before) |
| `frames` | source frames to use |
| `speed` | whole-cut speed, `0.5` = half speed |
| `ramp` | `{at, frames, speed}`: a slow (or fast) stretch inside the cut; `at` and `frames` in source frames from the cut start |
| `freeze` | `{at, frames}`: hit-stop, holds the frame at `at` (video frames from the cut start) for `frames` |
| `push` | slow push-in amount, default 0.04 (0.1 = strong) |
| `focus` | push-in target height, 0 top to 1 bottom, default 0.4 |
| `shake` | `true` (16 px) or pixels; decays in ~0.3 s |
| `shakeAt` | video frame of the shake, default 0 |
| `punch` | `{at, amount}`: quick zoom kick that settles, e.g. `{"at": 40, "amount": 0.06}` |
| `letterbox` | black bars, fraction of the height each, e.g. `0.09` |
| `vf` | any ffmpeg filter (string or list), after the grade: `"hue=s=0"`, `"gblur=sigma=6:enable='lt(t,0.2)'"` |
| `overlay` | `{file, at, frames, x, y}` or a list: a PNG, a folder of `0000.png` frames, or a video (alpha `.mov`); `at` in video frames |
| `flash` | white flash in |
| `glitch` | RGB split on the first 0.12 s |
| `in` | transition from the cut before: `whip`, `zoom`, `blur`, `white`, `black`, `pixel`, `slide`, `circle`, or any ffmpeg xfade name |
| `inFrames` | transition length, default 8 |
| `sfx` | sound at the cut's start, by name, no extension (`sound.md`) |
| `sfxLevel` | that sound's level, `1` = default |
| `vo` | voice lines: `"name"` or `[["name", seconds into the cut], ...]`; music dips under each |
| `title` | a `titles` id shown over the cut |
| `duck` | music level under this cut, e.g. `0.2`, so a voice in its `sfx` is heard |
| `music` | `true`: the music starts with this cut; cuts before it play on their own sound (an AI hook's dialogue) |

Cut length in the video = `frames` / `speed`, plus ramp stretch, plus freeze. A transition overlaps the cut before by `inFrames`.

## Example cuts

A Pirate's Path boss dies, with a preset and with every field spelled out (the same cut):

```json
{"preset": "big-hit", "shot": "boss-worlds-end", "at": "died"}
{"shot": "boss-worlds-end", "at": "died", "offset": -20, "frames": 50,
 "ramp": {"at": 14, "frames": 16, "speed": 0.3}, "freeze": {"at": 40, "frames": 8},
 "shake": 18, "shakeAt": 48, "punch": {"at": 40, "amount": 0.06}, "sfx": "impact"}
```

Presets stack and bend: `{"preset": ["scene-change", "power"], "shot": "hunt-hydra", "at": "ability:thunderbreath", "frames": 90}`.

## Presets and your own

`scripts/edit/presets.json` holds the presets (`_use` says what each is for). They are starting points, not rules.
When a cut needs something they don't do, use `vf`, `overlay`, `css`, `html` or `endHtml`; a look you'll reuse goes
into the plan's `presets` or `presets.json`. A new kind of effect can go into `fx.py` as a new field.
