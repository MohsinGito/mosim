---
name: feel
description: Make game feel. VFX and feedback sequences (shake, flash, hit-stop, particles, rings, flipbooks, popups, sound, haptics) as one JSON timeline, previewed in Klin's Feel tab and live in the game.
---

# Feel

A **sequence** is everything that happens for one moment of the game (a coin pickup, a crit, a level up), as layers on
a timeline. Klin's Feel tab plays it on a stand-in and inside the running game. It doesn't touch game code until the user asks to wire it in.

## Files

```
$KLIN_FEEL/<slug>/            (klin.json feel.dir, default art-source/feel)
  feel.json                   the sequence
  request.md                  what the user asked for
  textures/*.png              particle textures (white on transparent, tinted per layer)
  sheets/*.png                flipbook sheets (frames in a grid, left to right, top to bottom)
  sounds/*.mp3|wav|ogg
```

Paths inside `feel.json` are relative to the slug folder. `builtin:<name>` textures need no file:
`dot`, `glow`, `spark` (a streak that faces its direction), `star`, `ring`, `smoke`, `square`, `shard`.

## feel.json

```json
{ "name": "Crit hit", "moment": "critical hit on an enemy", "notes": "why it looks like this",
  "layers": [
    { "t": 0,  "type": "hitstop", "ms": 80 },
    { "t": 0,  "type": "shake", "amp": 8, "ms": 240 },
    { "t": 0,  "type": "particles", "texture": "textures/ember.png", "count": 16, "speed": [300, 700], "blend": "add" },
    { "t": 40, "type": "popup", "text": "CRIT {dmg}", "color": "#ffd23d" }
  ] }
```

Every layer has `type`, optional `t` (ms after the trigger), `label`, and `off: true` to mute it.
A range is `[min, max]` (random per use) or one number. Intensity 1/2/3 scales amounts (2 = as written).

| type | keys (defaults) |
|---|---|
| `shake` | `amp` px (6), `ms` (200), `freq` Hz (28), `falloff` `exp`\|`linear` |
| `zoom` | `amount` (0.04 = 4%), `ms` (220), `ease`. Punches in toward the trigger point and settles. |
| `flash` | `color` (#fff), `alpha` (0.6), `ms` (90), `area` `screen`\|`circle`, `radius` (140), `blend` `add` |
| `hitstop` | `ms` (60). Sent to the game as an event; the game freezes its own clock. |
| `particles` | `texture`, `count` (12), `emit` ms (0 = burst), `speed` (260), `angle` deg ([0,360]; 270 is up), `spread` px, `size` (10), `shrink` (end size ×, 0.2), `life` ([350,650]), `gravity` px/s² (0; negative rises), `drag` (2), `spin` rad/s, `color` (hex or list), `blend` `add`, `fade` `out`\|`late`\|`none`, `align`, `stretch` |
| `ring` | `color`, `radius` [from, to] (8→90), `width` (6), `ms` (300), `ease`, `blend` |
| `sprite` | `sheet`, `frames`, `cols`, `fps` (30), `size` px wide (160), `blend`, `loop` (times) |
| `popup` | `text` (`{dmg}`, `{amount}` filled by the game), `color`, `size` (28), `rise` (48), `pop` (1.4), `ms` (700), `stroke`, `outline`, `font`, `weight`, `offset` (30), `jitter` |
| `sound` | `file`, `volume` (0.8), `pitch` (1; a range adds variety) |
| `haptic` | `pattern` `light`\|`medium`\|`heavy`\|[ms…] |
| `squash` | `scale` [x, y] (1.25, 0.8), `ms` (220). Squashes the target and springs back. |

Eases: `linear`, `out`, `in`, `inOut`, `outExpo`, `outBack`, `outElastic`.

## Making one

1. Read the Style guide (in your prompt) and how the game already does effects (tweens, particles, camera shake).
2. Write `feel.json` first, using `builtin:` textures, so the user can preview it right away in the Feel tab.
3. If it needs its own art, brief Codex (see `modules/art/guide.md`). Ask for **textures, not animations**:
   single small images (128 to 256 px, square) that particles move and tint. A spark, an ember, a smoke puff,
   a slash arc, a star, a magic rune, a shockwave. Ask for **pure white or light grey on real transparency** for
   anything you'll tint, and full colour only when the colour is the point. Image models can't keep frames
   consistent, so only make a flipbook sheet when a texture really can't do it, and then ask for 4 to 8 frames in one row.
   Copy the chosen PNGs into `textures/` (or `sheets/`) and point the layers at them.
4. Sound: use the audio module (ElevenLabs), keep it short (under 0.6 s for hits and pickups), save it in `sounds/`.
5. Keep it readable: one main beat at t=0, follow-ups within ~150 ms. Big moments get hit-stop, flash and shake;
   small ones (buttons, pickups) stay under ~250 ms and never shake the screen.

## Wiring into the game

Klin's runtime (`modules/feel/runtime.ts`) is an overlay that works with any web page. Two ways in:

- **Port it** (best for shipping): rebuild the sequence with the game's own tools (its particle system, camera shake,
  tweens), copying the textures into the game's assets. Keep timings and amounts the same.
- **Use the runtime**: bundle `modules/feel/runtime.ts` into the game, `createFeel({ shake: gameRoot, base: '<assets>/feel/<slug>/' })`,
  then `feel.play(seq, { x, y }, { vars: { dmg } })` at the moment. Listen for `klin-feel` events on window
  for `hitstop` (pause the game clock for `ms`) and `squash` (scale the sprite).

For live previews from Klin's Play tab, the game's dev page loads `http://localhost:4800/klin-feel.js` (dev only).
