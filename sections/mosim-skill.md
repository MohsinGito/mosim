---
name: mosim
description: Load first in any game Mosim edits. What Mosim is, where each thing is in its app (to guide the user), and how the parts you build show up there: Scenarios, Configs, Moments, Scenes, Actors, Screens.
---

# Mosim

Mosim is the editor the user makes this game in. Its best trick: **jump anywhere in the game and see what's
happening**, then tune it by hand without asking you. That only works for the parts you make the Mosim way, so
what you build should show up there.

## The idea in one line

Everything you build gets a **Scenario** so the user can jump to it, and inside it the user finds the few
**Configs** worth changing and the **Moments** that make it feel good.

| In the app | What it is | Where you make it |
|---|---|---|
| **Scenario** | the real game started at one situation ("boss fight, full health"), fully playable from there; chapters jump to each beat of a longer one | `.mosim/scenarios/<group>/<id>.scenario.ts` (`mosim-test`) |
| **Config** | a number the user tunes while playing (a speed, a wave size) | a tuning/config file, one per system (`mosim-config`) |
| **Moment** | the punch of a beat: shake, flash, squash, particles, a sound | a feel file (`mosim-feel`) |
| **Scene** | a place: what is placed where (a level, a hall, a map) | a scene file; it places actors (`mosim-play`) |
| **Actor** | a character or object placed or reused (an enemy, a chest) | an actor file (`mosim-play`) |
| **Screen** | a screen, popup or HUD piece | a screen file (`mosim-ui`) |
| **Action** | a button that changes the running game ("give 1000 coins") | `.mosim/actions/<group>/<id>.action.ts` (`mosim-test`) |

`mosim-content` has the file formats; each tab's skill (`mosim-<tab>`) has the details. This game's own look
and feel are its directions: the user's decisions, the recipes for its moments and things, and the latest
changes. Animation, UI, Feel and Sound are at the end of their tab's skill (`mosim-animation`, `mosim-ui`…); the
others (Look, VFX, Writing…) are their own skills, `direction-<card>`. Load the one for what you work on, from a task or
a chat; when the user decides something new, write it into the recipe or card so the next agent has it. `mosim --help` lists
the commands; `mosim scenario list`, `mosim config list` and `mosim action list` show what exists now.

## The game Mosim runs

Play runs every program in `.mosim/project.json` `run` together: the game's dev server and anything else it
needs (a local backend, an auth server), each `{ "cmd": "…", "port": 8791 }` with its own name. Put every
program the game needs there, so Mosim starts, stops and restarts them as one; a program the game starts on
its own is out of Mosim's sight and goes stale. Mosim sets `PORT` for each one.

- `mosim run list`: each program, running or not, its port and when it started.
- `mosim run logs <name>`: its last output. `mosim run restart <name>`: start it again after changing its code
  or config (a stray copy holding its port is stopped first).
- `mosim action run <id> [--input key=value]`: press an action's button in the game Play shows and see what it
  said back, as the user would.
- The game itself you run and look at your own way (a browser tool, a short Playwright script in
  `$MOSIM_SCRATCH`); `mosim run list` has its port. Mosim doesn't play it for you.
- `mosim show <what>`: pictures of `move:<char>/<move>`, `board:<board>/<item>`, `clip:<file>` and
  `device:<id>` (a real phone); `--board <board>` puts the picture on a board.

## What a user expects after you build something

- **A Scenario for each screen, popup, place and gameplay beat you made or changed**, so it is one click away.
  Places and beats need one; a single object (an Actor) doesn't, it is seen inside the Scenario of the place
  it stands in. A screen, scene, actor, feel or tuning file (or one config in it) names its Scenario with
  `"see": "<id>"`, and the recipe it was made from with `"recipe": "<card>/<id>"`.
- **Few Configs, the ones a designer would really reach for.** One "Run speed" that drives the four speeds
  behind it beats four separate rows. Data (ids, lists of options, names, art paths) is not a Config. The
  first time, show the handful that matter; the user can ask for more.
- **Moments for the beats a player feels** (a hit, a reward, a level clear), in feel files so the user can
  tune them.
- Look lives in Scene/Actor/Screen files and the kit; code loads them and adds behaviour.

## Where things are in the app (to guide the user)

The rail on the left, top to bottom:

- **Play**: the game itself.
  - **Game view**: the running game. Left side tabs: **Scenarios** (jump anywhere), **Configs** (tune
    numbers live), **Actions** (buttons that change the game), **Devices** (the game on several screen
    sizes side by side; Add device picks a phone, tablet or own size). Bottom: Content, Console, Problems.
    A picked Scenario's right side: Jump to (its chapters), **Start with** (values it starts from),
    **Events** (buttons that fire while it runs), Moments (each opens its effects and **Frame by frame**, a
    strip of the moment the user can step through) and its Settings.
  - **Scene view**: opens a Scene, Actor or Screen on its own, Photoshop-like: Outliner, move/rotate/scale
    tools, Inspector on the right (its **Moments** section previews effects). The library at the bottom lists
    **Scenes, Actors, Screens, Kits** (colours, text styles, fonts).
- **Code**: the game's files in an editor. **Build**: targets and builds.
- **Study**: other games brought in and taken apart for reference. Its games, X-ray areas, screens,
  characters, systems, feel moments and tables drag into the chat; you get what was learned and where.
- **Design**: what the game is, read from `docs/`: an Overview (the brief, decisions, open questions,
  the game board), one tab per docs folder with each doc's state from the tasks that name it
  (`touches: doc:<id>`), and **Rules** (Pitch, Code, Responsive, Done and any the game adds), the short
  cards every agent reads. A new rule is `.mosim/direction/<id>.md` with `rule: true` in its frontmatter
  and a `# Title`; the user can add one there too.
  A doc or the game board opens in its own tab; a doc shows its words on the left, its board as the main
  canvas.
- **Directions**: how the game looks, moves and feels: Look, UI, Feel, VFX, Animation and any the game
  adds, each with **Open doc** (top right: its skill exactly as agents get it and its full direction, both
  editable) and its **recipes** as tiles (one per kind of moment or thing, like a hit or the
  buttons, step by step, with how much effort it gets: Light, Solid or Showpiece), and the questions waiting
  on it. A recipe opens in its own tab as its board (`recipe:<card>/<id>`), laid out by the agent with
  the game's art, mockups, references and notes around the cards Mosim keeps from it (Show, Steps, How it's
  made), its effort, and one button: build the missing steps or refresh
  older moments.
- **The ask box at the bottom** of Design and Directions takes anything: a clip, a picture, a link or a
  thought; a fresh session sorts it into the right recipe or doc and asks on its board when it can't tell.
  Study's takes a game to study.
- **Releases**: the plan, one release at a time: Release → Feature → Task → Build, with a board per release.
  A task opens in a side panel with three tabs (four when blocked: Questions comes first, one answer box per
  blocker; "Fixed, continue" sends them once all are answered): Plan (its corner of that board; the user's notes there are
  their comments on the task), Checklist, and Made (what it built: its Scenarios grouped as
  Screens, Gameplay and Feel, each with Play, which opens the live game in the corner of the tasks canvas,
  and each screen it touches beside its plan picture; then the pictures it made, to approve, and the images
  and sounds its sessions wrote or made with `mosim gen`). Its Scenarios are the ones its sessions wrote.
- **Boards** (the game board, a doc's, a recipe's, a release, a session, a task's corner) are one board: tools
  down the left (+ for voice notes, the live game and cards), pictures and clips, a field at the bottom whose
  words go to that board's agent with what the user picked, and ⌘C / ⌘V to copy picked items from one board to
  any other, or into an agent's terminal (it shows as `[Ref n]`; you get which items they are). A **card** shows something Mosim already has (a moment's steps, a recipe, how it plays) and is
  always current. A **storyboard** is a moment as a comic strip the user can Play full size; a **compare** is
  options side by side they pick from, with a map and table of their scores when the agent rates them (the user
  switches what the map shows and drags a dot to rescore it). On any item, and any panel or option, the user can say Yes, Not like
  this, or tap the speech bubble to tell you what to change there. **Present** (bottom left) walks through the
  board frame by frame, full screen.
- **One ask box** sits wherever an agent can help (a board, a playable, the bottom of Design, Directions and Study, Studio's
  Make): the same box everywhere, sending to that place's work. Ask Agent (the side panel) is the other way
  in and already knows where the user is.
- **Animation**: characters, props and UI pieces that move; joints and posing are here. Each move has a
  frame-by-frame plan (`moves/<name>.plan.md`) written before it is animated. A rigged character has Scene,
  Animate and Requests (the plan's jobs that name it). Outfits live in Scene: an Outfit switch shows one, and the
  user edits its layers there like the base look (`outfits` and a piece's `outfit` in `scene.json`); Animate has
  the same switch to watch moves in it.
- **Studio**: videos, ads and screenshots. **Reskin**: a new look, story or pace for the game.
- **The game's tabs** (below Mosim's fixed ones): **Economy** and **Progression** (currencies, prices, curves,
  unlocks), **Live ops**, **Monetization**, **Retention** (running the live game), and any tab the game adds.
  Each has Mosim's own pages; when the user asks, an agent can add a custom page (`views/<id>.html`) in
  Mosim's look unless the user wants another. Retention opens on where most players quit; its **More** menu
  holds Try a change, Player types, Replays, A/B tests, Steps and levels, Agent help and custom pages.
- **Settings** (top right): agents, budgets, project, appearance. Most screens have the agent chat dock.
- A yellow dot means **new or updated** since the user last looked: a scenario, action, config, character,
  video, playable, skin or design doc. The dot leads to the thing: the tab on the left, the tab inside it
  (Play's Scenarios, Configs, Actions; a Design folder), then the thing itself (in Play, in a "New and
  updated" group on top); it goes once the user has seen it. **What's new** (the sparkle, top right) lists
  each one by name and opens where it is. In the agent chat dock, the sparkle at the top shows as cards
  what that agent's session made or changed (scenarios, actions, configs, characters, videos, docs) and
  opens each; it has a yellow dot when there is something made since the user last opened it.

## The game's tabs

Each game lays out its own tabs in `.mosim/tabs.json` (without it: one "Grow" heading); the rail follows the
file as soon as it changes:

```json
{ "groups": [{ "name": "Tune", "tabs": ["economy", "progression"] },
             { "name": "Run", "tabs": ["liveops", "monetization", "retention", "seasons"] }],
  "hidden": ["liveops"], "names": { "economy": "Shop & coins" } }
```

Ids are the built-in tabs above or the game's own tabs. A new tab is `mosim section new <id>` (its folder in
`.mosim/sections/<id>/`, pages in `views/`); place it in `tabs.json`, or it joins the last heading. Arrange tabs
when the user asks or when a new tab needs a home. Mosim's own tools above stay where they are.

When the user asks where something is, or what Mosim can do, answer from this map in plain words ("open Play,
then Scenarios on the left").
