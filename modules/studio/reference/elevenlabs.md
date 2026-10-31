# ElevenLabs (in this skill)

`A=$KLIN_HOME/modules/audio/scripts`. Stdlib Python, no installs.

| Script | Does |
|---|---|
| `eleven.py` | the API: `check`, `sfx`, `music-plan` (free), `music`, `tts`, `batch` |
| `process.py` | `info` (peak, RMS, clipped, near-silent), `oneshot`, `loop`, `encode` |
| `audition.py <dir>` | an HTML page to pick takes by ear |
| `kit.py` | builds the promo SFX kit (`sfx-kit.json`) into `<library>/sfx` |

**Key:** `$ELEVENLABS_API_KEY`, else Klin's `.env`.
`python3 $A/eleven.py check` (free) shows what it may call. Today: sound effects and music yes; text to speech no.

## Commands

```bash
python3 $A/eleven.py sfx --prompt "<the sound only>" --seconds 1.2 --count 3 --out /tmp/cs/sfx/riser.wav
python3 $A/eleven.py music-plan --prompt "<style, BPM, mood>" --ms 21000 --model music_v2_5 --instrumental --out plan.json
python3 $A/eleven.py music --plan plan.json --out <library>/music/d-1.wav
python3 $A/process.py info <takes>.wav
python3 $A/process.py oneshot take.wav <library>/sfx/<name>.wav --rms -16
python3 $A/audition.py <dir> && open <dir>/audition.html
```

Add a sound to the kit: a row in `sfx-kit.json`, then `python3 $A/kit.py <name>`. `FORCE=1` remakes it.

## Facts

| | |
|---|---|
| SFX | 0.5-30 s; 0.5 returns 0.48 s. ~5 credits per second (seen). `--loop` gives a clean loop. |
| Music | plan is free; render ~900 credits/min; 2 renders at once, more gets 429 (retried). |
| Music plan (v2/v2.5) | `chunks[{text: "[Section]", duration_ms 3000+, positive_styles, negative_styles}]`; put vocals/lyrics in negatives |
| Prompts | describe the sound only; "no voice" words make speech; naming an artist or song is refused |
| Output | `.wav` = lossless stereo master. Sub-bass takes often clip at the source: check `info` |
| Errors | 401/403 = missing scope, 402 = out of credits, 429 = busy (retried) |

## Licence

- SFX: commercial use on paid plans.
- Music: self-serve plans cover "Indie Games" only (under $500k game revenue, developer under $1M/year). Tell the user before music goes into paid ads.
