---
name: mosim-game
description: Load when writing the game's docs, Direction cards, recipes or goldens, or planning the game's roadmap.
---

# Game

## Files

- `docs/` (in the game's folder, not `.mosim/`): `brief.md`, `world.md`, `gdd/*.md`, `economy/*.md`, `decisions.md`.
- `.mosim/direction/<card>.md`: short cards. The directions (`look`, `ui`, `feel`, `vfx`, `animation`, `audio`,
  `writing`, and any the game adds) say how the game looks and feels; the rules (`pitch`, `code`, `responsive`,
  `done`) say how it is made.
- `.mosim/direction/full/<card>.md`: the full direction behind each card, as long as it needs to be.
- `.mosim/direction/recipes/<card>/<id>.recipe.json`: a direction's recipes, one per kind of moment or thing
  (`recipes.md` beside this skill).
- `.mosim/direction/goldens.json`: starred examples, `[{ "ref": "ui:shop@default", "note": "...", "card": "ui" }]`.
- `.mosim/roadmap.json`: phases with their gate lines, and the release order. Each release is
  `.mosim/releases/<id>/release.md` (load the `mosim-release` skill for its format).

## Cards

Each card has two parts. The **card** goes whole into every brief that lists it, so it stays under 100 words:
frontmatter `card`, `skill` (a direction's: the line that makes agents load its skill), `goldens`, `updated`,
then the basic idea in a few bullets. Each direction is also in a skill (its tab's skill, `mosim-animation`…, or its own, `direction-<card>`), made from its card and
recipes at the start of every session (`recipes.md` beside this skill says how to keep it true). The brief adds where the full direction is. The **full direction** holds everything:
sections per topic, exact colours, sizes and timings, examples, what to avoid and why. Agents read it when their
task is about that area. The card is a true summary of it. Cards and goldens hold taste, not rule lists; hard
limits belong in kit tokens and lint. The Done card lists what every feature ships with; the release planner adds
it to every checklist.

## Learned

Learned lines arrive through `mosim direction learn <card> "<line>"` as proposals the user accepts; they land under
`## Learned` in the full direction. Each line is one sentence with its source in brackets. A compacted card keeps
its meaning, moves detail into the full direction, and stays under 100 words.

## Docs

Plain markdown, short sections, tables for numbers. `brief.md` is one page: what the game is, who it's for, the
loop. A doc marked `status: decided` in its frontmatter changes only through a new entry in `decisions.md`
(`## G14 · <title>` with date, decision, why), so the user can always see what changed and why.

## Roadmap (Plan the game)

The plan is written from the decided docs, `decisions.md` and Direction.

1. `.mosim/roadmap.json`: `phases` in order, each `{ "id", "name", "gate": [{ "text", "doneWhen"? }] }`
   (Prototype, MVP, Soft launch, Launch, Live unless the user wants others). Gate lines and their numbers come
   from the docs or the user. Then `releases`: release ids in order.
2. One `.mosim/releases/<id>/release.md` per release (`id` is the version with dashes: `v0-1`), with `phase`,
   `kind`, `status: planned`, `## Goal` (the player question it answers: "Do players come back tomorrow?") and
   `## Features` (`### <id> · <title>`, `why:`, `docs:` the docs it comes from, `board:` the design board groups or
   items it builds, from the docs' `**Board:**` lines). No tasks: each release is
   planned into tasks when its turn comes.

Each release answers one question about the game:

- **v0.1 · Prototype:** "Is the loop fun?" The core loop playable start to end on a short piece of content, with
  placeholder art and the docs' numbers. Typically 3-6 features. Gate: the user played it and said go.
- **v0.2 · MVP:** "Do players want this?" The smallest whole game: the loop plus a complete first experience (FTUE,
  progression, save, the main collection if it's a pillar, one real first purchase, analytics, settings). Around
  10-20 hours of active play, counted in play hours even when the game paces by days. Typically 10-15 features.
  Its gate plays the content start to end and measures the planned analytics on testers. `## Notes` says what's in,
  what waits and why, so the user can change it.
- **After the MVP:** releases add the rest, each answering the next player question (first week, first month,
  first season). Content-only releases are `kind: content` (no reinstall). They're sketched now and planned
  properly when their turn comes.

A feature is about one agent session of work: a whole system end to end (rules, server, screens, configs, tests),
not one screen or one rule. Content is planned as chunks the player sees ("World 2 · levels 41-80"). Features are
listed in build order; groundwork the others stand on (save, server, HUD) is a first `foundation` feature, so it's
visible in the plan.

A decided doc is the user's call: a departure from it is proposed in `## Notes` as a `decisions.md` entry. A gate
number needs a source (a doc or the user); while it's an open question, the line has no number and names the
question.

Versions: `0.x` before launch, `1.0` is the global launch. The user reads the plan in the Roadmap and changes it
by talking to the agent; changes are applied to the files.

## Reskin (a new skin)

A reskin keeps the game's code, rules and numbers and changes what the player sees, hears and reads. In the
Reskin tab the user decides a new skin with you, wide first and then one part at a time; the release that redraws
the game comes after, from what they decided. You make options and write things down; the user picks.

The skin is `.mosim/skins/<id>/`. `skin.md` is its doc: the user's words, then one `## <step>` section per step
in order (Style, World, Characters, Props, Screens, Feel, Story, Sounds, Pace). Write
what is decided there in plain words, short, so the next agent (or the release) can pick up from it. When the
user picks something in the tab it is copied into the step's folder (`look/` for the style, beside its Look card
`look.md` in the format of `.mosim/direction/look.md`; `world/`, `characters/`…) and its line lands in the
section. `before/` has a shot of every screen and Scenario as they are now; `changes.json` what the user marked
`keep` or `replace` (everything else is restyled: same size, shape and place, new look). `mosim skin show <id>`
prints the steps and what the player sees.

- **Style** is the whole game at once: each option is one mock of the game in that style (a moment of play from
  its Before shot, a screen, a popup, the world and the main characters), with a Look card and palette.
- **Each part** after narrows down: 2–3 options of one or two key things (a place, the hero and an enemy, the
  home screen and a popup, an attack and a hit, the theme song), in the chosen style, each from its old version.
  The rest of the part is made in the release to match them.
- **Feel** is how moments look and feel (hits, attacks, rewards): effect art and the feel layers of each moment,
  as the `mosim-feel` skill describes them.
- **Story** and **Pace** are written, not drawn. Once the Story section is written, the user can ask for a
  storyboard of it: a few panels in story order, one picture request each under `skins/<id>/words/storyboard/`.

Ask for pictures with the art tools (the `mosim-art` skill), each request id under `skins/<id>/<step>/` (the
style's under `skins/<id>/look/`) so the options show on that step for the user to pick. Each request is one thing
the user picks on its own (one card in the tab): two things, like the home screen and a popup, are two
requests, never one request with both. Use the Before shot or the old picture as the **layout** or **identity**
reference and the chosen style as the **style** reference. Sounds and other files to pick from go in the step's
`options/` folder. Nothing in the game changes yet.

## Get the game ready (what the player sees)

The Reskin tab shows the game by what the player sees: screens, popups, HUD, game pieces, world, effects, words
and fonts, sounds and music. Mosim finds most of it in its own
systems and by reading the game's code and files; `mosim skin show` prints the sections and what is "Unsorted"; `mosim skin before` takes the Before shots again
(the game's dev server must be running).
Your job is to make the whole game show, for the reskin and for the rest of Mosim alike, without moving anything
out of the game: the game keeps its code, files and formats, and Mosim links to them.

- Add a Scenario for each screen and popup the player reaches (the `mosim-test` skill, Scenarios), so Before shots
  can be taken of them. The game's code doesn't change.
- Then sort it in `.mosim/skins/game.json`: `{ "items": [{ "id", "section", "group", "name", "images", "shot" }] }`.
  An id `mosim skin show` prints sorts or renames that tile (`ui:shop` into `popups`, `folder:assets/enemies` into
  `pieces` with group `Enemies`); a new id adds a tile, with a few of its images. Sections: `screens`, `popups`,
  `hud`, `pieces`, `world`, `effects`, `words`, `sounds`, or `hidden` for what the player never sees.
  Groups use the game's own words (Enemies, Cards, Cars, Symbols).
- Give pieces, world and effects a `shot` too: the Scenario where the player sees them in the game (a boss in the
  boss fight), so a reskin can see each one in place. Add a Scenario when none shows it.
- Done when `mosim skin show` has nothing left under "Unsorted" and `mosim check` passes. Then run
  `mosim done`.
