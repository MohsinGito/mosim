# Gameplay SFX

## Plan the set before generating

1. List every event that makes a sound: hit, shot, jump, land, pickup, explode, ability, enemy die.
   Read the game's `GameEvents` so names match code.
2. For each event, decide:
   - **How often it plays.** Often (hits, steps, shots, coins) needs 4–5 variants; rare needs 1–2.
   - **Length.** Most one-shots run 0.3–1.2 s; big moments run 1.5–3 s.
   - **Whether it scales.** A light/medium/heavy hit is 3 sounds, or 1 sound with a gain/pitch param.
3. Pick one **style line** and reuse it in every prompt so the set sounds like one game, e.g.
   "cartoon mobile game, punchy, clean close-up recording, no reverb, no music".

## Prompt recipe

`<object/material> <action>, <character of sound>, <style line>`

- Name materials and actions concretely: "wooden crate smashed by a cannonball", not "break sound".
- Use their vocabulary: impact, whoosh, thud, crack, clank, crunch, sizzle, shimmer, riser, braam,
  stinger, one-shot, foley.
- For a sequence, describe events in order: "sword drawn, then clashes with another blade". It is
  often better to generate the parts separately and layer them in code.
- Say what to leave out: "no music, no voice, no reverb tail". Otherwise the model adds them.
- Name the size: "small", "tiny", "huge", "distant", "close-up".

## Settings

| Kind | `--seconds` | `--influence` | Notes |
|---|---|---|---|
| hits, impacts, pickups | 0.5–1.0 | 0.4–0.6 | `--count 5` for variants |
| explosions, big ability | 1.5–3 | 0.4 | 2–3 takes, pick one |
| whoosh, swing, dash | 0.5–0.8 | 0.5 | say the direction or speed |
| footsteps | 0.5 | 0.6 | one step per file, per surface; "single footstep" |
| continuous (engine, fire, charge-up hold) | 3–8 + `--loop` | 0.4 | process as a loop, see ambience.md |

- Low influence (0.2–0.3) gives more varied, "creative" takes, which suits generating variants.
- High influence (0.6–0.8) follows the prompt literally, which suits one precise sound.

## Examples (cartoon pirate style)

- "cannon firing, deep boom with wooden ship creak, punchy, cartoon mobile game, no music" — 1.2 s
- "cannonball smashing a wooden crate, splintering crunch, cartoon mobile game, close-up" — 0.8 s
- "cutlass slash, quick metal whoosh, no impact, cartoon game" — 0.5 s
- "enemy defeated, cartoon poof with a small comic squeak, light and playful" — 0.7 s
- "gold coins pouring into a pile, bright jingle, close-up" — 1.0 s
- "magic power-up activating, rising shimmer and sparkle, bright, game ability" — 1.2 s

## After generating

Run `process.py info`, drop near-silent and clipped takes, and run `oneshot` with the same `--rms`
across a family. Then audition. Variants need to differ from each other, not be near-duplicates;
ask the user to listen for that.
