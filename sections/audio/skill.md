---
name: mosim-audio
description: Load when adding or changing sounds, music or the mix. Also holds this game's own sound direction, recipes and the user's latest decisions.
---

# Audio

Most games play sound the plain way: `this.load.audio("coin", …)`, then `this.sound.play("coin", { volume: 0.6 })`.
Volume and rate as literals let the user mix by hand. Generating (below) works the same for every game.
The files, events and buses below are for a game on `@mosim/runtime` (its `package.json` lists it).

## Files

- `.mosim/content/audio/events.json`: event id → `{ clips, bus, volume, pitch, cooldown, loop, fade }`.
- `.mosim/content/audio/buses.json`: bus → `{ volume, duck: { by, amount } }`.
- Clip files live in the game's audio folder (`project.json` `assets.audio`); events reference them by relative path.

## Events

```json
"ui.tap": { "clips": ["ui/tap1.mp3", "ui/tap2.mp3"], "bus": "ui", "volume": 0.6, "pitch": [0.95, 1.05], "cooldown": 40 }
```

Event ids match moments (`chest.open`, `crit`) so `moment(id)` plays feel and sound together. Plain sounds use
`this.mosim.sound('ui.tap')`; music uses `this.mosim.music('music.frost')` with `loop: true` and a `fade`. `cooldown` (ms) stops rapid repeats.

## Buses

`music`, `sfx`, `ui`, `voice`, with default volumes. Duck music under voice or big sfx (`"duck": { "by": ["voice"],
"amount": 0.5 }`).

## Generating

Make clips with `mosim gen`: it uses the service picked in Settings, holds the key and adds the cost to your
session. When Sound is set to Agent there, it says so instead: make the clips with your own tools and save them
where it says.

- `mosim gen sfx "<prompt>" --seconds 1.5 --count 3 --out <audio dir>/ui/coin` → `coin-1.mp3`…`coin-3.mp3`
- `mosim gen music "<prompt>" --seconds 60 --opt instrumental=true --out <audio dir>/music/frost`
- `mosim gen voice "<words>" --opt voice=<voice id> --out <audio dir>/voice/intro`

Each call prints the files and what they cost. Prompts follow the Audio card's language (mood, instruments, length). Unset `--seconds`, the service picks the length (ElevenLabs charges more for that). Mosim checks the loudness range.

## Learning

Record general taste from the user with `mosim direction learn audio "<line>"`. This game's sound direction and recipes are at the end of this skill.

## For a task

A release task makes its own sounds: its checklist names them as plain items. `mosim task show <task>` prints
the whole task with its context. Tick a finished item with what was made (`sound:<id>`):
`mosim task tick <task> <n> --evidence "…"`. The tick moves the task on and shows the thing as made for it.
