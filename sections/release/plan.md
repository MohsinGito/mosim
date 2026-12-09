# Plan a release

For planning a release into tasks, and updating its tasks when its plan board changes.

Plan from all of the release's plan board; items that read like later ideas stay on it without a task. The plan
is written into the release's folder:

1. `## Exit lines` in `release.md`: what must be true to ship, as checklist lines. A `done when` says how anyone
   can see it's true (`ui:daily` renders `long`, a test passes).
   A number in an exit line needs its source (the docs or the user); without one, name the open question.
2. One task file per session of work under `tasks/`, each with `feature`, a checklist and `touches`
   (content refs: `ui:daily`, `moment:daily.claim`, `actor:chest`, `catalog:gems_100`). Add `after:` only when
   a task really needs another first. Add the Done card's items to the checklists. Add `directions:` and
   `recipes:` (Directions and recipes, below).
3. A first **Pre-production** task when the release has new things to look at (`preproduction.md`).
4. A last **Tidy** task (`kind: polish`, `after:` every other task): stale docs, dead code, failing lines.
5. `order:` on every task, 1, 2, 3… in the order they should build: each after its `after:` tasks,
   Pre-production first, then groundwork, Tidy last. The Board and the flow show the release in this order.
6. The plan on the plan board (the `mosim-board` skill), so the user reviews it by seeing it, not by reading: each task's
   sub-plan (Task sub-plans), the idea behind each feature, and a `question` for each choice that's theirs to
   make. Show work the way it's usually shown before it's built: a screen as a mockup (or a wireframe when only
   its layout is settled), a flow as a storyboard (a `storyboard` item: its moments in play order), a choice as a `compare`, a level or
   world as a map or sketch, a system as a diagram (notes joined by arrows), art and feel as pictures. Build on
   what's already there; add only what the board doesn't show yet.

## Read the skills the plan touches

Before writing tasks, load the skill of every area the plan touches: the tabs' (`mosim-animation` for characters,
rigs and moves, `mosim-ui`, `mosim-feel`, `mosim-audio`, `mosim-art`, `mosim-play`…) and the directions' own
(`direction-look`, `direction-vfx`, `direction-writing`). The Animation, UI, Feel and Sound skills end with this
game's direction, its recipes and the user's latest decisions. Then the plan splits the work the way each part is
really made, names its real files and refs, and carries what the user already decided, so every agent that builds
a task starts from the same picture.

Groundwork several features stand on (the save, the server, shared rules, the HUD) goes in the `foundation`
feature, built first. If `release.md` has none, `### foundation · Foundation` is added first under `## Features`
(`why:` names its parts), so it's visible in the plan.

## Tasks

A task is a vertical slice for one agent session: rules, server, screens, configs, tests and the docs it changes.
One task per feature is the default; a feature too big for one session splits into two or three slices the player
could see work on their own. Tasks are written with `status: todo`, and the planning session ends with
`mosim done`.

In releases with many features (like the MVP), content is one task per chunk (a world or level band), each
`after:` the systems it uses. A content task's checklist says how the chunk is checked (configs pass, a Scenario
plays through it).

Checklist lines:

```markdown
- [ ] Calendar screen with 7 days · done when: `ui:daily` renders `default`, `claimed`, `long`
- [ ] Claim burst from `recipe:feel/claim-burst` · done when: a Show card of `moment:daily.claim` beside its clip is on the task's corner of the board
```

Checkable evidence: a layout renders its states, a test passes, a catalog entry exists, a file exists. A feel
line is ticked with a Show card of the moment (beside its reference clip) on the task's corner of the board,
so the user plays it there and reviews a picture, not a claim.

## Directions and recipes

Each task names the directions its work touches, so the build loads their skills, and the recipes it builds,
when the game has them (`mosim recipe list` shows what exists, with each recipe's effort):

```yaml
directions: [feel, vfx, animation]
recipes: [feel/run-attack, feel/crit]
```

A recipe makes its task precise: its steps become the checklist lines, and its effort decides where the work
goes. Where there is no recipe yet, the direction's skill is the reference.

| Effort | Where the work goes |
|---|---|
| **light** | Rides along in the task that builds the mechanic. |
| **solid** | Its own checklist lines in that task, naming the recipe. |
| **showpiece** | Its own task, `after:` the one that makes the mechanic work: a fresh session whose only job is that moment, built next to the reference clip. |

What another tab makes for a task (its images, a character's moves, feel, screens) goes in the same
checklist, tagged with that tab: `[art]`, `[animation]`, `[feel]`, `[ui]`. Each tab lists the task's open
items as requests, the user can have its agent make one there, and that agent ticks it; the build then integrates
what the ticks name. Name the thing an item makes (its ref), so the tabs and the build find it:

A tagged item starts with a short name and a colon (the request card's title), then what it needs (its
description): `Hero moves: idle, run, slash and hit`.

```markdown
- [ ] [animation] Hero moves: idle, run, slash and hit on `character:hero`
- [ ] [ui] Shop screen: three offer cards with their badges · done when: `ui:shop` renders `default`, `long`
- [ ] Hero fights in the arena with its moves and hit feel · done when: test `arena.test.ts` passes
```

A request makes its own art: an `[animation]` item draws its character when the game doesn't have it yet, a `[ui]`
item its icons and panels (from the approved pre-production pictures when there are some), a `[feel]` item its textures, so that art doesn't get an `[art]` item of its own. `[art]` is for art that is the thing itself (a background, a set
of item icons the game shows). Sounds and music are not requests: the task makes them itself, as untagged items
(`mosim gen`, as the audio skill says). The integration stays untagged.

Each tagged item gets a small sketch, its card's picture in the tab: an SVG at `tasks/<task-id>/<n>.svg` beside
the task file (`n` as `mosim task show` numbers it; it prints the path). A quick drawing of the thing itself (the
dragon's silhouette, the map's regions, the burst's shape, the sound's rhythm), not a label or an icon set.
`viewBox="0 0 160 120"`, no fixed size, only shapes (no text, images, scripts or links), under 12 KB. Colours:
`currentColor` for lines and the theme's `var(--iris)`, `var(--accent)`, `var(--warn)`, `var(--bad)`, `var(--info)`
and `var(--muted)`, so it reads in dark and light.

The line is the card; the full request goes in `tasks/<task-id>/<n>.md` beside the sketch: everything the
tab's agent needs to make it without reading the plan (what it is and what it is for, its parts and states,
sizes, what sits on or around it, the look from Direction, what not to copy), then `## References`, one per
line with what to take from it. A reference is a project-relative file or folder (a folder shows its images)
or a ref:

```markdown
## References

- .mosim/reference/<source>/ui/<screen>/ — the layout and parts to match
- art:ui/dialogue — same frame and palette
```

## Task sub-plans

When the user opens a task, its sub-plan tells them what will get done before they read: Mosim shows that
corner of the plan board as a small board of its own in the task's Overview, with the items where they sit.
So each task with something to see has one `group` on the plan board, titled with what it makes ("Story
dialogue, lesson and UNLOCKED"), holding its plan:

- each screen or moment it makes: a mockup or wireframe, or an image or sketch already on the board, with `shows`
  naming what it pictures (`"shows": "ui:dialogue"`; `mosim board add --shows`), the checklist item about it
  naming that ref in its done-when (`` `ui:dialogue` renders `default` ``);
- arrows between them in the order the player meets them, and what else makes the task clear at a glance: a
  short note of what gets done, the kit pieces or art it uses, a question pinned to what's still open.

The task's `from:` names the group (its build reads everything inside it). Tasks that build the same screens
(their screens, then the logic behind them) share one group; a picture lives once on the board, in one group,
and when the screen changes, that item changes, never a copy. A task with nothing to see (code, server, tests,
tidy) gets no group; don't make one to fill the space. Lay the groups out side by side in build order, so the
whole board still reads as the release.

## Update tasks

When the board changes after tasks were made, the user may ask you to update them. Edit the tasks directly:
add, change or drop them, and keep their sub-plans right (Task sub-plans). A task an agent is building now doesn't change under it: add a comment instead
(`mosim task comment <task> "…"`). Done tasks stay as they are: a change to done work is a new task.

