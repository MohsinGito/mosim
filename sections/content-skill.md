---
name: mosim-content
description: Load before making or changing anything the user will want to open and adjust by hand: a place, a screen, popup or HUD piece, a character or object that is placed or reused, the game's colours and styles, an effect with a look. Says what content files are and how the game's code uses them.
---

# Content

The user opens a scene, a screen, an actor or an effect in Mosim on its own, in an instant, and moves, resizes,
recolours and retypes it by hand. That works when the thing is a **content file**: a small JSON file in the game's
own source that the game reads through its content loader. Mosim draws the file itself with the same loader,
without running the game, and edits the same file the game ships, so what the user sees is what players get, and
their edits cost no tokens.

Content files pay off for what the user will want to touch: places, screens and popups, characters and objects
that are placed or reused, the kit, effects with a look. Logic stays in code. Something drawn in plain code still
works and can still be nudged by its literals; it just can't be opened alone. The same goes for a look code adds
to a file once it's built: Mosim only sees the file.

## Files

Anywhere in the game's source (not `public/`). The file name is the id.

| File | What it is | Code |
|---|---|---|
| `<id>.scene.json` | a place: what is placed where, on which layer | `content.scene(scene, "hall")` |
| `<id>.screen.json` | a screen, popup or HUD piece | `content.screen(scene, "shop", data)` |
| `<id>.actor.json` | a character or object, or a piece screens reuse (a button) | `content.actor(scene, "hero", x, y)` |
| `<id>.feel.json` | an effect: shake, flash, squash, particles, a floating number | `content.feel(scene, "crit", target, values)` |
| `<id>.tuning.json` | numbers the game is tuned by (speeds, health, timers), with words for each | `content.config("player")` |
| `kit/` | one per game: `colors.json`, `texts.json` (text styles), `fonts.json`, `sizes.json` (design size, spacing, radii, touch size), `slices/<folder>/<id>.slice.json` | `content.theme` |

`mosim content list` shows the ones the game has and where code uses them.

## The loader

`mosim content add` copies the loader into the game once (`src/content-loader/`; move it if you like). From then
on it is the game's own code: it imports nothing from Mosim and needs only the game's engine (Phaser or
Three.js), so the game builds the same without `.mosim/`. `mosim content update` brings a newer copy and keeps
files the game changed.

```ts
import { content } from "./content-loader";

const shop = content.screen(this, "shop", { coins: 120 }); // fixed to the camera, above the world
shop.on("buy", () => this.buy());                           // a node with "bind": "buy" was tapped
shop.set({ coins: 90 });                                    // new data, updated in place
shop.close();

const hero = content.actor(this, "hero", 200, 300); // a real Phaser object: move it, tween it, add physics
content.feel(this, "crit", hero, { amount: 25 });   // plays on the object (or a point)

const player = content.config("player");            // player.tuning.json's values, kept current
body.setVelocityX(dir * player.run.speed);          // read at the time of use
```

In a Three.js game the loader is told once what the game draws with, and takes no scene: screens are drawn
over the canvas, an actor is an `Object3D` the code adds where it likes.

```ts
content.attach({ renderer, scene, camera });
const shop = content.screen("shop", { coins: 120 });
const hero = content.actor("hero");
scene.add(hero);
content.feel("crit", hero, { amount: 25 });
```

An id the game doesn't have throws, naming the closest one.

## What goes in a file

A screen and an actor are a tree of nodes under `root`; each node has a `type` (`group`, `sprite`, `slice`,
`text`, `stack`, `shape`, `particles`) or places an `actor`. A screen's nodes are placed with `rect` (anchors, so it
fits every phone); an actor's world parts with `transform`. Values starting with `@` are filled from the data
code passes. Colours, text styles and slices are names from the kit.

```json
{
  "see": "shop-open",
  "states": { "default": { "coins": 120 }, "broke": { "coins": 0 } },
  "root": {
    "name": "Shop", "type": "group",
    "children": [
      { "name": "Dim", "type": "shape", "fill": "#000000aa", "rect": { "anchor": "stretch" } },
      { "name": "Panel", "type": "shape", "shape": "rounded", "fill": "ink",
        "rect": { "anchor": "center", "size": [560, 640] },
        "children": [
          { "name": "Coins", "type": "text", "style": "number", "text": "@coins",
            "rect": { "anchor": "top", "offset": [0, 40], "size": [300, 60] } },
          { "name": "Buy", "actor": "button", "bind": "buy", "props": { "label": "Buy" },
            "rect": { "anchor": "bottom", "offset": [0, -40] } }
        ] }
    ]
  }
}
```

- `states` is sample data to look at the screen with (empty, full, longest text): Mosim's state picker shows each.
- `"actor": "button"` places `button.actor.json`; its `props` fill that actor's `@` values.
- An image is a path the game serves (`"image": "assets/ui/gem.png"`), loaded when first needed.

```json
{ "root": { "name": "Hero", "type": "group", "children": [
  { "name": "Body", "type": "sprite", "image": "assets/hero/body.png" },
  { "name": "Hat", "type": "sprite", "image": "assets/hero/hat.png", "transform": { "pos": [0, -48] } }
] } }
```

```json
{ "see": "boss", "layers": [
  { "t": 0, "type": "shake", "amount": 8, "duration": 180 },
  { "t": 0, "type": "squash", "amount": 0.2, "duration": 160 },
  { "t": 40, "type": "number", "value": "@amount", "duration": 700 }
] }
```

A scene is the same node tree, placed with `transform`, with the layers it draws in order and the camera's
view. It places actors, so a unit used in many places is one file; code finds what it placed by name.

```json
{ "layers": ["floor", "units"], "camera": { "size": [720, 1280] }, "root": { "name": "Hall", "type": "group", "children": [
  { "name": "Floor", "type": "sprite", "image": "tiles/floor.png", "layer": "floor" },
  { "name": "Hero", "actor": "hero", "layer": "units", "transform": { "pos": [360, 900] } }
] } }
```

```ts
const hall = content.scene(this, "hall");
const hero = hall.get("Hero");   // the placed actor: add input, physics, tweens
```

The kit is a folder, one file per kind; the folders under `slices/` only arrange them for the user (`dialogue/`,
`buttons/`, `frames/`), ids stay unique. A font with a file loads it wherever the game is drawn.

```json
// kit/colors.json
{ "ink": "#1b1d24", "cream": "#fff3dc" }
// kit/texts.json
{ "title": { "font": "display", "size": 44, "min": 32, "color": "cream" } }
// kit/fonts.json
{ "display": { "family": "Cinzel", "file": "public/fonts/cinzel.woff2" } }
// kit/sizes.json
{ "design": { "width": 720, "height": 1280, "match": 0.5 }, "space": [0, 8, 16, 24], "touch": { "min": 88 } }
// kit/slices/panels/panel.slice.json
{ "image": "ui/panel.png", "insets": [24, 24, 24, 24] }
```

A game with an older one-file `theme.json` keeps working; `mosim content split-kit` moves it into a kit folder.

Sound stays in code, beside the call.

## See it in the game

Opened alone, a file shows by itself on Mosim's stage. To see it where it really appears (a popup three levels in, a
hit effect in a fight), name a Scenario in `see`: the id of a Scenario that puts the real game in that moment
(the `mosim-test` skill, Scenarios). The user then gets one button that plays the game up to there with their
edits in it. Without `see`, Mosim offers the Scenarios whose code reaches the code that uses the file. Something
on screen from the first frame doesn't need one.

Inside a Scenario the user can also select and adjust what the loader built, and the change is saved to the same
file.

## What Mosim checks

Only that each content file parses and matches its format; a broken one would break the game. Whether something
is a content file or plain code is never checked.
