# Explainer videos (3D fact story → real game)

A Zack D. Films-style short: a true, slightly weird fact told in 3D with a calm voice and word captions, ~20 s, that
plays like a normal video. Then the story turns into real gameplay, ~11 s, then the end card. ~33 s total.

Examples: `games/pirates-path/tools/promotions/plans/seawater.story.json`, `eyepatch.story.json` (+ `.lines.json`).

## Rules that make it work

| Rule | Why |
|---|---|
| The fact is true and plays alone; no game, no pitch in the story | people skip anything that looks like an ad |
| Hedge theories: "one theory says" | facts get checked in comments |
| **The last AI action match-cuts to the same action in the game** (pirates board → game deck fight; lunge in the dark → night fight) | a loading screen or morph to an unrelated screen made no sense to the user |
| **The voice keeps telling the story over the game**: "Now… it's your turn." → raid → loot → forge it → hunt | a sudden "Raid real pirates!" pitch felt random |
| Game cuts follow the voice, one group per line, in story order | each line shows what it says |
| Fast story: voice 1.22x, pauses ≤ 0.25 s, AI cuts 1.15-1.5x | the user asked for it faster than real speed |
| Each video uses different game footage | the series shouldn't repeat |
| Captions on the story only, never on gameplay | skill rule |

## Steps

Run from the game folder. `S=<skill>/scripts`, `G=tools/promotions`.

1. **Write** `$G/plans/<job>.lines.json` (6 story lines + 3-4 game lines) and `$G/plans/<job>.story.json` (below).
2. **Voice:** `python3 $A/narrate.py <job> $G/plans/<job>.lines.json`. Prints each line's length and numbered
   words; use the numbers for `chunks`.
3. **Key frames:** `python3 $S/video/story_shots.py keys $G/plans/<job>.story.json`, then look at `<work>/<job>/keys.jpg`.
   Re-make one: `... keys <spec> <name>`.
4. **AI shots:** `python3 $S/video/story_shots.py shots $G/plans/<job>.story.json` (all at once, ~3-5 min), then look at
   `<work>/<job>/shots.jpg`. Re-roll one: `... shots <spec> <name>` (change `motion` first).
5. **Game frames:** find moments with `review.py frames <shot> <from> <to> <step> <jpg>`. A screen you haven't filmed yet:
   `node $S/film/explore.mjs <shot> "start; t 0.5 0.96 2500; s a"`, add the shot to the game, film it.
6. **Build:** `python3 $S/edit/explainer.py build $G/plans/<job>.story.json`. Writes `$G/plans/<job>.json` and caption PNGs,
   moves game cuts off recorder skips, prints the timeline, the game start and the end card time.
7. **Music:** `python3 $A/music_fit.py plan --plan $G/plans/<job>.json --out /tmp/m.json`, render 2 takes
   (`eleven.py music --plan /tmp/m.json --out <library>/music/<job>-1.wav`, `-2`), then
   `python3 $A/music_fit.py fit --plan $G/plans/<job>.json --story <take>`. A take whose hit lands too early
   (it warns): `--story <take> --game <another take with a late hit>`. Any take works as `--game`; its hit is found.
8. **Edit:** `node $S/edit/titles.mjs $G/plans/<job>.json --anim`, then
   `python3 $S/edit/edit.py $G/plans/<job>.json /tmp/cs/out/<job>.mp4 <library>/music/<job>-fit.wav`.
9. **Check:** `review.py video <mp4> 1 <jpg>` (story), a sheet of the game half, `qc.py <mp4> --platform reels`, and
   `python3 $S/edit/explainer.py check $G/plans/<job>.story.json <mp4>` (voice over the game part).

## Story spec

```json
{"job": "eyepatch",
 "story": [{"ai": "patch", "lines": ["01"], "key": "first-frame prompt", "motion": "Seedance prompt"},
           {"ai": "lift", "lines": ["02"], "key": "Same pirate as Image 1 ...", "keyRef": "patch", "motion": "..."},
           {"ai": "flip", "lines": ["06"], "keyFrom": "dark", "motion": "..."}],
 "game": [{"line": "07", "cuts": [{"shot": "road-port-town", "frame": 1125, "s": 0.9, "sfx": "whoosh", "in": "white"}]}],
 "chunks": {"01": [[0, "WHY DID PIRATES"], [3, "WEAR <em>EYE PATCHES</em>"]]}}
```

| Field | Meaning |
|---|---|
| `story[].ai` | name; the shot is `ai-<job>-<name>` |
| `story[].lines` | voice lines this cut carries; its length is their length + gaps |
| `out`, `speed` | override the length (s) or speed; default speed fills the cut from the take, 1.0-1.5x (`maxSpeed`) |
| `offset` | source frames to skip at the take's start |
| `key` | first-frame prompt; the Zack style is added (`style` at the top replaces it) |
| `keyRef` | a cut name (its key keeps the same character) or a game image path, or a list of them (`Image 1`, `Image 2` in order) |
| `keyFrom` | start this shot from another cut's key (two moves from one frame) |
| `motion` | Seedance prompt: shots with times, one move each, sounds; style, no text/music/speech are added |
| `seconds` | take length; default from the voice × 1.3, 4-12 s |
| `last` | `"<shot>@<frame>"`: the take ends on that game frame (a morph into the game) |
| `game[].line` | voice line on the group's first cut |
| `game[].cuts[]` | `shot`, `frame` (as in `review.py frames`), `s` seconds, then any cut field; `fixJumps: false` keeps the frame |
| `chunks` | caption chunks per line: `[first word index, html]`; `<em>` = accent colour |
| `lead`, `gap` | voice start inside a cut, gap after a line (0.1 s each) |
| `maxSpeed` | top AI speed for the whole story (default 1.5); 1.15 when the user wants to see what happens |
| `plan` | plan fields over the defaults below |

Defaults: `voLevel` 1.9, `voDuck` 0.12, `musicLevel` 0.75, game cut `sfxLevel` 0.25 (booms 0.22, reveals 0.3).
Mix that worked (shipwreck): sounds only on key game moments, `--game-gain 0.55`, `plan.voDuck` 0.22: game music
as loud as the story music, crossfading in over ~1 s from the moment the game shows (`--start` = the line where the game appears, e.g. "Now… it's your ship"; `--ease 1.0`). With game lines back to back the music is ducked most of the time: `voDuck` 0.4, `--game-gain` 0.7. Starting it on the first game cut from silence buried it under the first game line. Too much sfx → "music overpowers the narration"; game-gain 0.28 + voDuck 0.12 → "I can't hear the music".

## Writing it

- **Hook line:** a question people want answered: "What happens if you drink seawater?", "Why did pirates wear eye patches?"
- **Story:** 6 lines, each one picture: hook, twist, science close-up (medical 3D cutaway), stakes, the turn, the payoff.
- **Game lines:** "Now… it's your turn." / "Now your crew fights across thirteen wild islands…", then 2-3 features.
- **Key prompts:** describe the frame (who, where, light, camera). Medical cutaways (cells, organs, eye) sell the look.
- **Same character:** make the first key, every later one `keyRef` it and starts "Same pirate as Image 1 (same face ...)".
- **Motion prompts:** `Shot (0-2s): ... Shot (2-5s): ...`; end on the action the game cut picks up.

## Cost and time (seen)

| Item | Cost | Time |
|---|---|---|
| Key frame (GPT Image) | ~$0.04 | ~35 s, 4 at once |
| Seedance 720p 4-6 s | $0.93-1.39 | 2.5-4.5 min, all at once |
| Voice + Whisper, 10 lines | cents | ~1 min |
| Music take (ElevenLabs) | ~900 credits/min | ~1 min, 2 at once |
| One video | ~$6-8 | ~30 min |

## Traps

| Trap | Fix |
|---|---|
| Seedance "may contain real person" (on a key or on a frame from a take) | `story_shots` re-makes the key as a clear cartoon once; never feed a take's realistic face frame back in |
| Seedance "audio may be related to copyright" | `story_shots` retries (about 1 in 6 takes) |
| A take ends on a long black or still stretch | set `out` shorter, or `offset`; `qc.py` flags black > 0.5 s |
| Shots ingested into a library named after `/tmp/...` | run every script from the game folder (`game.py` reads the cwd) |
| Heavy real saves drop a frame every ~1 s | `explainer.py build` moves game cuts off them; keep game cuts ≤ 0.9 s there |
| End the story on a game thing, not just a game look | Vasa → cartoon loading ship → level-1 road made no sense; a true Kraken line, an AI kraken built on the game's art (`keyRef` the beast PNG), cut to its title card did |
| "I can't see what's happening" | `maxSpeed` 1.15, the hook shot at 1.0, `gap` 0.2 |
| ElevenLabs often puts the big hit early | `music_fit` finds the take's real hit (a section that stays loud) and warns; try the other take or `--game` |
| AI take sound ran on under the next cuts (sped-up picture, full-length sound) | `explainer.py` writes `ai/<shot>-cut`: the sound trimmed and sped like the picture. Hand-made plans: do the same |
| Game part with a sound on every cut felt like noise | sounds only on key moments (first cut, the big hit, the reveal); `sfxLevel: 0` elsewhere |
| Shell loops over `$LIST` run once in zsh | loop in `bash -c '...'` |
