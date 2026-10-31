# Feel: feedback, UI, VFX, characters

Every build phase plans these. Decent, not crazy: the user asks for more later.
Use the game's own kit first (its VFX helpers and SFX kit; the game notes name them).

## Feedback (`## Feedback` in each phase)

List every player event the phase adds. Each gets a short beat: trigger flash → body → tail, plus a sound.

| Event | Decent feedback |
|---|---|
| Collect coins, gems, items | Icons fly to their HUD counter; counter pulses and counts up; soft tick per arrival. |
| Open a chest / reveal | Short build-up (shake or glow), burst, item pops in with its rarity colour; rare = bigger, longer. |
| Buy | Button press, short confirm, rewards fly to counters. Never a silent grant. |
| Level up / unlock | Banner or badge pop, small particle burst, the new thing highlighted once. |
| Claim (task, mail, daily) | Row checks off, reward flies out, red dot clears. |
| Event points / progress | Bar fills smoothly, milestone pings. |
| Can't afford / error | Small shake on the button, short buzz. No extra popup. |

Rules: 150–400 ms per beat, up to ~900 ms for big moments. Size follows importance. Pooled effects.
Match the game's theme (colours, shapes, sounds from its world bible and style guide).

## Panel and screen motion

- **A panel opens as one piece.** Dim fades in; the frame and everything in it (text, inputs, buttons,
  icons) scale or slide in together as one container. Content never shows before its frame, and the frame
  never animates after the content is already there.
- After the panel lands, rows or cards may stagger in briefly (≤ 40 ms apart). Optional.
- Open ~200–260 ms ease-out (slight overshoot is fine). Close is the reverse, faster (~120–160 ms).
- Buttons: press scale ~0.95 with a tap sound. Tabs: content cross-fades, no jump.
- Numbers that change count up; they don't snap.
- Nothing loops forever on a panel except one "claim me" hint.

## UI mockups (`## UI mockups` in phases with new screens)

1. Write an HTML wireframe per screen (layout, real text, real numbers) in `<plans>/V<N>/mockups/wireframes/`,
   and render it to PNG.
2. Art request for the mockup with the wireframe HTML + PNG in `reference/` (role: layout) and the style
   guide (role: style).
3. User approves the mockup.
4. Final UI asset request uses the approved mockup as reference; cut assets to drawn size.
5. Build the screen from those assets, with the motion rules above.

## Art (`## Art` in each phase)

One list per phase, requested in the phase that needs it, not earlier:
- UI assets (from the approved mockup).
- Icons and items.
- **VFX sprites** the feedback table needs (bursts, sparkles, rings, trails) that the kit doesn't have.
- Characters (below).

## Characters

Decide how hard to push each one by screen time and importance. Plan with the kineto skill.

| Character | Push |
|---|---|
| Hero, boss, mascot seen every session | Full rig: idle, attack, hit, death, plus a signature move. |
| Common enemy, companion | Light rig: idle, attack, hit. |
| Shop keeper, NPC in a panel | Idle + one reaction (happy on buy). |
| Icon, portrait, one-time art | No rig. Static art with a tween. |

Rig-ready art is requested only for characters that get a rig.
