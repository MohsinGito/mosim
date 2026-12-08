# The board: cards, a tool bar and one field

Status: steps 1 to 5 done (2026-12-07; not yet built: pointing at one step inside a Steps card) · cards are read with `board.card` · 2026-12-06 · mocks: `.mockups/design-tab/recipe.html`
(the cards), `.mockups/design-tab/board.html` (the look and the tools) · goes with `docs/plans/directions-recipes.md` and `docs/plans/show-renderer.md` · builds on `docs/plans/release-plan-board.md` and `docs/plans/board-polish.md` (both built)

## Why

The recipe page ended up as a board: three cards Mosim fills in, the user's own clips and notes around them,
one + and one field at the bottom (`.mockups/design-tab/recipe.html`). The user liked it.

Mosim has one board, and it is already used in five places: the Design board, a design part's board, a
release's plan board, a session's board and a task's overview. So these changes belong in the board itself,
once, and every place gets them. The recipes plan then only says "a recipe has a board".

What the board can't do today:

- **It can't show how something plays.** It holds nine kinds of thing (note, text, mockup, image, sketch, voice,
  question, arrow, group). None plays a clip: the file list in `board/mod.rs` (`MEDIA`) has no video, and the
  web board has no video player.
- **It can't show a thing Mosim already knows.** To put a moment's steps on a board, an agent has to retype them
  in a note or build a mockup, and that copy goes stale.
- **Adding is spread out.** Nine tools sit in a bar (`board/Tools.tsx`), with Picture, Live game, Talk and Copy
  board beside them.
- **Bringing things from another board** copies the whole board (Copy board), not the few things wanted.
- **There is nowhere to type.** `board.send` can carry words, but only a design part's board passes them. The
  Design board and a session's board send only what the user is pointing at, through the Ask button.
- **Agents aren't pointed at it.** A task's prompt names its corner of the board (`prompts/task.rs`); a brief
  (`prompts/brief.rs`) never names a board.

Rules this plan follows: one board everywhere. Tools and information, never checks on the agent's work. Each
fact in one place. Delete before adding. Minimal UI.

## What the user sees

The mock is the target. On every board:

- **Cards.** A card is a thing on the board that Mosim draws from a file it already has, so it is always
  current. Three to start:
  - **Show**: the thing playing, as pictures over time, with one play button. It can put a reference clip
    beside the game. Nothing else on it.
  - **Steps**: the steps of a moment in order, a thin bar for how long each part lasts, and yellow for a step
    that is not in the game yet.
  - **How it's made**: the pattern, the art it uses and how the code plays it, in plain words.
- **Clips.** A video can sit on a board next to pictures. It plays muted, on a click.
- **The look.** Calm and flat, like Figma or Linear, in Mosim's colours: every item a plain card with a thin
  line, a note's colour a small mark on it, frames a thin dashed line with their name above, Mosim's questions
  a soft blue card.
- **Tools down the left.** Select, Sticky note, Text, Picture, Draw, Arrow, Frame, then **+** for the rest
  (voice note, the live game, and the cards once they exist). While drawing, pen, box, eraser, colours and
  line widths sit beside the bar; while placing notes, their colours.
- **Copy and paste between boards.** Pick one item or many, ⌘C, then ⌘V on the same board or any other board
  of the game: the copies come with their own files, laid out as they were (a frame brings what's in it, and
  arrows come when both ends do). Copy board goes.
- **One field.** "Tell anything, or drop a file here." Words go to the agent that belongs to that board,
  along with whatever the user is pointing at. A dropped file lands on the board and is pointed at.
- The user's things, Mosim's questions with answers to tap, moving and zooming: as today.

## How it works

### Cards

A card is one more kind of item. Its file says which card it is and what it shows, and nothing else:

```json
{ "type": "card", "card": "steps", "of": "moment:fight.hit", "by": "agent" }
{ "type": "card", "card": "show", "of": "moment:fight.hit", "beside": "clip:.mosim/reference/video/run.mp4@42" }
{ "type": "card", "card": "made", "of": "recipe:feel/run-attack" }
```

The content stays in the file `of` names. The card reads it each time it is drawn, so a card and the thing it
shows can't disagree, and an agent that changes the thing never has to touch the board.

A card kind is a plugin, one file plus one line in a list, on each side:

- **Engine** (`crates/engine/src/board/cards.rs`, `all()`): the kind's name, its size on the board, and its
  content as words for an agent (`read.rs`).
- **Web** (`apps/web/src/areas/releases/board/cards/`): how it draws. `ItemBody` (`board/Items.tsx`) gets one
  `card` case that looks the kind up.

| Card | What `of` can be | Draws | Arrives in |
|---|---|---|---|
| `steps` | a feel moment (`moment:fight.hit`, its layers), later a recipe | parts and steps over time (`kit/Timeline.tsx` already draws bars over time) | step 4 |
| `show` | anything `mosim show` takes | the strip from the renderer's `show.render`, with play; `beside` adds the reference | step 5 |
| `made` | a recipe (its `made` part) | pattern, art, code | the recipes plan |

A card with an `of` it can't read says so on the card ("can't find `moment:fight.hit`"). That is all; nothing
blocks.

A step inside a Steps card can be pointed at like an item. `pointed` takes `<item id>#<step id>`, and the
message the agent gets (`prompts/here.rs`) names the step.

Why not a mockup? A mockup is the agent's own page, free in form, and right for a screen that doesn't exist
yet. A card is for something that exists as data: Mosim draws it the same way in every game, and the agent
writes data, not UI.

### Clips

A `clip` item: a video file in the board's `media/` folder, drawn with a muted player that plays on a click and
loops. `MEDIA` gains `mp4`. `mosim board add` takes a clip as it takes a picture. In what an agent reads, a clip
is listed with `mosim show clip:<file>` as the way to look inside it.

### The tool bar

A bar down the board's left side (`board/Tools.tsx`) with the tools used most, then **+** for the rest. The
card kinds join + when they arrive.

- Picking a card asks what it is about, with the picker `kit/MentionMenu.tsx` already has.
- Draw turns on drawing; the pen, box, eraser and colours show beside the bar only while it is on.
- The keys stay (V, N, T, P, R, A, F, E, H, I, G, Q and the numbers).
- The hand is the space bar or a middle drag; the bar can't be dragged around any more.

### Copy and paste

⌘C on picked items puts `mosim-board-items:{project, board, ids}` on the clipboard. ⌘V on any board of the
same game calls `board.copy` with `from` and `ids`: the daemon copies those items and their files
(`copy_items`) under ids free on this board and returns them; the board lays them out as they were and puts
them in the middle of the view (on their own board: a little down and right), picked, as one undo step.
Duplicate (⌘D, the item menu) is the same call with this board as `from`. Copy board, `board.list` and
`BoardInfo` are gone.

### The field

`kit/PromptInput.tsx` (it already takes files and @mentions) in the same bottom bar, on every board.

- Send calls `board.send` with the words and what is pointed at. It answers with the session the words went
  to (`BoardSent`), and the board opens that session in the dock unless it is the board's own session.
- A dropped or pasted file is saved as an item first (`board.media`, `board.write`), then pointed at.
- `board.send` already knows where each board's words go (`daemon/board.rs`):

| Board | Goes to |
|---|---|
| Design, a design part | the design session; one starts if none is open (as now) |
| A session's board | that session, as a reply (as now); the terminal stays beside it |
| A release's plan board, a task's overview | the open plan session; if none is open, one starts with those words (new: today this is an error) |
| A recipe's board | the recipe's session (the recipes plan adds this) |

- While the agent works, the bar says so and links to the session. The agent answers on the board, as it does
  now: notes, questions, cards.
- The Ask button goes. Sending with no words is what Ask did.

### What an agent reads

"Look at the board first" is one command that already exists: `mosim board status <key>` gives a picture of the
board, every item in reading order, and what changed since that agent last looked (`board/read.rs`).

- Cards and clips show in it: a card as its content in words (the steps, the pattern), drawn in the picture as
  a titled box.
- `sections/board-skill.md` gains the two new kinds, and one line: when a job names a board, start there.
- Wherever a prompt names a thing that has a board, it adds the `mosim board status` line. Tasks already do
  (`prompts/task.rs`). Briefs gain it for recipes in the recipes plan.

This is taught as the easy way. Nothing checks that the agent looked.

## Files

```
<board>/items/<id>.json      a card:  { "type": "card", "card": "<kind>", "of": "<ref>", "beside"?: "<ref>" }
                             a clip:  { "type": "clip", "src": "media/<id>.mp4", "title"?: "…" }
<board>/media/<id>.mp4       the clip
```

`Item` (`board/mod.rs`) gains `card`, `of` and `beside`; `ItemType` gains `Card` and `Clip`. The UI type
(`BoardItem`) is regenerated with `npm run gen:types`.

A new home for a board is one arm in `dir_of` (`board/mod.rs`). This plan adds none; the recipes plan adds
`recipe:<card>/<id>`.

## What goes away

| Gone | Use instead |
|---|---|
| The bar of tools along the top and where the user dragged it | the tool bar down the left; the keys stay |
| Live game and Talk beside the tools | + at the end of the tool bar |
| Copy board (`board.list`, `BoardInfo`, whole-board `board.copy`) | ⌘C / ⌘V of picked items, on any board |
| The Ask button (`board/ask.ts`, `BoardAsk`, `useReleaseAsk`) | the field |
| Each board's own wiring of canvas, view and Ask | one `Board` (`board/Board.tsx`) for the Design, part and session boards |

## What must keep working

- **Every board that exists** opens and looks as it did. The nine kinds don't change.
- **Layout:** `mosim board place`, tidy, groups, arrows. Cards and clips get a size (`size_of` in `read.rs`) and
  are laid out like any item.
- **Planning from a board:** `planned.json` and the item hashes. A card's hash is its own small file; a change
  in the thing it shows is not a change to the board.
- **`mosim board check`:** unchanged. It gains no rule for cards.
- **A task's corner:** a named group on the release's board, shown in the task's overview. Cards can sit in it.
- **Zoom, fit, undo and redo** (`ZoomBar` in `board/Canvas.tsx`): unchanged.
- **Mockups, grabs, the live game, voice notes:** unchanged; they are reached from +.

## What this plan does not add

- No check on cards or on what an agent puts on a board.
- No rule that an agent must read a board. It is one easy command, named where it helps.
- No card that an agent builds as its own UI. Free-form stays a mockup.
- No second board. A recipe's board, a release's board and a session's board are the same component and the
  same files.

## Steps

Each step leaves Mosim working. Steps 1 to 4 need nothing from the other plans.

1. **Done. The field.** `PromptInput` in the bottom bar of the board, in all five places (`game/DesignBoard.tsx`,
   `game/PartBoard.tsx`, `releases/Flow.tsx`, `dock/SessionBoard.tsx`, `releases/PlanCanvas.tsx`). Words and
   pointed items to `board.send`. A dropped file becomes an item and is pointed at. A release's board with no
   open session starts one. The Ask button goes. Done when a test with a fake agent shows typed words reaching
   the right session from each kind of board.
2. **Done. The tool bar and copy/paste.** Tools down the left with + for the rest; drawing tools show only
   while drawing; the keys still work; the calmer look; ⌘C / ⌘V between boards in place of Copy board.
3. **Clips.** The `clip` kind, `mp4` in `MEDIA`, the muted player, "Picture or clip" in +, `mosim board add`,
   and the line in what an agent reads. Tests play nothing out loud.
4. **Cards.** The `card` kind and its fields, the two lists of kinds, sizes, the words and the box in
   `mosim board status`, cards in +, pointing at a step. The first kind is `steps` for a feel moment, so the
   whole thing can be seen working on a release's board before recipes exist.
5. **The Show card.** It draws what the renderer's `show.render` returns (renderer plan, step 8): the strip,
   play, and the reference beside it.

`sections/mosim-skill.md` and `sections/board-skill.md` are updated in each step that changes what the user or
an agent sees.

## Order with the other plans

1. Renderer steps 1 to 4 (one helper, `mosim show`, exact time).
2. Recipes steps 1 to 3 (agents get recipes; the proof on Claw x Crown).
3. Board steps 1 to 4. They can also run earlier; they wait on nothing.
4. Renderer steps 5 to 8 (moves, clips, numbers, in the app).
5. Board step 5 (the Show card).
6. Recipes steps 4 to 8 (the screens). The recipe page is a board with these cards.

## Open questions

- **Clips and git.** A board's files are in the game's repo, and videos are big. My pick: the same as the
  recipes plan. A clip under a size limit is saved with the board; a bigger one stays on the user's machine and
  the board keeps one picture of it, so it still shows for anyone.
- **The name "card".** Direction already has cards (the short texts every agent reads). If two meanings
  confuse, the board's could be "live cards" or "views".
