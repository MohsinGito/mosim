---
name: audio
description: Generates game audio with ElevenLabs. Covers gameplay SFX (hits, shots, footsteps, pickups, explosions, abilities, with variants), UI sounds (taps, confirms, errors, purchases, rewards), music (menu and gameplay loops, boss themes, victory/defeat stingers), ambience loops, and character voice/barks. It writes the prompt, generates takes, trims, levels and makes loops seamless, then builds an audition page so a human can pick by ear. Use whenever the user wants a sound, SFX, sound effect, UI sound, jingle, stinger, music track, soundtrack, theme, loop, ambience, voice line, bark or narration made or replaced for a game, asks to "add sound/audio/music" to a game, or mentions ElevenLabs.
---

# Game audio via ElevenLabs

Klin's audio module. Stdlib Python 3.9+, no installs. Paths are relative to this folder:
- `scripts/eleven.py` calls the API.
- `scripts/process.py` measures and finishes WAVs.
- `scripts/audition.py` builds the pick-by-ear page.
- `scripts/kit.py`, `narrate.py`, `music_fit.py`, `openai_tts.py`: Studio's shared SFX kit, narration and music fit.

Key: `$ELEVENLABS_API_KEY`, else Klin's `.env` (set it in Klin's Setup).
The game's audio folder is `$KLIN_AUDIO` (klin.json `audio.dir`).

## 1. Pick the reference, read it, then write prompts

| The request is for... | Read |
|---|---|
| gameplay SFX: combat, impacts, movement, pickups, explosions, abilities, physics | `references/sfx-gameplay.md` |
| UI sounds: taps, toggles, confirm/cancel, errors, purchases, rewards, notifications | `references/sfx-ui.md` |
| music: menu/gameplay/boss loops, stingers, jingles, victory/defeat | `references/music.md` |
| ambience: biome beds, weather, crowds, room tone, anything that loops under play | `references/ambience.md` |
| voice: barks, announcer, narrator, character lines | `references/voice.md` |
| endpoints, params, costs, formats, errors, key scopes | `references/api.md` |
| putting it into a game: formats, sizes, levels, variants, loops, credits | `references/game-integration.md` |

Read `game-integration.md` before putting anything into the game.

## 2. Check the key (free)

```bash
python3 scripts/eleven.py check
```

No key? Ask the user. Voice work needs a key with `text_to_speech` (+ `voices_read`).

## 3. Generate takes as lossless WAV, several per sound

```bash
W=/tmp/sfx-work
python3 scripts/eleven.py sfx --prompt "single gold coin pickup, bright metallic chime, cartoon mobile game, clean close-up, no reverb" --seconds 0.6 --count 4 --out $W/coin.wav
python3 scripts/eleven.py sfx --prompt "gentle ocean waves lapping against a wooden ship hull, distant gulls, calm ambience" --seconds 6 --loop --out $W/waves.wav
python3 scripts/eleven.py music-plan --prompt "victory stinger for a cartoon pirate mobile game, brass fanfare and accordion, triumphant, ends on a held chord, no vocals" --ms 6000 --model music_v2_5 --instrumental --out $W/win-plan.json
python3 scripts/eleven.py music --plan $W/win-plan.json --out $W/win.wav
```

- For a whole sound list, use `eleven.py batch manifest.json --out-dir $W`. The shape is
  `{"defaults": {...}, "assets": [{"name", "kind": "sfx|music|tts", "prompt", "seconds", "loop",
  "count", "influence"}]}`. It skips files that already exist, so a failed run can be re-run.
- `--count N` writes `name-1 … name-N`.
- Existing files are skipped unless you pass `--force`.
- `music-plan` is free. Read and edit the plan JSON before rendering it, because rendering costs
  credits.
- `music --plan` picks the model from the plan's shape: `chunks` goes to v2/v2.5, `sections` to v1.
- **Eleven Music is licensed for "Indie Games" only** on self-serve plans: under $500k revenue,
  from a developer with under $1M a year. Flag this to the user before music goes into a monetized
  game (`references/api.md`, Licensing). SFX have no such limit.

## 4. Measure, since you can't listen

```bash
python3 scripts/process.py info $W/*.wav
```

Discard any take flagged `near-silent` or `clipped`. Both happen with real API output.

## 5. Finish

```bash
python3 scripts/process.py oneshot $W/coin-1.wav $W/coin-1.final.wav --rms -18
python3 scripts/process.py loop $W/waves.wav $W/waves.final.wav --xfade 0 --mono --rms -24
python3 scripts/process.py encode $W/coin-1.final.wav out/coin-1.mp3 --kbps 48 --rate 32000 --mono
```

- `oneshot`: mono, trims silence (thresholds relative to the peak), peak −1 dBFS, fades in
  3 ms and out 30 ms. `--rms` matches loudness across a set.
- `loop`: use `--xfade 0` for API `--loop` output, which is already seamless; a crossfade made the
  seam worse when tested. Music renders don't loop on their own: use `--xfade 1.0`, which took a
  seam from 15.1x to 0.9x.
- `encode` needs ffmpeg (`brew install ffmpeg`). Without it, ship the API's own mp3, or ask.

## 6. A human picks by ear

```bash
python3 scripts/audition.py $W && open $W/audition.html
```

The page shows takes grouped by name, with a player and peak/RMS/warnings for each. "Copy picks"
puts the chosen takes on the clipboard as JSON. Don't call a sound done on metrics alone: tell the
user which takes passed the checks and ask them to audition.

## Gotchas

- `pcm_*` output is **16-bit interleaved stereo**, not mono. `eleven.py` writes it as a stereo
  WAV. Treat it as mono and it plays at half speed for twice the length.
- The minimum SFX duration is 0.5 s; a 0.5 s request returns 0.48 s. Ask for the real length and
  let `oneshot` trim the tail.
- The music planner adds voices to section styles even for instrumental prompts.
  `music-plan --instrumental` strips lyric lines, drops vocal styles and adds vocal negatives.
  Still read the plan before rendering.
- `check` probes with empty bodies, so a 422 means validation ran (allowed). Validation runs before
  the scope check on some endpoints, so the TTS probe sends 1 character (~1 credit) to get a real answer.
- Cost: docs say SFX cost 40 credits/s and music ~900/min. The `character-cost` header shows less
  (seen: 0.5 s = 3, 6 s loop = 33), and `eleven.py` prints it per file. The key can't read its
  balance (no `user_read`).
- Missing scope comes back as `401 ... missing_permissions` (seen). Current docs describe `403
  insufficient_permissions` instead.

## Done means

- Takes are generated, checked with `info`, and the bad ones dropped.
- Finals are processed and encoded to the game's format and budget.
- The user has auditioned and picked.
- The asset is in `$KLIN_AUDIO/`, with variants, gain in the manifest, and a CREDITS line added.
