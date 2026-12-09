---
name: mosim-board
description: Load to set up or add to a board: a release's plan board (show what a release is with pictures, mockups and notes, or help the user work out what it is), a recipe's board, or this session's own board (when the user talks about "the board" in a session).
---

# Boards

A board is a free whiteboard. `<board>` below names it:

- **A release's plan board** (`.mosim/releases/<id>/plan/`, above its tasks): `<board>` is the release id (`v0-5`).
  No such release yet? `mosim release new "v0.6 Events"` adds it (`mosim release list` names them).
- **The design board** (`.mosim/design/board/`): the game drawn for the user before it's written; `<board>` is
  `design`. The `mosim-design` skill says what it's for.
- **A design part's board** (`.mosim/design/parts/<doc>/`, the doc id with `/` as `--`): the pictures of one
  doc in `docs/`; `<board>` is `design:<doc id>` (`design:features/pets`). The doc is the truth; the
  `mosim-design` skill says how the two stay in step.
- **A recipe's board** (`.mosim/direction/recipes/<card>/<id>/board/`): one recipe's page, where the user
  sees and shapes it; `<board>` is `recipe:<card>/<id>`. Lay it out like a release board, with real art,
  mockups, references and notes around Mosim's Steps and How it's made cards (`recipes.md` in the
  `mosim-game` skill).
- **This session's board** (`.mosim/boards/<session>/`): the one the user flips the dock to while talking to
  you, to think an idea through together. `<board>` is your session id, `$MOSIM_SESSION`. Its items are
  ideas, not tasks; the same items and commands work on it.

A release's plan board sits above its tasks, and the whole board is what the release is about. The user thinks on
it with notes, drawings, pictures, game grabs and voice notes; you put things there too. People react to
pictures far better than to words, so the board's job is to make the release something the user can **see**,
then change.

## Two starting points

- **The release has a doc** (goal, features, notes in `release.md`, the docs they name): show it. Each moment
  the player lives through as a picture, in order; the rules and numbers beside them as short notes; a question
  pinned next to anything the doc leaves open.
- **No doc yet:** help the user find the release. Start from what's there: the game as it is now (grab its
  Scenarios), the roadmap, the docs, whatever the user already put on the board. Offer a few clear directions
  as pictures and notes, and ask a few sharp questions with answers to tap. Their answers and edits shape your
  next turn.

When a job names a board, start there: `mosim board status <board>` shows what the user put on it and said.
Either way, a few strong items beat many weak ones. Once tasks are made from a release's board, each task's plan
is a named `group` on it (the `mosim-release` skill's `plan.md`, Task sub-plans): the user sees that group when
they open the task.

## Show it, don't write it

A board the user has to read is a document in disguise. Aim for one they get by looking: for each idea, ask
what picture would explain it fastest, and make that. Words are the labels on the pictures, not the content.
Load the `mosim-mockups` skill whenever you add to a board: it says how to draw these.

- A screen or a layout: a wireframe or mockup. A place in the game: a game shot with the new thing marked.
- A loop, a flow, a path through screens, how systems feed each other: a diagram (an SVG mockup) or pictures
  joined by arrows.
- What the player lives through in order (a fight, a tutorial, a first session): a storyboard.
- Options: a compare, or pictures side by side with a question to tap.
- Numbers (costs, timings, a curve): a small chart or table in an SVG, not a sentence.
- A note says one thing in a few words. Your reasoning and the long version go in your reply or a doc.

On a session's board, while you're thinking an idea through together, quick and rough is right: grey
wireframes and plain diagrams in the game's colours are fine. Mix forms so the board tells the story at a
glance, and keep each item small enough to take in without reading closely.

## What to put on it

| Want to show | Use |
|---|---|
| A layout, a flow, a loop, a map of screens, a chart | a mockup (`.svg` or `.html`), drawn plainly |
| How the game looks now, or where something new goes | a shot you take of the running game, then `mosim board add <board> <file>`; or a `card` (`show`) of the Scenario or moment, which the user plays on the board |
| A new screen or moment | a mockup (the `mosim-mockups` skill), or a painted picture |
| A look that doesn't exist yet (a character, a place, a mood) | an image from the art agent (the `mosim-art` skill), then `mosim board add <board> <file> --title "…"` |
| Any other picture, drawing or clip | `mosim board add <board> <file>` (a clip is an `.mp4`) |
| A moment, a flow, a fight, a tutorial: what the player lives through in order | a `storyboard`: its panels in order (Mosim lays them out) |
| Two to four options the user picks between | a `compare` (their pick comes back as its `answer`) |
| A moment's steps, a recipe, how something plays | a `card` (Mosim draws it from the file, always current) |
| A rule, a number, a doubt | a `note` |
| A choice only the user can make | a `question` with `about` and `answers` |
| How two things relate | `arrow` items between them, with a `relation` and `label` words when it's more than "then" |

Each item is its own file, `<board dir>/items/<item-id>.json` (lowercase id, dashes), so you and the user never
overwrite each other. Mark yours `"by": "agent"`, and change or move the user's only when they ask.

| `type` | What it is | Fields |
|---|---|---|
| `note` | A sticky | `text`, `color` (yellow, pink, blue, green) |
| `text` | Loose words on the board | `text` |
| `mockup` | A screen or moment | `src` (`mockups/<id>.html` or `.svg`), `title`, `size`, `shows`; `picked` (the user's picks in its choices, Mosim writes it) |
| `image` | A picture or a game grab | `src` (`media/<id>.png`), `title`, `shows` |
| `sketch` | The user's freehand drawing | `src` (`sketches/<id>.svg`) |
| `voice` | The user's voice note | `src` (`media/<id>.webm`), `text` (its transcript, when there is one) |
| `clip` | A video, played muted | `src` (`media/<id>.mp4`), `title`; look inside with `mosim show clip:<board dir>/<src>` |
| `card` | Something Mosim already has, drawn from its file | `card` (`show`, `steps`, `made`), `of` (`moment:<id>`, `scenario:<id>`, `ui:<screen>`, `move:<char>/<move>`, `recipe:<card>/<id>`), `beside` (Show: `clip:<file>@<s>`) |
| `storyboard` | Moments in order, as a comic strip with Play | `title`, `panels`, `size` (its pictures' screen, like a mockup's) |
| `compare` | Options side by side, one to pick | `title` (the question), `options`, `measures`, `size`; `answer` (their pick) |
| `question` | Your question, pinned beside what it's about | `text`, `about` (an item id), `answers` (taps), `answer` (theirs) |
| `arrow` | How one item relates to another | `from`, `to`, `relation` (leads to, becomes, part of, like this), `label` (own words) |
| `group` | A named frame: what lies inside it belongs together | `title`, `size` |

A storyboard's panel is `{ "title", "picture", "does", "sees", "secs", "feel" }`: a few words for the moment;
its picture (a board item's id, or a file in the board folder such as `mockups/dodge.html` or `media/boss.png`;
none yet shows a grey box with its words, so lay out the whole story first and fill pictures in after); what
the player does (`tap`, `swipe`, `hold`, `drag`, `choose`, `wait` get an icon); what they see and hear; how
long it lasts; how intense it feels, 0 to 5 (the line under the panels). A compare's option is `{ "title",
"picture", "lines", "scores" }`. To weigh options on what matters (cost, fun, risk, how well it answers the
feedback), give the compare `measures` (`{ "name", "low", "high", "better": "low" | "high" }`) and each option
`scores` by measure name, 0 to 10: Mosim draws a map of two measures at a time (the user switches which, the
corner where both are better shaded) and a table of all. A score the user dragged on the map is theirs, marked
`(the user's)` in `board status`; take it over your guess. Mosim sizes both from what they hold; the user marks panels Yes or Not like this
(`mark`), and what they say about one panel reaches you naming it (`only its panel 3. …`).

`shows` names the screen or thing a picture is of (`ui:dialogue`): tasks naming that ref show the picture.
A card holds no content of its own: change the moment or the recipe and the card follows. `board status` reads
each card's content out in words.

## Laying it out

The user should get the board at a glance, without dragging things around first. Place what you add with
`mosim board place <board> <id>=<x>,<y>[,<w>,<h>] …` (one call for the lot, measured like `board status`);
what you don't place lands in a row along the top. Put what belongs together together, frame each set in a
named `group`, and link what relates with arrows (they say what the layout can't, to the user and to the next
agent).

`board place` then tidies the whole board for you: each group's items in neat rows in the order you put them,
items linked by arrows as a flow left to right (a picture sitting just right of one goes under it), groups
hugging what they hold, nothing overlapping. `mosim board place <board>` with no spots just tidies. Want a
layout of your own instead (each character its own column, a map)? Add `--as-is` and your spots stay exactly
as given.

## Reading what the user means

The user says a lot without words:

- **Arrows** link one thing to another. The kind of link they picked (leads to, becomes, part of, like this)
  and their own words on it say what it means; a bare arrow is just "this, then that".
- **Groups** are named frames (theirs or yours): everything inside one belongs together, under its name.
- **Pointing**: when they pick items on the board as they talk to you, Mosim tells you which; their words
  are about those ("make this one darker").
- **Marks**: an item (or a storyboard's panel) marked **This is it** is the target: make the game like it. One
  marked **Not like this** shows what to stay away from. `mosim board status` shows both.

Take these as what the user means, and ask when a link or a group could mean two things.

## Check

`mosim board status <board>` gives a picture of the whole board with each item numbered, its frames as a map, the items in
reading order with where they sit, what overlaps what and which group each is in, the arrows with their
words, and what changed since you last looked. On a big board it lists each frame as one line; `--frame <id or name>`
reads one frame in full with a sharp picture of just it (a storyboard's panels show there at a readable size).
`mosim show board:<board>/<item>` draws a mockup so you can look at it, and `mosim board check <board>` says
what's broken.

Before you hand the board over, always look at it the way the user will (`board status`, a `mosim show board:…` of each
mockup you made) and fix what you find. Things that often go wrong:

- Plain boxes and grey where the game has real art, or mockups that don't look like each other (the
  `mosim-mockups` skill: the look, the kit).
- Words cut off, overlapping or too small to read at the screen's size; a mockup with scrollbars.
- Too many items, or a mockup for something one note would say.
- Items piled up, groups unnamed, arrows crossing other items.
- A choice the user has to make written as a long note instead of answers to tap.
