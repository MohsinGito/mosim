# Reskin

For a release with `skin: <id>` in its frontmatter.

A release with `skin: <id>` in its frontmatter redraws the game from a skin the user decided in the Reskin tab
(`.mosim/skins/<id>/`; `mosim skin show <id>` lists its steps and what the player sees, and what the skin does to
each: keep, restyle or replace). `skin.md` is the skin's doc: the style, then one section per part (world,
characters, props, screens, feel, text and story, sounds, pace) with what the user decided and
picked; each pick is in the part's folder. Its pre-production is done: the picks are the release's references, so
there is no Pre-production task. Plan one task per part that changes (a part marked keep gets none; a part left
open follows the style), each about one agent session and drawing together what must match: the style's look and
UI kit, the world, one task per character family, props, feel (effect art and the feel of each moment), text and
story, sounds, pace only when the skin asks for it. A reskin keeps every image's pixel size, every
id and every pivot, so the code and the rig keep working. The last task is **Sweep** (`kind: polish`, `feature:
sweep`, `after:` every other task): play every Scenario, put the Before shots beside the new ones, run
`mosim skin check <id>` and fix what's left. When it needs no code, the release stays `kind: content`.

