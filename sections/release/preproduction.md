# Pre-production

For a release with new things to look at: planning its Pre-production task, and building it.

A release with new things to look at starts by settling their look with the user, once, for the whole release: a
task with `kind: preproduction` (`feature: preproduction`; add `### preproduction · Pre-production` under
`## Features` when it's missing). Its items are `[art]` pictures the user approves one at a time in the Art tab:

- a mockup of each new screen, the whole screen as it will look in the game (screens one feature shows can share
  an item), painted in one request, `art:mockups/<release>` with one `<screen>.png` per screen;
- the master painting of each new character, where the animation request would look for it
  (`characters/<char>/master`, the `mosim-art` skill);
- whatever else the release's tasks will draw from and the user would want to see first: a place, the look of
  the arts' effects.

A screen the plan board already has as a mockup (the `mosim-mockups` skill) is painted from its layout, so
the picture is the agreed screen with its real look. What the Design board already settled (its approved art) is used as it is, not drawn again. The task's build has
the pictures painted by the art agent. Every task that makes or builds those things is `after:` it; Mosim
starts them once every item is approved.

Once painted, the pictures also go on the plan board (`mosim board add`), beside the mockups and notes
they came from, so the user sees the release's look in one place.

The pictures are the release's reference, used all through it. Tasks name what they draw from in their items'
`## References` (`- art:mockups/v0-3 — its shop.png is the approved look; cut the panels and buttons from it`,
`- art:characters/vesper/master — the approved Vesper; rig this`), so what's built matches what was approved.

