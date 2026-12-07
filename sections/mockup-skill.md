---
name: mosim-mockups
description: Load to make a mockup or a storyboard: a screen or a moment of the game, made to look at and talk about before it's built (a release's plan board, a session's board, pre-production).
---

# Mockups and storyboards

A mockup shows the user one screen or one moment of their game, so they can see the idea and change it before
anyone builds it. It's for looking at and talking about, never shipped. A **storyboard** is mockups in the order
the player lives through them, joined by arrows: each one a moment ("the boss blocks the bridge").

## Pick what fits

| Game or mockup | Best starting point |
|---|---|
| Game menus, inventory, shop screens | HTML + CSS |
| Cards, chess, quizzes, simple puzzles | HTML + CSS + JavaScript; optional SVG artwork |
| A flat illustration of a game screen | SVG |
| Moving characters, platformers, arcade games | HTML Canvas + JavaScript |

## How Mosim shows it

- One file per mockup: `.html` (HTML, CSS, JavaScript, Canvas) or `.svg`. Everything is inside the file:
  styles, scripts, drawings, pictures as `data:` URLs. Mosim shows it in a closed frame with no network,
  so anything loaded from outside (fonts, CDNs, images by URL, `fetch`) doesn't appear.
- Make it at the game's size (`.mosim/project.json` `devices`, else portrait 390×844) and give the board item that
  `size`. It should fill that size without scrollbars.
- Moving mockups loop on their own; they get no game input.
- An SVG has a `viewBox` and no script (it's shown as a picture).

## The look

A mockup should look like the user's game, so they react to the idea and not to placeholder boxes. Decide the
look in this order, and only move on when the step before truly has nothing:

1. **The game's real art**: its assets, the art the art agent made (Art tab), the Look in `.mosim/direction/look/`.
2. **Art from the art agent**: when the game has none yet for what you show, ask for it (the `mosim-art` skill),
   then use it.
3. **Drawn stand-ins**: shapes, colour and type in the game's palette and fonts when even those are open.

When you hand the board over, say in a line which of the three you used and why.

## Start from the game's Look and UI

The game's look lives in its Look and UI directions: load the `direction-look` and `direction-ui` skills before
a mockup, so every mockup looks like the game and like each other (their recipes say how buttons, panels,
monsters and places look, with pictures marked "this is it").

Pictures inside a mockup count toward its size: shrink each one to the size it shows at.

## The user talks back through it

On a board the user can open an HTML mockup and click any part of it, or highlight words, to leave a note on
exactly that part. The note reaches you naming the element (its CSS path and words). Parts with clear words
and an `id` are easier for both of you to talk about.

When a choice is easier to show than to ask, put it in the mockup: wrap the options in an element with
`data-mosim-ask="<the question>"` and mark each option with `data-mosim-answer="<answer>"` (add
`data-mosim-many` to allow more than one). Mosim keeps the user's pick: picked options get `data-picked`
(style it so the pick shows), and `mosim board status` lists it on the item (`picked for "…": …`).

## See your work

`mosim show board:<board>/<item>` draws a board's mockup to a PNG, so you can look at it the way the user
will.
