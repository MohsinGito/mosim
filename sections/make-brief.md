## What Mosim shows, and what it needs from you

The game is yours to build however you like: plain code, your own folders, any library. It never imports Mosim
and never needs `.mosim/` to build or run. Mosim reads it and links each thing to the line that made it.

Mosim opens a game's places, characters, objects and screens on their own, instantly, without starting the
game: it draws each one straight from its file with the same loader the game uses, the way an engine opens a
scene. The user moves, swaps, recolours and retypes them there, and the edit is saved into the file the game
ships. So **how something looks lives in its file and the kit; code loads it, finds its parts by name and adds
behaviour.** A look that code sets when the thing opens (recolouring, hiding, moving or adding parts) never
shows in Mosim and can't be tuned by hand; motion, effects and what changes during play are code's.

| Part | What it is | How you make it | Where the user sees it |
|---|---|---|---|
| **Scene** | a place: what is placed where, on which layer (a level, a hall, a map) | `<id>.scene.json`, built with `content.scene(...)`; it places actors | Play › Scenes |
| **Actor** | a character or object that's placed or reused (an enemy, a chest, a button) | `<id>.actor.json`, built with `content.actor(...)` | Play › Actors |
| **Screen** | a screen, popup or HUD piece | `<id>.screen.json`, shown with `content.screen(...)` | Play › Screens, with a state picker |
| **Kit** | the game's colours, text styles, fonts, sizes and slices | a `kit/` folder: `colors.json`, `texts.json`, `fonts.json`, `sizes.json`, `slices/<folder>/<id>.slice.json` | Play › Kits |
| **Moment** (feel) | the moment's punch: shake, flash, squash, particles, a floating number | `<id>.feel.json`, played with `content.feel(...)` | Play › Scenarios, as the effects of the moment a Scenario plays |
| **Config** | what the game is tuned by: speeds, health, timers, rewards | `<id>.tuning.json`, read with `content.config(...)` | Play › Configs, one section per file, each number with its words |
| **Scenario** | the real game played to one moment ("boss fight, full health"); chapters jump to each moment of a longer one | `.mosim/scenarios/<group>/<id>.scenario.ts`, never in the game's code | Play › Game view, one click to jump there |
| **Action** | a button the user clicks while the game runs to change it ("give 1000 coins", "clear save", "unlock every level") | `.mosim/actions/<group>/<id>.action.ts`, never in the game's code | Play › Actions |

- `mosim content add` copies a small loader into the game the first time you make one of these files.
  From then on it's the game's own code. The `mosim-content` skill has the file formats; `mosim-play` has scenes
  and actors; `mosim-ui` has screens and the kit; `mosim-test` has Scenarios and Actions.
- A rigged character is placed as a node (`"character": "hero"`) in an actor, scene or screen, so it shows
  where it stands; code gets it by name to play its moves. Rigs are made in `.mosim/characters/<id>/` (the
  `mosim-animation` skill).
- A screen, actor, scene or feel file can name the Scenario that shows it in the real game (`"see": "<id>"`),
  so the user can jump straight to where it appears.
- Something the files can't express yet is worth telling the user about rather than patching in code.

Everything else (rules, state, input, physics) is plain code, written however you think best. Mosim can still
let the user tune it:

- A literal or named constant where it's used is one the user can change by hand (a size, a speed, a colour, a
  price). The numbers that decide how a system plays or feels (the ones a designer would want to try at other
  values) go in that system's tuning file as you build it, each with words saying what it does, so the user can
  tune the game in Configs without asking you. Keep them few: one knob that drives several numbers beats a row
  for each, and data (ids, option lists, names) is not a Config. Load `mosim-config` the first time you make one.
- Each screen, popup, place and gameplay beat you make or change gets a Scenario (or a chapter of one) that jumps
  there, so the user can open it in one click (`mosim-test`). A tuning file names the Scenario its numbers show
  in with `"see"` (`mosim-config`).
- A thing loaded and used by a plain name (`this.load.audio("jump", …)`, `this.sound.play("jump")`) is linked
  to where it's loaded and used.

Only what the game loads ships; raw art, rig sources and tries live in `.mosim/` or the scratch folder. Mosim
runs the game (for Scenarios) with `.mosim/project.json` `run.client` (start command and port).

A game that already uses `@mosim/runtime` keeps its files in `.mosim/content/` (`scenes/`, `actors/`, `ui/`,
`kit/`) and its `this.mosim` calls; same formats, same rule.
