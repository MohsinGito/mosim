---
name: mosim-mockups
description: Load to make a mockup or a storyboard: a screen or a moment of the game, made to look at and talk about before it's built (a release's plan board, a session's board, pre-production).
---

# Mockups and storyboards

A mockup shows the user one screen or one moment of their game, so they can see the idea and change it before
anyone builds it. It's for looking at and talking about, never shipped. A **storyboard** is a moment told as panels
in the order the player lives through them: a `storyboard` board item (the `mosim-board` skill), with a mockup,
picture or nothing yet as each panel's picture.

## The art agent paints most mockups

When the game has an art agent set up, it makes most mockups: it paints the whole screen or moment as one
finished picture that looks like the game, which is what the user needs to react to. Write the request with the
game's art and Look as references (the `mosim-art` skill), put what comes back on the board, and wrap it in an
HTML mockup only when it needs to move or carry a choice (paint the picture, then lay the clickable parts over it).
If `mosim art start` says no art agent is set up, or it fails, make the mockup yourself with the ways below.

Wireframes and diagrams are the exception: they show structure, so plain shapes in the game's colours are
the right look. They suit a session's board, where an idea is still being thought through.

## Pick what fits (when you make it yourself)

| Game or mockup | Best starting point |
|---|---|
| Game menus, inventory, shop screens | HTML + CSS |
| Cards, chess, quizzes, simple puzzles | HTML + CSS + JavaScript; optional SVG artwork |
| A flat illustration of a game screen | SVG |
| Moving characters, platformers, arcade games | HTML Canvas + JavaScript |
| A wireframe, a flow or loop diagram, a map of screens, a small chart | SVG, plain shapes and few words |

## How Mosim shows it

- One file per mockup: `.html` (HTML, CSS, JavaScript, Canvas) or `.svg`. Everything is inside the file:
  styles, scripts, drawings, pictures as `data:` URLs. Mosim shows it in a closed frame with no network,
  so anything loaded from outside (fonts, CDNs, images by URL, `fetch`) doesn't appear.
- Make it at the game's size (`.mosim/project.json` `devices`, else portrait 390×844) and give the board item that
  `size`. It should fill that size without scrollbars.
- Moving mockups loop on their own; they get no game input.
- An SVG has a `viewBox` and no script (it's shown as a picture).

## The look

A mockup should look like the user's game, so they react to the idea and not to placeholder boxes. Use the first
of these that works:

1. **The art agent**: a finished picture of the screen or moment, as above.
2. **The game's real art**: its assets, the art the art agent made (Art tab), the Look in `.mosim/direction/look/`.
3. **Drawn stand-ins**: shapes, colour and type in the game's palette and fonts when even those are open.

When you hand the board over, say in a line which you used, and why if it wasn't the art agent.

## Start from the game's Look and UI

The game's look lives in its Look and UI directions: load the `direction-look` skill and the UI direction at the end of `mosim-ui` before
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
