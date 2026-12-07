---
name: mosim-release
description: Load when adding a new release, planning a release into tasks, or building, fixing or reviewing a task (.mosim/releases/<id>/tasks).
---

# Releases

The game ships one release at a time. A release has features (what the player notices); a release plan turns
them into tasks; each task is one session of work with its own checklist.

## Files

- `.mosim/releases/<id>/release.md`: frontmatter `id` (`v0-3`), `version` (quoted: `"0.3"`), `name`, `phase`,
  `kind` (`client` or `content`), `status`. Body: `## Goal`, `## Exit lines`, `## Features`, `## Notes`.
- Features are blocks under `## Features`:

  ```markdown
  ### daily · Daily login calendar
  why: A reason to come back tomorrow.
  docs: gdd/retention, economy
  board: home, chest
  ```

  `board:` names the design board groups or items the feature builds (`mosim board status design`, the docs'
  `**Board:**` lines). Keep it when you edit.

- `.mosim/releases/<id>/tasks/<task>.md` (the task id is unique across all releases, e.g. `v0-3-preproduction`): frontmatter `id`, `title`, `kind` (feature, preproduction, polish, fix,
  content, art, tech: an icon; `preproduction` also holds the tasks after it until the user approves), `feature` (a feature id), `after` (task ids that must be built first), `order` (its place
  in the build, 1 first), `status`
  (todo, building, review, done), `touches`. Body: `## Why`, `## Checklist`. Mosim writes `status`,
  `sessions`, `cost` and `step`.
- `.mosim/releases/<id>/log.md`: one line per accepted task (Mosim writes it from your final note).
- `.mosim/releases/<id>/plan/`: the release's plan board (below). A task's `from:` names the board items it
  comes from; its build reads them.

`mosim release list` lists the releases in roadmap order. `mosim release new "v0.6 Events" [--goal "…"]
[--phase …] [--kind client|content] [--after v0-5]` adds one (folder, `release.md`, a place on the Roadmap);
then fill its `release.md` and its plan board. `mosim task list` lists a release's tasks. `mosim task new "<sentence>"` adds a task, `mosim task untick` undoes a tick,
`mosim task comment` leaves a note on a task.

## Plan board

Above a release's tasks sits its plan board, where the user and you think about the release before (and while)
it's built: the whole board is what the release is about. Everything about boards (what goes on them, item
fields, layout, reading what the user means) is the `mosim-board` skill.

## Guides

Beside this skill. Open every guide that fits your job before you start; one job often needs more than one.

| Guide | Open it when |
|---|---|
| `plan.md` | planning a release into tasks, or updating its tasks after the board changed: exit lines, task files, checklists, tagged items, task sub-plans on the board |
| `preproduction.md` | the release has new things to look at (screens, characters, effects), or you're building its Pre-production task |
| `reskin.md` | the release has `skin:` in its frontmatter |
| `build.md` | building or fixing a task |

## Checks

`mosim check` runs the free checks (schema, refs, lint; `--gate` adds the game's typecheck, tests and build). When you
finish after changing code, Mosim builds the game; if it sends a note that the build failed, fix it and run
`mosim done` again.

## Handoff

Mosim decides when a session hands off: when your context is too long, its note asks for a handoff and says where
the note goes; then run `mosim handoff` (not `mosim done`), and a fresh session goes on from it. Mosim
commits when the user accepts the task.
