# ElevenLabs API facts (docs checked 2026-10-11)

Base URL `https://api.elevenlabs.io`, header `xi-api-key`. Raw docs: append `.md` to any
`elevenlabs.io/docs/...` URL; index at `https://elevenlabs.io/docs/llms.txt`. "Seen" = observed
with the Hyve key while building this skill.

## Sound effects — `POST /v1/sound-generation?output_format=...`

| Field | Value |
|---|---|
| `text` | Prompt. The UI caps it at 450 chars. |
| `duration_seconds` | 0.5–30. Null lets the model pick. Seen: 0.5 returns 0.48 s. |
| `prompt_influence` | 0–1, default 0.3. Higher follows the prompt more literally, with less variety. |
| `loop` | `true` gives a seamless loop. Seen: seam is clean straight from the API. |
| `model_id` | `eleven_text_to_sound_v2`, the only model. |

- The response is binary audio. Docs price it at 40 credits/s when duration is set.
- The `character-cost` header shows a smaller figure. Seen: 0.5 s = 3, 1 s = 5, 6 s loop = 33.

## Music

| Endpoint | Notes |
|---|---|
| `POST /v1/music/plan` | **Free** (rate-limited). `prompt`, `music_length_ms` 3000–600000, `model_id`. |
| `POST /v1/music` | `prompt` **or** `composition_plan`, never both. Returns audio and a `song-id` header (seen). |
| `POST /v1/music/detailed` | multipart: JSON metadata plus audio. |
| `POST /v1/music/stream` | Streaming audio. |
| `POST /v1/music/stem-separation`, `/v1/music/video-to-music` | Exist; not used here. |

**Compose fields:**
- `music_length_ms`: prompt only, 3000–600000.
- `force_instrumental`: prompt only.
- `seed`: plan only, best effort.
- `model_id`: `music_v1` (API default), `music_v2`, or `music_v2_5` (2026-09-14, newest).
- `respect_sections_durations`: v1 only.

**Plan shape depends on the model.** Sending the wrong shape for the model is an error, so
`eleven.py music --plan` picks the model from the shape.
- **v1:** `{positive_global_styles[], negative_global_styles[], sections[{section_name,
  positive_local_styles[], negative_local_styles[], duration_ms 3000–120000, lines[]}]}`.
- **v2 / v2.5:** `{chunks[{text, duration_ms 3000–120000, positive_styles[], negative_styles[],
  context_adherence low|medium|high}]}`, at most 30 chunks.
  - `text` is a `[Section]` tag, then lyric lines, then `{directions}`.
  - For instrumental, use the tag only and put `vocals`/`lyrics` in `negative_styles`.

**Limits:**
- Treat 5 min as the safe ceiling; the API accepts up to 10.
- Paid plans only. 2 concurrent renders on Starter–Pro, 5 on Scale and up.
- About 900 credits/min.
- Naming an artist, band or song returns `bad_prompt` / `bad_composition_plan` with a suggested rewrite.
- Hidden field `generation_mode: track|loop|ambience` (2026-05): behaviour unverified, so don't rely on it.

## Text to speech and voices (Hyve skill key: no scope yet)

| Model | Use |
|---|---|
| `eleven_v4` | Newest (2026-09-28), most emotive, made for game characters. Stability and similarity only, no SSML. 10k chars. |
| `eleven_v3` | Expressive, audio tags. 5k chars. |
| `eleven_multilingual_v2` | Stable narration; endpoint default. |
| `eleven_flash_v2_5` | About 75 ms, half price. Use for bulk or runtime lines. |

- **TTS** — `POST /v1/text-to-speech/{voice_id}`:
  - Body: `text`, `model_id`, `voice_settings {stability 0.5, similarity_boost 0.75, style 0,
    use_speaker_boost, speed 1.0}`, `seed`, `previous_text`/`next_text`.
- **Dialogue** — `POST /v1/text-to-dialogue`:
  - Body: `inputs[{text, voice_id}]`, up to 10 voices, about 2k chars in total.
- **Voice design**:
  - `POST /v1/text-to-voice/design` takes `voice_description` and `text` (100–1000 chars) and
    returns previews with a `generated_voice_id` each.
  - Then `POST /v1/text-to-voice` with `{voice_name, voice_description, generated_voice_id}`
    returns a `voice_id`.
- **Voices** — `GET /v2/voices?search=&page_size=100`.
- **Voice changer** — `POST /v1/speech-to-speech/{voice_id}` (multipart): re-voices a recorded
  performance and keeps its timing.
- **Isolation** — `POST /v1/audio-isolation` strips background from a recording.

## Output formats (`output_format` query)

- **All endpoints:** `mp3_22050_32`, `mp3_24000_48`, `mp3_44100_32|64|96|128|192`, `pcm_8000…48000`,
  `opus_48000_32…192`, `ulaw_8000`, `alaw_8000`.
- **TTS also takes** `wav_*`. **Music also takes** `mp3_48000_128…320`.
- **Tier gates:** `mp3_44100_192` needs Creator; `pcm_44100` needs Pro. Seen working on the Hyve key.
- **PCM is 16-bit LE interleaved stereo** (seen). `eleven.py` wraps it as a stereo WAV.

## Key scopes and errors

- **Scopes:** `sound_generation`, `music_generation`, `text_to_speech`, `voice_generation`,
  `voices_read`, `user_read`, `audio_isolation`, `speech_to_speech`.
- **Seen on the skill key** (2026-10-11): `sound_generation` and `music_generation` present;
  `text_to_speech`, `voices_read` and `user_read` missing.
- **Missing scope.** Seen: `401 {"detail": {"status": "missing_permissions", "message": "...
  missing the permission text_to_speech ..."}}`. Current docs describe a `403
  insufficient_permissions` instead, so handle both.
- **Other errors:**
  - `402 insufficient_credits`
  - `429 rate_limit_exceeded` or `concurrent_limit_exceeded`: `eleven.py` retries with backoff
  - `400`/`422` validation errors

## Licensing (read before shipping)

- **SFX and TTS:** paid plans carry a commercial licence that stays valid for content made while
  subscribed. The Free plan has none.
- **Music:** separate terms (updated 2026-10-09). Every self-serve plan excludes **"Studio Games"**.
  - A game counts as an Indie Game only while it has under **$500k** total revenue **and** comes
    from a developer with under **$1M** a year in gaming revenue.
  - Past that, there are 60 days to move to Enterprise Music.
  - Before putting Eleven Music in a monetized game, tell the user and suggest they check it with
    whoever owns licensing.
