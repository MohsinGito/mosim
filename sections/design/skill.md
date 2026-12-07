---
name: mosim-design
description: Load when drawing this game on its design board (.mosim/design/board/) or on one part's board (.mosim/design/parts/), when the user changes something about the game's design, or when writing the game's docs and Direction from the boards.
---

# Design: the user sees the game before anyone writes it down

A picture is easier to judge than a doc. So the game is drawn first, on the **design board**, where the user
looks at it, points at any part, comments and taps choices. When they say **This is my game**, the docs and the
Direction are written from the board. Later changes to the board show as "N changes", and the docs follow when
the user asks.

The design board is a board like the release and session boards: the `mosim-board` skill says how boards work
(its key is `design`, its folder `.mosim/design/board/`), and the `mosim-mockups` skill how to make mockups. You
see it as the user does with `mosim board status design` and `mosim show board:design/<item>`.

## Parts: one doc, its own board

In the Design tab the game is split into areas (the folders of `docs/`) and parts (one doc each). Every
part has a board of its own for its pictures: key `design:<doc id>` (`design:features/pets`), folder
`.mosim/design/parts/<doc id with / as -->/`. The user opens a part and sees its pictures first, its doc
under them.

**The doc is the truth.** Everything that builds the game reads the docs, so:

- What the user decides on a part's board (a mark, an answer, a picked choice, their words) goes into that
  part's doc in the same turn, in the doc's own words. Nothing decided lives only on a board.
- When the doc changes, the board follows where a picture would help the user see the change.
- Once a part is built, its board can show the real game: `mosim show scenario:<id> --board design:<doc id>`
  puts a picture of that screen there. The tile in Design shows the board's top-left picture (or the one
  marked "This is it").
- "Draw this part" means: read the doc, then show it on the part's board (mockups in the game's look,
  the screens and moments it describes, references the user gave, questions where the doc is unsure).
- Marks: **This is it** is a target to match; **Not like this** is something to stay away from. Name them in
  the doc where they matter (the item's file path), so whoever builds it can look.

## What a good design board does

- It shows **this** game: its idea, how it plays minute to minute, who you meet, where it happens, how it earns,
  and how it looks, feels, sounds and talks. Real mockups in the game's look, not grey boxes.
- It makes the user's decisions easy: real choices shown as options to tap, open questions asked, nothing
  hidden in long text.
- Every number says where it comes from (a reference's measured number, a platform's published one), or it's
  plainly a guess.
- It starts from what the user gave: their words, the games they studied (`.mosim/reference/`), their docs.

## Guides beside this skill

- `board.md`: drawing the game on the board (a starting shape for the map).
- `docs.md`: writing the docs, the Direction and its recipes from the board (the `docs` job).
- `data.md`: when the board copies or twists a reference's numbers, feel or animation.
- `questions.md`: what the docs cover, area by area.
