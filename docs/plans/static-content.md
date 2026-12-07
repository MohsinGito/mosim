# Static content: scenes, actors, screens and kits that open instantly

## Why

Opening a scene, actor or screen today starts the game's dev server and shows the thing inside the game's
own page. It is slow, it fails when the server fails, and Mosim's guide tells agents to write scenes as
code (`<id>.scene.ts`), which can only be seen by running the game. Users end up asking the agent for
everything, because editing by hand is slower than asking.

The goal is Unity's model: a scene, actor or screen is a saved file of *what is where*. Mosim opens it
straight away, the user drags, swaps and retypes, the change is saved into the file, and the game shows
exactly that. The game's code adds behaviour (input, rules, motion, effects); it never decides how a file
looks when it opens.

## The split

| Thing | What it is | Needs the game running? | Where the user sees it |
|---|---|---|---|
| Scene | a place: what is placed where, on which layer | no | Play › Scenes |
| Actor | a character or object, placed in scenes or screens | no | Play › Actors |
| Screen | a screen, popup or HUD piece, with sample states | no | Play › Screens |
| Kit | Colors, Texts, Fonts, Sizes, Slices | no | Play › Kits |
| Scenario | the real game jumped to one moment | **yes** | Play › Game view › Scenarios |

Scenarios are the only thing that runs the game. They leave the file list: the file list shows files, the
Scenarios list shows moments.

## 1. Mosim's own stage (no game server)

Scene, actor and screen views load a page Mosim serves itself (`stage.html` in the web app) instead of the
game's dev server. It runs the same `@mosim/runtime` code the game uses, so the picture is the same as in
the game:

- `stage.content` RPC: every content file of the project by the name the runtime uses (`ui/title.layout.json`,
  `/src/hero.actor.json`), plus the design size and the asset bases as `/f/<project>/…` URLs. Pending hand
  edits are included.
- The page builds `contentFromFiles(files, base)`, boots Phaser with `mosim.plugin(content)` in the mode the
  query asks for (`scene`, `actor`, `layout`), and connects the live link, so the existing editor (select,
  move, gizmos, hierarchy, patches) works unchanged.
- Fonts come from the Fonts kit (a font file or a family name); atlases from `sheets.json`. Game code
  (`mosim.boot.ts`, `.scene.ts`) does not run on the stage.
- Play's Game view (Scenarios) still loads the game's dev server. Scene view starts it only for a code
  scene (`.scene.ts`, kept working but no longer recommended).
- Next: thumbnails render on the same stage (today they still load the game's page, through the shared
  capture code), so tiles need no game server either.

## 2. Scenes are data, in every game

`<id>.scene.json` (the existing scene format: camera, layers, a node tree under `root`) works for games on
the copied content loader too (owned files, anywhere in the source), read with `content.scene(scene, id)`.
A scene places actors (`{ "actor": "vesper", "transform": … }`), so a unit used in many places is one file.
Code finds placed things by name (`handle.get("Party/Vesper")`) and adds behaviour.

## 3. Kits, split by what they hold

A kit folder with one file per kind:

```
kit/
  colors.json        { "primary": "#E0243F", … }
  texts.json         { "title": { "font": "display", "size": 45, "color": "text" }, … }
  fonts.json         { "display": { "family": "Cinzel", "file": "fonts/cinzel.woff2" }, … }
  sizes.json         { "design": {…}, "space": […], "radius": {…}, "touch": {…} }
  slices/
    dialogue/  dialogue-box.slice.json  dialogue-reply.slice.json
    buttons/   btn-primary.slice.json   …
    frames/    …
```

- A slice file is `{ "image": "ui/dialogue_box.png", "insets": [60,60,60,60], "scale": 1 }`; its id is the
  file name, its folder is only for arranging (ids stay unique).
- Games on the copied loader keep the kit folder anywhere in their source (`src/kit/…`), found by the
  folder name `kit`.
- Old `theme.json`, `kit/tokens.json` and `kit/slices.json` keep working and are read under the split
  files; `mosim content split-kit` moves a game over (slices into folders by their shared first word).
- Kit edits (`kit.set`) go to the kind's file; a slice's insets to its own file.
- Play › Kits shows Colors, Text styles and Fonts as tiles (each opens the kit on that tab) and a Slices
  folder: its sub-folders, then each slice drawn stretched; double-click edits the insets. The kit dialog
  has Text styles, Colours, Fonts and Slices (grouped by folder). Sizes stay in their file, no tab.

## 4. Play's file list

Scenes, Actors, Screens, Kits, Images, Audio. No Scenarios in it (no Gameplay section, no screen-kind
Scenarios mixed into Screens). Scenarios stay one click away in the Game view and in a file's `see`; a screen
whose file names one keeps its play mark.

## 5. What agents are told

The make brief and the content, play and ui skills say one thing plainly: **how something looks lives in
its file and the kit; code adds behaviour.** Concretely:

- Places are scene files, characters/objects are actor files, screens are screen files, styling is the
  kit. Code loads them and finds parts by name.
- Code must not change how a file looks when it opens (no recolouring, hiding, re-laying-out or adding
  pictures at load). Motion, effects and state changes during play are fine.
- Anything the runtime can't express yet is a gap to report, not to patch in game code.
- Write it however you like otherwise: folders, libraries, architecture are the agent's.

Next: Mosim checks, after each job, that every scene, actor and screen builds on the stage with no missing
image, slice, colour, text style or actor, and reports what doesn't (the layout lint covers screens today).

Supporting runtime changes: any look value in an actor or screen may read props or data (`"flipX": "@flip"`,
`"fill": "@edge"`, `"alpha": "@dim"`), so each placed copy can differ without code.

## 6. claw-x-crown

- Kit split into colors/texts/fonts/sizes and `slices/` folders (dialogue, popups, buttons, frames, bars,
  labels), registering the button, frame and panel images that weren't slices yet.
- The Last Night scene places actors (Vesper, Seraphine, the Tyrant, foot soldiers, brutes) instead of
  copying the same groups.
- The title's two heroes are character nodes in `ui:title` instead of rigs code adds after opening it.
- The bound fill/stroke/alpha fix in the game's `ui/nodes.ts` moves into the runtime, so screens look the
  same on the stage as in the game.
- The game's code reads the kit merged (`content.tokens`), not `kit/tokens.json`.

## Order

1. Stage page + `stage.content` + Scene view switch (Scenarios keep the game server).
2. Kit split in runtime, Rust and Kits view; slices folders with thumbnails.
3. Data scenes for loader games; actors placed in scenes.
4. File list without Scenarios.
5. Briefs and skills; stage check after jobs.
6. claw-x-crown moved over.
