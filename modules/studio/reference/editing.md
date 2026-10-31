# Editing a pro gameplay video

## Shape by length

| Length | Use | Shape |
|---|---|---|
| 6 s | bumper ad, pre-roll | hook (2 s) → one payoff (2 s) → end card (2 s) |
| 15 s | most paid social ads | hook (0-2 s) → 3-4 beats (2-12 s) → end card (12-15 s) |
| 20-30 s | trailer, store preview, Reels | hook → rising beats → biggest moment last → end card |
| 30-60 s | YouTube, launch | same, plus a calm "world" stretch (maps, crew) in the middle |

Make the longest version first, then cut `versions` from it. The 6 s keeps the hook and the single best payoff.
Paid ads: 15 s and 30 s of each concept; RPG and strategy also a 31-59 s story cut (`ua.md`). Most viewers never reach the
end card, so the promise lives in the first seconds, not the CTA.

## Pacing

- First cut lands in frame 0. No logo, no fade from black, no slow open.
- One idea per cut. 0.5-1.5 s per action cut; up to 3 s for a hero power that needs to play out.
- Speed up toward the end: cuts get shorter as the music builds.
- Biggest moment (boss kill, billions of damage) right before the end card.
- Cut on action: start a cut a few frames before the hit, never in the calm before it.
- Set `beats: true` with music so cuts land on the beat. Put the biggest hits on the track's big hits (`beats.py`).

## Effects by moment

Presets in `scripts/edit/presets.json` cover these (name in brackets). They're a fast start; bend or replace them
when the idea needs it (`plan-format.md`, "Presets and your own").

| Moment | Use |
|---|---|
| Big hit, kill, crit (`big-hit`, `kill-slowmo`) | `ramp` (0.3x into the hit) + `freeze` 6-10 frames on impact + `shake` 14-20 + boom |
| Boss reveal (`boss-reveal`) | `letterbox` 0.09, long `push` 0.08-0.12 at speed 1, low `focus` on the boss, riser into it |
| Hero power (`power`) | `flash` or `glitch` in, `push` 0.05, let it play 1.5-3 s |
| Fast montage (`montage`) | 0.4-0.5 s cuts, `flash` each, hard cuts or `whip` |
| Scene change (`scene-change`, `zoom-in`) | `whip`, `zoom` or `slide`, 6-10 frames, whoosh |
| Screen, menu (`screen`) | `push` 0.03, `slide` in, UI slam sound |
| Into the end card | hard cut on the music's final hit (edit.py does this) |

Use effects on the moments that earn them. A shake on every cut looks cheap; 2-4 per 30 s is plenty.

## Transitions

Every transition needs a reason. Default is a hard cut on the beat.

| When | Use (`in`) | Frames | Sound |
|---|---|---|---|
| Same place, next action | hard cut (no `in`) | 0 | the hit itself |
| Change of place or map | `whip` in the motion's direction | 6-8 | whoosh |
| Going closer (crew → hero power, map → boss) | `zoom` | 6-10 | whoosh or riser tail |
| Into a big moment or power | `white` flash | 3-5 | boom or impact |
| Joke turn, time skip ("3 hours later") | `black` or a hard cut to silence | 4-8 | record scratch or silence |
| AI shot ↔ gameplay | match cut: same shape, colour or motion on both sides; else `white` | 3-6 | whoosh or impact |
| Screen to screen (tavern, gear, shop) | `slide` | 6-8 | UI swipe |
| Glitch or "game breaks" gag | `pixel`, or `glitch: true` on the cut | 4-6 | glitch hit |

- Cut on motion: start the transition while something moves, never on a still frame.
- Every transition gets a sound. A silent whip looks broken.
- Land the transition's end on a beat (`beats: true`).
- 3-5 non-hard transitions per 30 s. Never the same one twice in a row.
- Avoid `circle`, slow fades and dissolves in ads: they feel old.
- Check each one in `review.py plan` and the video sheet: no black frame, no jump, no half-blurred face held.

## Look

- `grade: "pop"` for ads (more colour and contrast, soft vignette). `none` for store videos that must match the game.
- Keep game UI readable. Never crop the crew or the boss out with `push` and `focus`.
- Titles: max 5 words, 0.8-1.5 s on screen, `slam`/`stamp` for hype, `rise`/`wipe` for calm lines.
- Feed ads are often watched muted. When text is allowed, a few words that tell the story without sound help.

## Sound

Sound from frame 0 (`openSfx` handles it). Music carries the cut; every big moment also gets a sound (see `sound.md`): boom on hits, whoosh on transitions,
riser before the reveal, sting on loot. Final hit lands on the end card.

## Review loop

1. `review.py plan` before rendering: every cut shows what the table promised.
2. Render, then `review.py video <mp4> 4`: look for dead frames, cuts in the calm, a weak hook.
3. `qc.py`: loudness, peaks, black or frozen frames.
4. Send the user the video and say what to judge by ear and feel.
