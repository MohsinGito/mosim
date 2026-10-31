# UI sounds

UI sounds play constantly, so they must be **short, soft, dry and consistent**. A UI kit is one
family: same material, same space, same loudness.

## Pick the kit's material first

Choose one and put it in every prompt: wood (pirate, cozy), soft plastic/bubble (casual), glass or
crystal (fantasy, gems), paper/card (board games), soft synth blips (sci-fi).

Style line example: "soft wooden UI sound, mobile game, dry, close-up, no reverb, no music".

## The standard kit

| Sound | Length | Prompt core |
|---|---|---|
| tap / button | 0.5 (trims to ~0.1–0.2) | "single soft button tap" |
| back / close | 0.5 | "soft tap, slightly lower and duller than a button tap" |
| toggle on / off | 0.5 | "small switch click, rising" / "falling" |
| tab / swipe | 0.5 | "quick light paper swish" |
| open panel / popup | 0.6 | "soft whoosh up with a gentle pop" |
| confirm / success | 0.8 | "bright positive two-note chime" |
| error / locked | 0.6 | "soft dull negative bonk, not harsh" |
| purchase | 1.0 | "cash register cha-ching, cartoon, bright" |
| reward / claim | 1.2–2 | "sparkling reward chime with coin jingle, celebratory" |
| level up / unlock | 1.5–2.5 | "triumphant short magical fanfare shimmer" (a music-like stinger: see music.md) |
| notification | 0.8 | "gentle two-tone notification ping" |
| countdown tick | 0.5 | "single soft clock tick" |

## Settings and finishing

- Use `--seconds 0.5` (the API minimum), `--influence 0.5–0.7` and `--count 3`. `oneshot` trims
  the dead tail.
- Use `oneshot --rms -20` for every sound in the kit, so taps never jump out over rewards.
  Celebratory sounds can sit 2–3 dB louder.
- Error sounds must not be harsh or loud: players hear them often.
- Taps run 0.2 s or less after trimming. Anything longer feels laggy under a finger.
- Common failure: takes come back near-silent or with a long tail. `info` flags the first;
  `oneshot` fixes the second.
