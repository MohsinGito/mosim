# Music and sound

ElevenLabs lives in Klin's audio module (`$A`), details in `elevenlabs.md`.

## Music

1. Reuse a take: `<library>/music/*.wav` (`lib.py list` shows them). The game's notes name takes that worked.
2. New take: hand-write a 4-chunk `music_v2_5` plan timed to the cut (riser + impact 3 s, battle drive, lift,
   final hit + held chord on the end card); copy a saved plan from `<library>/music/`. The planner's own timing ignores
   the cut. Render 2-3 takes, save takes and plans in `<library>/music/`.
3. Match the game's theme (epic orchestra, hybrid trailer, lo-fi, chiptune...). Always instrumental.
4. `python3 $S/edit/beats.py <take.wav>`: tempo, beat grid, big hits. Use with `beats: true` in the plan.
5. Eleven Music is licensed for "indie games" only on self-serve plans: tell the user.

`mix.py` moves the music so its final hit lands on the end card (at most 0.4 s of silence first).
A cue plays at 0 s anyway: cut 0's `sfx`, else `openSfx` (default `impact`; `false` to skip).

## Sound cues

A cue name is a file without extension, looked up in `<library>/sfx/` (AI clip sound), then the shared kit, then the game's `audio` folder (`game.json`).

| Shared promo kit (`~/Movies/content-studio/sfx/`) | Use |
|---|---|
| `impact`, `bass-drop`, `hit-stop` | biggest hits, freezes, the hook |
| `whoosh`, `whip`, `swoosh-up` | transitions |
| `riser-1s`, `riser-2s`, `reverse-cymbal` | before a reveal: put the cue on the cut before, timed to end on the reveal |
| `glitch`, `pop`, `tape-stop` | glitch cuts, small pops, a stop before the end card |
| `record-scratch` | joke turns |

The game's own sounds (hits, loot, stings): `tools/promotions/notes.md`.

Need a sound that isn't here? Make it (`elevenlabs.md`) and add it to `sfx-kit.json` so it stays.

## Mix

- Music under, cues on top: `mix.py` plays music at 0.95 and cues at 0.6 (1.1 over the game's fallback `music`), then normalises to -14 LUFS.
- Not every cut needs a cue. Silence before a big hit makes it bigger.
