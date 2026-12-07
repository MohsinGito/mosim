---
name: mosim-play
description: Load when creating or editing scenes (a game's `<id>.scene.json` places), characters and objects kept as actor files, transforms or layers.
---

# Play

A character or object that is placed or reused is a content file in the game's own source, `<id>.actor.json`.
Load `mosim-content` first: it says where the files go and how code builds them. A place laid out by hand is a
scene file (below). Behaviour stays in code; placement and look live in the files. (A game on
`@mosim/runtime` keeps the same formats under `.mosim/content/actors` and `scenes`.)

Mosim draws scenes and actors from their files on its own stage, without the game running; the game's code
doesn't run there. What a scene or actor looks like when the game opens it should be what its file says.

## Scene files

A place laid out by hand (a level, a hall, a map, a background) is `<id>.scene.json`: `layers` (drawn in order),
`camera` (`size`, `bg`) and a node tree under `root`, each node on a `layer`. It places actors
(`"actor": "goblin"`), so the same unit in many places is one file, and rigged characters (`"character": "hero"`).
Code builds it with `content.scene(this, "hall")` and gets placed things by name (`hall.get("Party/Hero")`) to
add behaviour; anything code spawns later (bullets, pickups) is code's.

Names the code looks up are part of the file's contract: keep them when the layout changes.

An older `<id>.scene.ts` (plain Phaser that builds the place) still opens, but only with the game running, so
the user can't open it instantly or edit it by hand as easily.

## Nodes

An actor is a node tree under `root`, the same node format as a screen. World types: `group`, `sprite` (image,
frame, tint, flip), `shape`, `text`, `particles`, `slot`; 3D adds `mesh` (model or primitive) and `light` (ambient,
directional, point). Nest actors with `"actor": "chest"` and override with `props`. Declare an actor's props at
the top with defaults: `"props": { "tier": { "type": "number", "default": 1 } }`, read as `@tier` inside it.
`bind` names a part code can grab.

## Transforms

World nodes use `transform`, not `rect`. 2D: `{ "pos": [x, y], "rot": deg, "scale": [sx, sy] }`. 3D:
`{ "pos": [x, y, z], "rot": [x, y, z], "scale": 1 }` in degrees.

## Finding

`mosim content list` lists the game's content files.

## Reuse

An actor used in many places is one file the user edits once.
