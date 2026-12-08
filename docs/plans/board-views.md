# The board: storyboards, compares, big boards and easy review

Status: steps 1–4 and most of 7 built (2026-12-08); not yet: the mockup look (6), the new-since dot and folding frames (7). Trimmed after testing with an agent: only Storyboard and Compare are views; Flow, Chart, Timeline and Pins were dropped (a strong agent draws them well itself) · 2026-12-08 · builds on `docs/plans/board-cards.md` (built) and `docs/plans/board-polish.md` (built)

## Why

A board should make a release something the user gets by looking, and stay quick as it fills up. Today two
things work against that.

**Agents draw everything by hand.** A loop, a screen flow, a storyboard, a chart, a set of options: each is a
mockup file the agent writes from nothing, with every box and word placed by number. That is the one thing
agents are worst at:

- **Placing things by number.** Research on agent-made drawings finds the same failures every time: words
  over borders, lines that miss their boxes, things running off the edge. Layout and structure score worst,
  look and meaning score fine. Tools that let a layout engine do the placing (Mermaid, D2, ELK) exist for
  this reason.
- **Fitting words in a box.** An agent can't measure text, so labels get cut off or spill.
- **Looking alike across many files.** Ten mockups written one by one drift apart in colours, sizes and type.
- **Seeing small things in a big picture.** `mosim board status` draws the whole board in one 1,600 px
  picture. At 20 items it's clear; at 200 every item is a few pixels and the agent sees nothing.
- **Long readings.** Every item is listed every time, so a big board fills the agent's context before it
  starts.

Agents are good at: writing a list of what to show, in words, in order; picking from a few named options;
fixing what they can clearly see. So the agent should say **what** to show, and Mosim should decide **where**
and **how it looks**.

**Big boards get slow and empty-looking.** Pictures already load small copies and skip what's off screen.
But an HTML mockup that is off screen or zoomed out shows only its title on a plain card, so a zoomed-out
board looks like a wall of blank boxes. Every note, card and frame stays drawn even far off screen. And each
storyboard is many mockups plus arrows, so the board grows by fifteen items where one would do.

Rules this plan follows: tools and information, never checks on the agent's work. One board everywhere.
Plugins are one file plus one line. Delete before adding. Minimal UI.

## What the user sees

### Views: drawings Mosim makes from a short list

A **view** is one item on the board that the agent fills with a short list, and Mosim lays out and draws in
the game's colours. Every view of a kind looks the same in every game, so the board looks made by one hand.

| View | The agent writes | The user sees |
|---|---|---|
| **Storyboard** | panels in order: picture, title, what the player does, what they see and hear, how long, how it feels | a comic strip of the moment, a feeling line under it, a play button |
| **Compare** | two to four options: picture, name, two or three short lines | options side by side, the same size, one tap to pick |
| **Flow** | boxes (words, an optional picture) and links between them | boxes and arrows laid out neatly, nothing crossing |
| **Pins** | a picture, and notes on spots in it | numbered dots on a game shot, each note beside its number |
| **Chart** | labels and numbers (a curve or bars) | a clean small chart |
| **Timeline** | things and the release or time they come in | rows across time |

Mockups stay for screens that don't exist yet, where the agent's own page is right. Views are for everything
that is structure: order, options, links, numbers, places on a picture.

### The Storyboard in detail

One item, many panels, left to right.

- **Each panel**: a picture, a short title ("Boss blocks the bridge"), what the player does (tap, swipe,
  hold, choose, nothing: a small icon), what they see and hear (one line), how long it lasts (a thin bar).
- **The picture** can be a picture or mockup already on the board, a game shot (`scenario:<id>`), a file, or
  just words: then the panel shows a soft grey sketch box with those words until a real picture replaces it.
  So an agent can lay out the whole story first and fill in pictures after.
- **The feeling line**: one soft curve under the panels, from calm to tense, so a flat stretch shows without
  reading.
- **Choices**: a panel can split into paths (each with a short label and its own panels); the strip branches.
- **Play**: panels show one after another at their own lengths, captions under them, like a rough animatic.
- **Review**: tap a panel to say Yes or Change this (with words); drag to reorder; + between two panels. The
  agent is told exactly which panel.

### Big boards stay fast and full

- **Mockups always show a picture.** Mosim takes a picture of each mockup once, when it's added or changed
  (as it already does for pictures' small copies), and shows that whenever the mockup isn't running. Zoomed
  out, the board looks like the real thing, not blank cards. Zoomed in, the live page runs as now.
- **Far off screen, nothing is drawn.** Items and whole frames well outside the view are not drawn at all
  (picked and edited ones always are). Hundreds of items cost what a screenful costs.
- **Clips show their first picture** until played; off screen they hold no player (already in progress).
- **Fewer items.** A storyboard, a compare or a flow is one item, not a dozen mockups and arrows.
- **Fold a frame.** A frame from an old round can be folded into one small tile with its name and a picture
  of what it held. Unfold to see it again. Nothing is deleted.

### Review is quick

- **Present.** One button walks through the board frame by frame, full screen, in reading order, with the
  arrow keys. For reviewing or showing someone.
- **Yes / Change this on every item**, not only pictures and mockups. Change this opens a line to type, and
  it goes to the agent naming that item (and that panel, that pin, that option).
- **New since you looked.** Items the agent added or changed since the user last opened the board carry a
  small dot until seen.

## How it works

### A view is one more kind of item

```json
{ "type": "view", "view": "storyboard", "title": "First fight", "by": "agent",
  "panels": [
    { "picture": "boss-shot", "title": "Boss blocks the bridge", "does": "none",
      "sees": "camera shakes, a roar", "secs": 2, "feel": 3 },
    { "picture": "words: the player dodges left", "title": "Dodge", "does": "swipe",
      "sees": "whoosh, slow motion", "secs": 1, "feel": 5 }
  ] }
```

The content lives in the item's own file (unlike a card, which reads a file Mosim already has). Each view kind
is a plugin, one file plus one line on each side, like cards:

- **Engine** (`crates/engine/src/board/views.rs`, `all()`): the kind's name, its fields, its layout (where
  each panel, box or option sits and its size, worked out from the list), and its content in words for
  `board status`.
- **Web** (`apps/web/src/areas/releases/board/views/`): how it draws, from the engine's layout.

The layout is worked out in one place (the engine) and used by the app, by the `board status` picture and by
`mosim show board:<board>/<item>`, so all three show the same thing. Text is measured when laid out, so a
long title wraps or shortens with "…" instead of spilling.

**Flow layout**: boxes in columns by how far along the links they are, rows ordered to keep links from
crossing. A small hand-written layout, the same idea `tidy.rs` already uses for items linked by arrows. No
new library.

**Pins**: the agent can't place by pixel, so `mosim show` can draw any picture with a light lettered grid
over it (A–H across, 1–8 down) and a pin names a cell (`"at": "C4"`), or a part of a mockup by its `id`.
The user can drag a pin to the exact spot.

**Chart**: bars or a line, from labels and numbers; the axis, steps and colours are Mosim's.

### A look for mockups

Mosim adds a small stylesheet to every HTML mockup it shows (it already adds a script for touching parts):
the game's colours and fonts as variables, and a few ready classes (a panel, a button, a title, a wireframe
grey). The agent uses `class="m-button"` instead of restyling a button in each file, and mockups match. The
`mosim-mockups` skill names them. Mockups that don't use them look as they do today.

### Big boards for the agent

- `mosim board status <board>` on a big board starts with a **map**: each frame as one line (name, how many
  items, what changed) and a picture of the frames, then only the items outside frames and what changed.
- `mosim board status <board> <frame>` reads one frame in full, with a picture of just that frame, sharp.
- Folded frames are one line each.

The picture stays readable at any size, and the agent reads what it needs. Nothing makes it read either.

### Seen and marks

- The board keeps, per user, when they last looked (`<board>/seen.json`, the user's, not in git). An item
  changed after that shows the dot.
- Marks (This is it, Not like this) move from pictures and mockups to every item, and can name a panel, pin
  or option (`<item>#<part>`, as pointing already does for steps in a Steps card).

## Files

```
<board>/items/<id>.json      a view:  { "type": "view", "view": "<kind>", "title"?: "…", …its fields }
<board>/items/<id>.json      a frame: gains "folded": true
<board>/previews/<id>.webp   a mockup's picture, made by Mosim (not in git)
```

`Item` (`board/mod.rs`) gains `view`, `panels`, `options`, `boxes`, `links`, `pins`, `points`, `rows`
(each kind uses its own), and `folded`. `ItemType` gains `View`. `npm run gen:types`.

## What goes away

| Gone | Use instead |
|---|---|
| Storyboards made of many mockups joined by arrows | one Storyboard view (mockups still go inside it as pictures) |
| Flow, loop and chart diagrams hand-drawn as SVG mockups | Flow and Chart views |
| Options as separate mockups with a question beside | Compare view (its pick is the answer) |
| The blank title card for a mockup not running | its picture |
| The whole-board-only `board status` on big boards | the map, and one frame at a time |

## What must keep working

- Every board that exists opens and looks as it did. The ten kinds don't change.
- `mosim board place`, tidy, frames and arrows: a view is laid out like any item (`size_of` in `read.rs`).
- Planning from a board: a view's hash is its own file.
- `mosim board check`: unchanged, no rule for views.
- Copy and paste between boards: a view copies with the pictures it uses.
- Mockups, cards, clips, pointing, the field at the bottom, zoom, undo.

## What this plan does not add

- No check on views or on what an agent puts on a board. A view with a picture it can't find shows the grey
  sketch box with the words; that is all.
- No rule to use views instead of mockups. The skill says what each is for.
- No rule to read a frame before working. The map says how.
- No limit on how big a board gets.

## Steps

1. **Built. Fast big boards.** A picture of each mockup page (`previews::page`, served at `/fp/`), shown
   zoomed out and while the page loads; items far off screen aren't drawn (`content-visibility`).
2. **Built. The agent reads big boards.** Frames as a map at the top of `board status`; past 40 items, what's
   inside a frame is read with `--frame <id or name>` (a sharp picture of just that frame).
3. **Built. Storyboard.** `type: storyboard`, `panels`; sized in `board/views.rs` and `plan.ts` (`VIEW`);
   grey panels with words, the feeling line, Play (full size, timed), Yes / Not like this per panel.
4. **Built. Compare.** `type: compare`, `options`, the pick in `answer`. (Flow, Chart, Timeline and Pins are
   dropped: agents draw them well as mockups.)
5. Dropped (see 4).
6. **Not built. The mockup look.** A shared stylesheet with the game's colours, fonts and a few classes.
7. **Built: Present, Yes / Not like this on every item, "Change this" on a panel or option (the field then
   talks about that one: `pointed` takes `<id>#<n>`).** Not built: the new-since dot, folding a frame.

## Open questions

- **Feeling line**: a number per panel (0–5) is easy for agents to write; the user drags a point to change it.
  Enough, or should it be words (calm, tense, relief)?
- **Fold**: by the user only, or can the agent fold frames it made in an earlier round?
