# Music

**Licensing first:** Eleven Music excludes "Studio Games" on self-serve plans (see api.md). Before
using it in a monetized game, tell the user.

## What a game needs

| Track | Length | Shape |
|---|---|---|
| main menu | 30–60 s loop | calm, inviting, memorable melody |
| gameplay | 60–120 s loop | steady energy, sits under SFX, no strong lead fighting the action |
| boss / intense | 45–90 s loop | faster, heavier, darker |
| shop / map | 30–45 s loop | relaxed, light |
| victory / win stinger | 3–8 s | rising, ends on a held major chord |
| defeat / fail stinger | 3–6 s | falling, soft, not punishing |
| level up / unlock jingle | 2–4 s | bright fanfare flourish |

## Always render through a plan

1. Ask for a free plan: `music-plan --prompt "..." --ms N --instrumental --model music_v2_5
   --out plan.json`.
2. Read and edit it:
   - Check the styles and durations, and remove anything vocal that survived.
   - Make the first section/chunk carry 6–7 genre and production styles; the first one sets the genre.
3. Render it: `music --plan plan.json --out track.wav`. Use WAV for a master, mp3 for a quick listen.

Model: `music_v2_5` is newest and was tested working (chunk plans). `music_v1` (section plans) is
the API default and was also tested. Re-render instead of re-planning when only the take is wrong.

## Prompt recipe

Settle five things or the model picks the most generic option: **genre, mood, instrumentation,
tempo (BPM), production era/quality**. Add the key ("in D major") and the usage:
- "game menu loop", "stinger"
- "no vocals"
- "sits under sound effects"

Examples:
- "cozy instrumental pirate tavern menu loop, accordion, fiddle, upright bass, hand percussion,
  100 BPM, D major, warm acoustic production, no vocals"
- "tense instrumental boss battle loop, cartoon pirate game, driving taiko and low brass, staccato
  strings, 150 BPM, D minor, big cinematic mix, no vocals"
- "short victory stinger, brass fanfare and accordion flourish, triumphant, ends on a held
  major chord, no vocals" — 5000 ms

Use "just" and "no X" to keep it sparse; without them the model fills every gap. Never name an
artist, band or song: that returns an error.

## Making a track loop

A music render is **not** loop-ready: seen seam 15x. Two fixes:
- `process.py loop track.wav track.loop.wav --xfade 1.0` crossfades the tail into the head.
  Seen: 15.1x → 0.9x. Use 0.5–2 s for music.
- Ask for loop structure in the prompt ("seamless loop, ends the way it begins, no intro, no
  ending") and still apply the crossfade.

Stingers are one-shots: `process.py oneshot --stereo --fade-out 0.3`, without `--rms`.

## Finish

- Encode at 96 kbps stereo, or 64 kbps mono for small builds; stingers at 64 kbps.
- Load music after first paint, crossfade between tracks, and duck music under big SFX in the mixer.
