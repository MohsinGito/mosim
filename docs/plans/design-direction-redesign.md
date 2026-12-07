# Design and Directions: one board, one look sheet

Status: steps 1–2 built · 2026-12-02 (approval is the board's `planned.json`, not a separate `approved.json`)

## Why

The user never opens Design or Directions: both feel too complex. Design is a fixed, Mosim-drawn "journey"
with about 100 clickable things on a normal board: hover tools on every item, approval per item and per panel,
locks, re-approval states, two modes, and a pan/zoom bar with 9 controls. Directions puts one card behind three
layers (poster tile, popup, doc page), keeps two texts per card, and has a raw token panel with 20 to 60
inputs. The same look, feel, sound and words show in both tabs.

There's also a deeper problem. The agent can't really show anything: it fills in data, and Mosim draws grey
wireframes and fixed cards from it. The plan and session boards already work the better way. The agent makes
real mockups in the game's look, and the user points at any part of one to comment or taps a choice inside it.
This plan moves Design and Directions onto that.

Rules it follows: minimal UI (one row: name, plain tabs, one button); the agent does the work; no checks or
gates on the agent's work (it has `mosim board status` and `board shot` to look at what it made); everything
stays in `.mosim/`.

## What the user sees

### Design

The header is one row: **Design**, tabs **Board · Docs**, and one button that changes with the state.

| State | The one button |
|---|---|
| Empty board | **Draw my game** |
| Being drawn | the agent's chat is open in the dock; no button |
| Drawn, not yet the game | **This is my game** (writes the docs and Directions) |
| Board changed since the docs | **Update the docs · N changes** |

The board is the same free board as a release's plan board and a session's board: the same canvas, tools
(Move, Note, Text, Draw, Arrow, Picture, From game, Talk), pointing inside mockups, choices inside mockups,
questions with tap answers, and undo. There are no sections, panels, locks, per-item approval, modes or
"Make it real" buttons.

The agent lays the game out as a map, a graph on the canvas, in its own words:

- **The idea** (pitch and pillars) sits in the middle.
- Branches lead out to how it plays, who you meet, where it happens, how it earns, and how it looks, feels,
  sounds and talks.
- How it plays is a chain of real mockups joined by arrows, in the order the player meets them, looping back
  where the loop does.
- Who you meet and where it happens are painted pictures.
- Each branch is a named group.

It's drawn with the board's own notes, mockups, pictures, arrows and groups, so it needs nothing new. The
skill's `board.md` guide describes this map as a starting shape, not a rule. Choices are shown as options to tap
(inside a mockup, or as a question). Art comes from the art agent when the agent wants it; the user doesn't
press anything to pay for it.

"This is my game" approves the board as a whole. Nothing is approved piece by piece. Later changes show as
"N changes", the same way a plan board shows what changed since tasks were made.

### Directions

The header is one row: **Directions**, tabs **Look · Rules**, and one button, **Ask for a change** (opens the
dock with the agent).

- **Look** is one page, the game's look sheet (`.mosim/direction/mockup-kit.html`, the same kit every mockup
  starts from). It shows the colours, type, buttons and panels from the game's real art, a sample screen,
  sounds to play, a feel demo, and sample lines. It's an agent-made HTML page shown full size. The user clicks
  any part to comment, or taps choices inside it. The agent keeps it up to date.
- **Rules** is the cards as a plain list: each card's title and its short text, editable in place. The
  "N waiting" lines the agent learned show here only, each with Keep or Skip. The starred examples (goldens) sit
  under the card they belong to. The "Full direction" moves out of the UI: it stays a file agents read.

Gone from the tab:

- the poster, the tile popups and the separate doc pages
- the "Shorten (N words)" step
- the kit number panel (the UI tab's kit already has it)
- the "Under the hood" checks dialog (moves to Settings, or goes)

## Files

```
.mosim/design/board/            the design board, same format as a plan board
  items/<id>.json  mockups/  media/  sketches/  positions.json
  approved.json                 item id → hash when the user pressed "This is my game"
.mosim/direction/<card>.md      unchanged (the cards every brief reads)
.mosim/direction/full/<card>.md unchanged (agents read it; no longer shown)
.mosim/direction/mockup-kit.html  the look sheet (already in the mockups skill)
```

`board::dir_of` gains the design board key (`design`). `mosim board status design`, `board shot design <item>`
and `board place` work as on any board.

## What must keep working

- **Briefs** read `.mosim/direction/<card>.md` and goldens: unchanged.
- **Docs job**: `docs_task` reads the board's items (all of them, or what changed since `approved.json`)
  instead of approved sections. The skill says to name board items in the docs, as now.
- **Retention's playtime mark** (`design/mark.rs`) reads it from the Pitch item now. It moves to the docs
  (the docs job writes it into the brief doc, where `mark.rs` reads it).
- **Reskin** (`skins.rs`) reads the board's characters and places. It reads the board groups by name, or the
  world doc.
- **Roadmap Journey and "Built in" chips** come from release features' `board:` lines naming design frames.
  `board:` names design board groups instead. The Journey view leaves the Design tab: the Roadmap shows
  releases on its own.
- **Comments tray**: pointing and comments go through the same comment flow as the other boards.

## Old boards

A game that already has a design board keeps its docs and Directions untouched. On first open, Mosim converts
the old board once:

- notes become notes
- images become images
- each frame becomes a picture of its wireframe (rendered once), grouped by its old section
- approval carries over: an approved old board counts as "This is my game"

## The agent side

- `sections/design/skill.md` is rewritten short: what the design board is for (the user sees the game before
  it's written), the core of a good one, then guides beside it: `board.md` (drawing the game) and `docs.md`
  (writing the docs and Directions from the board). Board mechanics stay in `mosim-board`, and mockups in
  `mosim-mockups`.
- The per-turn design checks (`design/check.rs` feeding errors back) are removed.
- The docs job also makes or updates the look sheet from the board's look, feel, sound and words.

## Steps

1. **Design board on the shared board.**
   - Add the design key.
   - Convert old boards.
   - Swap the Design tab's Board view for the shared canvas with the one-button header.
   - Rewrite the design skill.
   - Move `docs_task`, the retention mark and reskin onto board items.
   - Drop the journey code from the Design tab and the design checks.
2. **Directions: Look and Rules.**
   - The look sheet page with pointing and choices.
   - The Rules list.
   - Remove the poster, the popups, the doc pages, the kit panel and Under the hood.
3. **Docs tab** (later, its own plan). Its Read/Edit/Source modes and decision buttons need the same treatment.

## Open questions

- Should "This is my game" also start planning the roadmap, or stay a separate step?
- Does the Roadmap keep a journey picture of its own, or just its release flow?
