---
name: mosim-intake
description: Load when studying other games the user brought (a finished study, an app, videos, links) or asked to find, into .mosim/reference/, or when copying a game the user brought in as our game.
---

# Intake

Intake has two jobs; your task says which is yours. A **study** learns other games and decides nothing
about ours (below). A **copy** makes a game the user already has into this game ([Copy a game as
ours](#copy-a-game-as-ours)).

## Study other games

A study leaves what was learned about the games the user pointed at (or asked to find) in
`.mosim/reference/<id>/`: what each game is, system by system, with numbers, tables, shots and feel.

A study decides nothing about our game and writes nothing in `docs/`, `.mosim/direction/` or `.mosim/content/`. What to
take from a reference (copy it, twist it, or do our own) is the next step, Design, where the user sees
the game drawn as a board and approves it. The study's notes are what Design draws from.

### How `.mosim/` is laid out

```
.mosim/
  reference/<id>/      one folder per reference: a game, a video set, a study's decoded material.
                       Mosim lists every folder here as a source; `source.json` (written by Mosim for
                       what the user brought) is optional for yours.
  design/              the next step's board (not yours)
  direction/  content/   our game: written after Design, not by you (so is `docs/` in the game's folder)
  local/               Mosim's own (sessions, index): leave it alone
```

### What the user brought

The task lists it: their words, and the files, folders and links they gave, where they are. Mosim
hasn't copied, sorted or read any of it. Bringing references in is part of the study:

- **References go in `.mosim/reference/<id>/`**, everything Design needs from them, so the project
  holds its own material. `cp -cR` on macOS clones big folders for free and in seconds.
- **A link to a game** (a store page, appmagic, a wiki, its site, a web game): `mosim ref fetch <link or
  source>` gets the app. It finds the game on Google Play and the App Store and tries the
  free ways first; a web game with no store app (Poki, itch.io) has its files saved instead. Each copy
  becomes its own app source to decode. If a line says `ask` (an account, a phone, the file), the user
  does that part; passwords stay with them.
- **An app, a web game, videos, links.** `mosim ref decode <source>` is free; a
  big app takes minutes.
- **A finished study of another game.** Its decoded material (guides, catalogs, exports, tables,
  shots, UI, animation, audio, story) goes in whole.
- **The user's own design docs** are our game, not a reference: leave them where they are; Design
  draws the board from them.

### Find games like it

When the task says to find games first (the user brought only an idea), the agent proposes 3–5 games like it,
each with a line on why and a store link, and the user says which count. Those are fetched
(`mosim ref fetch`) and studied. With no fit, the user goes to Design without references.

### What a study looks like

```
.mosim/reference/<id>/
  notes.md              what the game is, who it's for, how it earns, its loop, in a page
  systems/<system>.md   how each system works, with numbers in tables and where each comes from
  shots/ media/         screenshots and contact sheets worth looking at
  mockups/<screen>.html its key screens redrawn as mockups, when asked (the mockup guide)
```

The user reads all of it on the game's page in Study, which fills in live while you work:

- **X-ray** (`xray.json`): the nine areas of a game (`loop`, `economy`, `progression`, `look`, `ui`,
  `feel`, `audio`, `story`, `monetization`), each lighting up as you learn it. Write it as you go, so
  the user watches the game come apart instead of waiting for the end. Every fact names where it came
  from; what you looked for and didn't find goes in `missing` (it shows as "not measured").

  ```json
  { "now": "Reading the shop",
    "areas": { "economy": { "status": "learned", "summary": "Stars earned, gems bought.",
                            "facts": [ { "text": "Cheapest hat 200 stars", "cite": "TbHat" } ],
                            "missing": ["How long the top hat takes to afford"] },
               "monetization": { "status": "reading" } } }
  ```
- **Screens, Systems, Numbers, Feel** show what tools decoded, your `systems/` pages, and your
  `feel-map.json`.
- **Characters** are the skeletons tools decoded (`anim/spine/export/`); `characters.json` names them
  (`{ "<rig folder>": { "name": "Cloud kid", "role": "player" } }`).
- **Bring to my game**: the user picks Skip, Idea or Copy per area (`picks.json`, theirs). Copy uses
  your `mapping.json` and `feel-map.json`, so tools move the exact numbers.

Numbers go in tables, as the source has them, with where they come from (`**Ref:** <file or table>`).
How the game earns (ads, purchases, prices, offers) and how it does (store ratings, installs, ranks, with
their source) are worth a section: Design weighs them.

### Tools

- `mosim ref status [source]`: what each source is and how big. `mosim ref decode <source>`.
- `mosim ref fetch <link|source>` gets the app (`--platform android|ios|web`, `--version`, `--via <way>`;
  `--ways` lists the ways and how they did lately). An iOS copy is FairPlay encrypted: its art, data,
  text and audio read fine, its code doesn't.
- `mosim ref phone open|pull|status <source>`: many games (most gacha games) download their art and
  data only after they open, so a decoded app holds just its title screen. `open` starts a store-style
  Android phone on this computer in a window, installs the app source and opens it; the user signs in
  there and lets the game download (check with `status`). `pull` copies what it downloaded into
  `.mosim/reference/<source>/device/`.
- Tables: `mosim ref table <T>`, `mosim ref sql "select … from \"TbItem\""`, `mosim ref find <word>`,
  `mosim ref uses <value>`, `mosim ref digest <slug>`.
- `mosim ref spine <file|folder>`: when a game's Spine skeletons are 3.8 binaries (`.skel` whose first
  bytes name `3.8.x`; Arknights and Unity games of that age), turns each into Spine 3.8 JSON beside it,
  which Mosim's rig, the demo packer and Spine viewers read.
- `mosim ref unity2d --out <dir> <bundle|folder>...`: when a Unity game animates its characters without
  Spine (sprites on bones, flipbooks, parts switched on and off), turns each animated character into
  Spine 4.0 JSON, atlas and images in its own folder (`--unity <version>` when the bundles' is stripped).
- `in/` and `raw/` can be huge.
- `mosim doctor` checks the tools intake uses; `--install` sets up the research Python.

### Finishing

Code from a source stays unrun. A study ends with `mosim done` when it is in.

## Copy a game as ours

The user wants a game they already have (often their own, often an older Mosim project) to become this
game: same code, numbers and content, under our name. They reskin or change it afterwards, with Mosim.
A copy brings it in and sets Mosim up around it, so every part of Mosim shows it: it runs in
Scene and Play, its docs, Direction, roadmap and releases read, its content opens.

- **The game goes in the project root**, as it is: code, assets, tests, tools, its own notes. Copy whole
  (`cp -cR` clones for free), leaving out what is built or installed (`node_modules`, `dist`, `.git`) and
  secrets (`.env*`: tell the user which ones it needs). Use our name where the player or the tools see
  it (package name, title, ids, save keys); internal code names can stay.
- **What Mosim knew about it comes too.** A source with its own `.mosim/` may be from an older Mosim with
  another layout (`mosim.json`, `game/`, `ui/`, `art/`…). Read what is there and put each thing where
  this Mosim keeps it, in the format of that section's skill: `mosim-game` for docs, Direction and the
  roadmap, `mosim-release` for releases. The game's content stays the game's: a game on `@mosim/runtime`
  keeps its `.mosim/content/` and the runtime; anything else keeps its own files (the `mosim-content` skill
  has the formats Mosim opens on their own). The game was decided already: its docs are `status: decided`. Its references go to
  `.mosim/reference/` whole.
- **`.mosim/project.json`** says how Mosim runs and checks it: `engine`, `run` (`client`: the command and
  port that serve the game, so Scene and Play open it; a backend it needs gets its own entry), `gate`
  (its typecheck, tests, build), `design`, `assets` folders, `docs`.
- **It runs here.** Mosim adds its own link when it runs the game,
  so nothing goes into the game for that; fonts or sheets the game loads in its own boot go in `mosim.boot.ts` too.
- `mosim check` passes, or you tell the user what is left.

A copy ends with `mosim done` when the game runs in Mosim.
