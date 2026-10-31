# Voice: barks, announcer, narration

**Needs a key with `text_to_speech`; voice design needs `voice_generation` too, and listing voices
needs `voices_read`.** The current skill key has none of them (`eleven.py check`). Ask the user
for a scoped key before promising voice work. Nothing below the scope note was run with this key.

## Choose the model

- `eleven_v4`: game characters and emotive barks. Newest, takes free-form direction tags.
- `eleven_v3`: when you need its audio tags.
- `eleven_flash_v2_5`: bulk or cheap lines.
- `eleven_multilingual_v2`: long, steady narration.

## Choose the voice

- Existing: `eleven.py voices --search pirate`, then pass the `voice_id`.
- Designed: `POST /v1/text-to-voice/design` with a description (character, age, accent, pace,
  timbre), e.g. "a gruff old pirate captain, raspy, booming, slow and theatrical". Pick a preview,
  then `POST /v1/text-to-voice` saves it and returns a `voice_id`. See api.md.
- Keep one `voice_id` per character in the game's audio manifest; never re-pick per line.

## Write the line

- Barks are short, 1–6 words, written as said: "Arr! Fire the cannons!" Make 3–5 variants of the
  text per trigger, not just re-rolls.
- Direction tags go in square brackets before the line:
  - v3/v4: `[excited]`, `[whispers]`, `[laughs]`, `[sighs]`, `[angry]`, `[short pause]`.
  - v4 also takes descriptions: `[low, gravelly voice, restrained urgency]`.
  - Describe voice quality clearly, or a tag can come out as a sound effect.
- Use ellipses for pauses and CAPS for emphasis. v3/v4 do not support SSML.
- Settings: stability around 0.3–0.5 for lively barks, around 0.6–0.8 for consistent narration.
  Pass `--seed` to repeat a take.

```bash
python3 scripts/eleven.py tts --voice <voice_id> --model eleven_v4 --text "[excited] Arr! All hands on deck!" --count 3 --out /tmp/vo/captain-deck.mp3
```

- Several characters in one exchange: `POST /v1/text-to-dialogue` (up to 10 voices).

## Finish

- Run `process.py oneshot --rms -18`.
- Encode mono at 48–64 kbps.
- Duck music under VO in the mixer.
- Never put an API key in client code. Generate offline and ship files.
