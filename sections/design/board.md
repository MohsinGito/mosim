# Drawing the game on the design board

The board is a map of the game the user can take in at a glance and then zoom into. One shape that works,
as a starting point and not a rule:

- **The idea** sits in the middle: the game in a line, who it's for, where it runs, and its pillars (the
  experiences the player should have, like "feel clever" or "one more go").
- **Branches** lead out from it, each a named `group`:
  - **How it plays**: a chain of mockups joined by arrows, in the order the player meets them, looping back
    where the loop does. The player's minute, then the session, then why they come back.
  - **Who you meet** and **where it happens**: painted pictures with a few words each.
  - **How it earns**: ads, purchases or both, as the similar games do it (with where that comes from).
  - **How it looks, feels, sounds and talks**: the palette and type, how much juice, the sound moods, sample
    lines. These become the Direction later.
- **The v0.1 mark**: one or two numbers the first release should hit (`playtime` minutes per session,
  `sessions` per player, `d1`/`d7` % back, `levelPass` % won), each with its source; a note near the idea. No
  number with a source? Say so instead.

Group names are what other parts of Mosim read (a release's `board:` line names the groups it builds; Reskin
counts what's in "Who you meet" and "Where it happens"), so name each branch plainly.

## Choices and questions

When there's a real choice, show the options and let the user tap one: inside a mockup with
`data-mosim-ask` (the `mosim-mockups` skill), or as a `question` item with `answers`. Say which you'd pick and
why. Their picks show in `mosim board status design`.

## Pictures

When an art agent is set up (your task says), it paints most mockups and characters (the `mosim-mockups` and
`mosim-art` skills). A user who studied a game usually wants theirs to look like it: start the look from the study's
shots and art in `.mosim/reference/<id>/`, unless they asked for something else.

## Rounds

End your turn when there's something worth showing. What the user says or points at on the board comes back
into your session; change the board and end your turn again.
