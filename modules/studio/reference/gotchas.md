# Gotchas

Game-specific ones: `tools/promotions/notes.md`.

- **The recorder sometimes skips 50-270 ms**: the picture jumps there. `lib.py list` shows big jumps, `edit.py` warns
  per cut, `review.py plan` labels the tile `JUMP`. Move the cut or re-film.
- **Library frames are exact** until a shot is re-filmed: a new take moves every moment. Re-check its cuts with `review.py plan`.
- **The screencast films CSS pixels:** `browser.mjs` uses a 1080x1920 viewport at scale 1 for sharp frames.
- **`beats: true` changes cut lengths** (max a quarter each). Re-check with `review.py video` after.
- **A transition eats `inFrames` from the cut before.** Give that cut a few spare frames.
- **`freeze.at` counts video frames** (after speed and ramp); `ramp.at` counts source frames.
- **Music:** the final-hit finder looks within 1.5 s of the end card. ElevenLabs answers 429 under parallel renders; retry.
- **Run every script from the game folder:** `game.py` reads the cwd, so `seedance.py shot` run from `/tmp/x` files the
  shot into a new library named `x`.
- **zsh doesn't split `$LIST`:** `for s in $LIST` runs once. Loop inside `bash -c '...'`.
- **Another session can re-film shared shots** mid-job; check `pgrep -fl film.sh` before filming and re-check frames after.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `<shot>: no <event>` | That take has none (or fewer than `#n`). Re-film, or anchor on another event. |
| `ValueError: images do not match` | Frames came out 360x640: the viewport isn't 1080x1920 at scale 1. |
| xfade "timebase do not match" | every input needs `fps=60,settb=1/60` (edit.py does this). |
| Title or end card flashes white at the end | a CSS `animation:` shorthand without `both` resets the fill mode. |
| `no sound "<name>"` | the cue isn't in the library, the shared kit or the game's audio: `python3 $A/kit.py` makes the kit. |
| `qc.py` says audio under 256 kbps | ffmpeg's `aac` undershoots; `reframe.py` uses macOS `aac_at` CBR. |
| ElevenLabs take is silent or clips | `process.py info`; `kit.py` picks the least clipped take; sub-bass clips at the source. |
| `401 missing_permissions` | the key lacks that scope (TTS today). Ask the user for a key with it. |
| Polished image headline cut off | shorter headline, or lower `SCALE` in `polish.py`. |
| `timeout: command not found` | macOS has no `timeout`; nothing here needs it. |
| `no shot "<id>" in .../game.json shots` | add it to the game's `shots`, or write an adapter `load` (`new-game.md`). |
| Capture waits forever, then times out | the adapter's `ready` waits for something the game never sets; check the dev server URL and port (`game.py`). |
