---
name: mosim-characters
description: Load when setting up or changing a 2D sprite-sheet or 3D (glTF) character, its clips or clip events.
---

# Characters

## Files

`.mosim/characters/<id>/character.json` describes one character: `id`, `dim` (`2d` sprite sheet, `3d` glTF, or
`rig`), the source file, `clips`, and notes. The sheet or model file stays in the game's asset folder.

## Clips

Each clip has `name`, `loop`, `speed`, and `events`. Standard names are `idle`, `walk`, `run`,
`attack`, `hit`, `die`, `celebrate`. Code plays clips by name.
A 2D clip is a range of the sheet's `frames`; a 3D clip comes from the model file, so a new one is exported there.

## Events

Clip events fire moments: `{ "frame": 12, "moment": "wren.step" }` for 2D, `{ "time": 0.4, "moment": "hit" }` for
3D. The moment then plays its feel and sound, so footsteps and impacts stay data. A new moment needs a feel file
and an audio event.

## Using

"Use in game" registers the character so actors reference it: a `sprite` (2D) or `mesh` (3D) node with
`"character": "wren", "clip": "idle"`. Code switches clips through the node it grabbed by `bind`.

## 3D fixes

Scale and forward axis are set in `character.json` (`scale`, `forward`), so the model file stays as exported.

## Rigged characters

`dim: "rig"` characters (body, moves, dangles, beats) belong to the animation section: load `mosim-animation`
and use `mosim anim …`. This file only registers them.
