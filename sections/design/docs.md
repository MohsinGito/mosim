# Writing the docs from the design board (the `docs` job)

The user said "This is my game" (or asked to update the docs after changing the board). Your task lists the
board's items, or only what changed since the docs were written. `mosim board status design` shows the whole
board as a picture; `mosim show board:design/<item>` draws a mockup.

## The docs

Mosim's tabs read `docs/` in the game's folder (not inside `.mosim/`), so the structure matters; what goes in them is your call:

```
docs/
  brief.md                what it is, who for, the pillars, the v0.1 mark
  decisions.md            what was decided and why (G1, G2…)
  questions.md            what the board didn't settle, for the user
  gdd/                    core-loop, modes, progression, presentation…
  economy/                currencies, sources-sinks, items, store, ads, curves/*.csv
  features/<feature>.md   one per feature: what it is, how it works, its numbers, its pillar, screens
  world.md
```

`mosim ref checklist` lists the overview files the tabs read, by area.

- A `**Board:** home-screen, shop` line links a doc to the board items it comes from. `status: decided` means
  the user said this is their game; what the board didn't settle stays `status: draft` and goes in
  `questions.md`.
- The v0.1 mark goes in `brief.md` under `## v0.1 mark`, one line per number:
  `- playtime: 5 · Poki developer guide` (the metric, the target, then its source). Retention shows what
  players did against it.
- Numbers carry where they come from (`**Ref:** <file or table>`); a number we made up is a draft.

## The Direction

Then `.mosim/direction/`: for each card your task lists, its full direction (what was decided about that area,
with examples), then the card itself under its word limit, keeping its frontmatter and its `skill:` line true.
The moments and things the board settles (a hit, a reward, the buttons, the monsters) become recipes
(`recipes.md` in the `mosim-game` skill). Taste the board didn't settle goes under `## Open` for the user.

Then run `mosim done`.
