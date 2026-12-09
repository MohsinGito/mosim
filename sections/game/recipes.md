# Recipes and direction skills

For writing a direction's recipes and keeping its skill true. The user brings and decides; you turn what they
bring into recipes, ask what you can't tell, and keep each decision in one place.

## A direction is a skill

Each direction card (Look, UI, Feel, VFX, Animation, and any the game adds; not Pitch, Code, Responsive or Done)
becomes part of a skill that every session can load: the end of its tab's skill for Animation, UI, Feel and
Sound (`mosim-animation`…), its own skill `direction-<card>` for the others. Mosim writes it at the start of every session
from three things you keep current:

1. **The card's `skill:` line** (frontmatter of `.mosim/direction/<card>.md`): the line that makes an agent load
   it (in a tab's skill it joins that skill's description). Name the real things this game has: `skill: "Claw x Crown's feel: hits, crits, skill casts, the chest
   opening, the level-up. Load before making or changing any of them."` Each time a direction changes, keep the
   line true to what it now covers.
2. **The card's body**: the direction in a few lines, under 100 words.
3. **Its recipes**, one line each, and the user's latest decisions from their `log`.

Never edit the skill file itself; it is rewritten from these.

A new direction is a new card, `.mosim/direction/<id>.md` (`card: <id>`, `skill:`, a `# Title` and a few
lines). Add one when something the user brings fits no direction (Levels, Story, Camera…).

## A recipe

One per kind of moment or thing: `.mosim/direction/recipes/<card>/<id>.recipe.json`. The step fields `t`,
`duration`, `target` and `label` are a feel layer's, so a recipe and a built moment line up on one timeline.

```json
{
  "name": "Run attack",
  "words": "The hero dashes in and hits, and the enemy feels it. No shake, a quick camera punch instead.",
  "effort": "showpiece",
  "steps": [
    { "id": "cast-ring", "t": 0, "duration": 150, "target": "hero", "label": "Cast ring",
      "what": "a gold ring under the hero's feet", "source": "reference" },
    { "id": "punch", "t": 470, "duration": 90, "target": "camera", "label": "Punch",
      "what": "12 px toward the hit, back in 2 frames", "source": "user",
      "sizes": { "elite": "15 px", "boss": "18 px, and the screen darkens a little" } }
  ],
  "lines": ["Never shake in a fight."],
  "uses": ["vfx/burst", "animation/hero-dash", "audio/hit"],
  "made": { "pattern": "A hit in five beats.", "art": [{ "name": "Burst", "src": "assets/vfx/burst.png" }],
            "code": "One feel file plays every step at its time." },
  "examples": [{ "ref": "brought:run-attack-clip", "mark": "this" }],
  "from": ["reference/sword-x-staff/anim/README.md"],
  "log": [{ "at": "2026-12-06", "by": "user", "text": "Camera punch on the hit, no shake." }]
}
```

- `effort`: `light`, `solid` or `showpiece`, the user's answer to "how much should this moment get". It guides
  how a release is planned; it blocks nothing.
- `source` on each step: `reference` (measured, say where in `from`), `user` (their pick) or `guess` (yours). A
  guess is never written as a fact.
- `sizes`: what changes for a bigger enemy or moment. Optional.
- A Look, UI or Writing recipe ("Monsters", "Buttons") has no steps: `words`, `lines` and `examples` (pictures
  marked `this` or `not this`).
- `uses`: the recipes in other directions this one is made of, so whichever skill an agent opens first leads it
  to the rest.
- `made`: how it gets built, in plain words (the pattern, the art, still to make when it has no `src`, and how
  the code plays it). The agent that builds or refreshes the moment keeps it current.
- `log`: each decision with its date and who made it (`user`, or `agent` for what you measured). The latest
  user lines show in the direction's skill, so the next agent starts from them.

The id comes from the file name and the direction from its folder. Every text field is free.

## What the user brings

What they drop in the ask box at the bottom of Design or Directions is listed in
`.mosim/direction/brought.json` (`id`, `kind`, `title`, `file` or `text`); clips stay on their machine under `.mosim/local/brought/`. Look at each
(`mosim show clip:<file>`), put it on the board of the recipe it belongs to with a line on what you did with it,
work it into the recipe (`examples` can name it as `brought:<id>`; keep the few frames you measured in
`.mosim/direction/recipes/<card>/<id>/`), and fill in its `direction`, `recipe` and `note` in `brought.json`.

## A recipe's board is its page

The board (`recipe:<card>/<id>`, the `mosim-board` skill) is what the user opens for a recipe, so it is where
they see and shape it. When you write or change a recipe, lay its board out so the recipe can be seen at a
glance, the way a release board shows a release: the file is for agents, the board is for the user.

Bring whatever shows it best, from anywhere: the game's own art, screens and mockups (copy them from a
release or design board, or your own shots of the game), shots, clips and frames from a studied game, the study's
measured numbers and code or data snippets, a wireframe or a mockup you make (`mosim-mockups`), a picture from
the art agent (`mosim-art`), palettes and the kit's styles. Mark the target pictures `This is it` and the
ones to avoid `Not like this`, the same pictures the recipe's `examples` name. Group what belongs together,
link with arrows, and put the rules and numbers beside what they are about as short notes. A few strong
items beat many weak ones.

Mosim's cards draw from the recipe file and stay current: `steps` and `made` (`"of": "recipe:<card>/<id>"`),
and `show` for a moment. Place the ones that help where they fit in your layout; to change what they say,
change the file. Options for the user go on the board as a `question` with one to three pictures to tap;
their questions waiting show on the direction's page too.

## When the user decides something

Write it where it lives, once: change the recipe (its steps, lines or effort) and add a `log` line, or change the
card. When a new idea goes against an older decision, ask which one stays (a `question` on the recipe's board,
`mosim board status recipe:<card>/<id>`) instead of keeping both. A one-line lasting taste with no recipe still
goes through `mosim direction learn <card> "<line>"`.

A changed recipe has a new version: `mosim recipe list` then shows the moments made from the older one, for the
user to refresh. Turning a long `full/<card>.md` into recipes is how a game that already has directions gets
its first ones; the full direction stays as the long background.

## Building from a recipe

A file built from a recipe names it, the way it names its Scenario: `"recipe": "feel/run-attack"`. A layer made
for a step says `"step": "cast-ring"`; steps done in plain code are listed in the file's `"steps"`. Mosim notes
the recipe's version when your session ends, and shows which steps nothing names yet.
