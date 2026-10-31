# Putting audio into the game

## Where it goes

- Files: `$KLIN_AUDIO/<group>/<name>.mp3` (`ui/`, `combat/`, `music/`, `ambience/`...).
- One manifest, `$KLIN_AUDIO/manifest.json`, holds every cue's file(s) and volume:

  ```json
  { "cues": { "ui.tap": { "src": "assets/audio/ui/tap.mp3", "volume": 0.7 },
              "combat.hit": { "src": ["assets/audio/combat/hit-1.mp3", "assets/audio/combat/hit-2.mp3"], "volume": 0.7 } } }
  ```
- Gains, pitch spread and file names live in the manifest, never inline in code.
- Credits: one line per generated asset in `$KLIN_AUDIO/CREDITS.md`.

## Format and size

**mp3, mono, 32 kHz.** Bitrates:
- one-shot SFX and UI: 48 kbps
- stingers and jingles: 64 kbps
- ambience beds: 40 kbps
- music: 96 kbps, stereo only when the track needs width

Never ship raw API mp3s: ~15x bigger per sound. mp3 plays everywhere (incl. iOS WebViews); ogg only as a second source.
Music and long ambience load after first paint, not in Boot.

## Levels

- one-shots: peak −1 dBFS
- a UI kit: all at one RMS, `--rms -18` to `-20`
- ambience beds: `--rms -24` or lower
- music: peak −1 dBFS; set level in the manifest, don't re-render

## Variation

Anything that repeats (hits, steps, coins, shots):
- Bake 3–5 takes, `name-1.mp3 … name-N.mp3`.
- Pick one at random per play, pitch spread ±3–6% (`rate`).
- Scale gain with intensity when it matters.

## Rules for the code

- Nothing plays before a user gesture. Mute always reachable. Pause on tab hide.
- A sound not loaded yet plays nothing; it never throws.

## Loops in the browser

- Phaser/`<audio>` loops can gap at the wrap (mp3 encoder delay). For gapless, use WebAudio
  `loopStart`/`loopEnd`, or bake a circular pad: keep 0.25 s from each end, loop `[pad, pad + period]`.
- Crossfade music tracks over 0.5–1.5 s; never hard-cut.

## Licensing

Generated audio is commercial-use only on a paid ElevenLabs plan. Eleven Music on self-serve plans
is "Indie Games" only (see `api.md`). Never ship ripped third-party audio.
