---
name: mosim-ui
description: Load when creating or changing a screen, popup or HUD piece, or the game's look (colours, fonts, panels). Also holds this game's own UI direction, recipes and the user's latest decisions.
---

# UI

A screen is a content file in the game's own source, `<id>.screen.json`, with the look in the game's kit
(`kit/colors.json`, `texts.json`, `fonts.json`, `sizes.json`, `slices/`). Load `mosim-content` first: it says where the files go and how code opens them. This skill covers the screen formats. (A game on `@mosim/runtime` keeps the same formats under `.mosim/content/ui` and `kit`.)

Mosim draws a screen from its file and the kit, with each sample state, without the game running. So what the
screen shows when it opens comes from the file: a picture, a character (`"character": "hero"` on a sprite node)
or a colour code sets after opening it never shows there.

A new screen starts from its approved mockup when the release has one (`<screen>.png` in `art:mockups/<release>`):
its panels, buttons and icons are cut from it so the art fits what the user approved. Without one, it starts from its mockup on the design board when there is one
(`mosim board status design`; mockups in `.mosim/design/board/mockups/`): the layout and flow the user saw.

When the task's `from:` names a plan-board mockup (`.mosim/releases/<release>/plan/mockups/<id>.html|svg`, the
`mosim-mockups` skill), it's the layout and flow the user agreed on; the painted mockup, when there is one, is the look.

## Layouts

A screen is a node tree under `root`. Node `type`: `group`, `sprite`, `slice`, `text`, `stack`, `shape`, `slot`, or
an `actor` ref (`"actor": "button"` with `props`). Values starting with `@` bind to the data code passes
(`"text": "@title"`). `bind: "buy"` names a node so code can listen: `shop.on("buy", ...)`. Logic stays in code,
so the screen stays editable by hand; anything code must draw itself goes in a `slot` node.

## Anchors

Every UI node has a `rect`. `anchor` is a preset (`top-left`, `top`, `top-right`, `left`, `center`, `right`,
`bottom-left`, `bottom`, `bottom-right`, `stretch-x-top|center|bottom`, `stretch-y-left|center|right`, `stretch`)
or `[minX, minY, maxX, maxY]` in 0..1. `offset` moves from the anchor point; `size` is ignored on stretched axes,
which use `inset` [t, r, b, l]. `safe: true` on the root of a full screen keeps it inside the safe area. Sizes are at the kit's `design`
size; the canvas scales by `match`.

## Stacks

`type: "stack"` with `dir` (`row`, `column`, `grid`), `gap` and `pad` (indexes into the kit's `space`), `align`,
`justify`, `wrap`, `cols`. Children ignore their anchor on the stack's axis. Fill lists with
`"repeat": { "each": "@items", "actor": "reward-row" }`.

## Text

Text uses `style: "<name>"` from the kit's text styles (title, body, button, number...) rather than a `fontSize`, so
the whole game's type can be retuned in one place. For tight boxes use `fit: "shrink"` with `overflow: "wrap"` or
`"ellipsis"`; text stops shrinking at the style's `min`.

## States

States are sample data the user looks at the screen with. `default` and `long` (longest strings, most items, so
overflow shows before players find it) are the usual pair; add the states the feature has (`empty`, `claimed`,
`locked`). Keys match the screen's bindings.

## Kit

Panels and buttons use slices (`type: "slice", "slice": "panel-wood"`) and small actors screens share (a button, a
row). Slices stretch like 9-slice sprites, so a piece cut from a mockup works at any size. Each slice is its own
file, `kit/slices/<folder>/<id>.slice.json`, in a few folders by what it is (`panels`, `buttons`, `frames`,
`bars`, `labels`), so the user finds them by sight. Touch targets stay tappable on small phones when they are at
least the kit's `touch.min`. A change the user wants everywhere goes in the kit; record it with `mosim direction learn ui "<line>"`. This game's UI direction and recipes are at the end of this skill.

## Lint

Mosim lists what would break on some device: items running past a stack, styles and slices that don't exist. `mosim lint ui:<id>` prints the same list, `mosim show ui:<id>` pictures the result, and `mosim check` covers the file's format.

## For a task

A release task can ask this tab for something: checklist items tagged `[ui]`, listed in the tab as not made yet.
`mosim task requests ui` lists them as `<task> <n>`; `mosim task show <task> <n>` prints one, and `mosim task show <task>` the whole task with its context. Art the screen needs that the game doesn't have yet (icons, panels, badges) is part of the
request (see the `mosim-art` skill; the screen's approved mockup is the reference when the task names one). Tick a finished item with what was made (`ui:<id>@<state>`, `art:<id>`):
`mosim task tick <task> <n> --evidence "…"`. The tick moves the task on and shows the thing as made for it.
