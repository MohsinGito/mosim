---
name: mosim-studio
description: Load when making or changing trailers, ads, store screenshots or other captures of the game.
---

# Studio

## Files

`.mosim/studio/<id>/`: one project per video, ad or screenshot set: `project.json` (format, devices, length),
a shot list, captures, and renders. Captures come from Game view devices, so screenshots match real screens.

## Shots

A shot list says what the player sees, the screen state or scene, the device, and the caption.
`ui:<id>@<state>` refs and scene ids capture the same shot again without playing.

## Captions

Captions follow the Writing card. Store-screenshot captions stay under six
words and readable at thumbnail size.

## Formats

Store screenshots per store size; ads in 9:16, 1:1 and 16:9; trailers 15-30 s.

## Pictures

Image ads, store screenshots, key art, icons, event art and social posts are layered pictures the user edits
in Studio's picture editor. You edit the same picture with `mosim pic`: each change shows in the user's editor
at once and is one step they can undo, so they can take over at any point.

- `mosim pic formats`, then `mosim pic new <format> [--template <id>] [--name "…"]` starts a design with every
  size of its format; `mosim pic show <image>` lists its layers, sizes, history and AI jobs.
- A work can hold several pictures, each a tab in the user's picture editor with its own layers, undo and
  export (a set of store screenshots is one work, a picture per screen). `mosim pic new <format> --into <work>`
  adds a fresh one, `mosim pic copy <image> [--name "…"]` a copy to change.
- `add-game <image> <shot>` places the game's own render (it stays live when the game changes), `add-picture`,
  `add-text`, `add-shape`; `set <image> <layer> <path> <json>`, `filter`, `remove`, `ops` (raw ops), `undo`.
- `mosim pic ai <image> <tool> ["words"] [--layer <id>]`: remove-background, subject, fill (`--area X,Y,W,H`),
  extend (`--pad L,T,R,B`), upscale, restyle, variations (`--count`), make. The art agent makes it by default;
  `--by openai-image` or `--by openrouter` is a paid call Mosim makes and adds to your session. It lands as new
  layers (the subject as a mask) and hides, never changes, the layer it worked on. `--again <job>` remakes one.
- `mosim pic save <image>` makes the picture file. `mosim pic export <image>` writes it as a plain image to
  Studio's exports (each version; a design's other sizes only with `--sizes header,…` or `--sizes all`). Export
  just the pictures the user names ("the second one", "all three"), each into the work it's in: exporting
  never makes a new work. Mosim's window draws them, so it must be open.

Pictures made for Studio follow Making pictures below.

## Videos

Video edits are what Studio's video editor opens. You make and change the same edit with `mosim video`: each
change shows in the user's editor at once and is one step they can undo, so they can take over at any point.
An `@work:edits/<id>` is that edit: change it, don't start another. Each edit is one work in Studio with its
own folder, `.mosim/studio/edits/<id>/`; whatever you make or bring in for it (generated clips, game shots,
music) goes in that folder, so the work holds everything it uses.

- `mosim video list` shows the edits and the places a video can be made for.
- `mosim video new [files…] [--format video-ad] [--size 1080x1920] [--name "…"]` starts one.
- `mosim video add <edit> <file> [--at S] [--from S --to S] [--for S] [--track id|new]` puts a Studio video,
  picture or sound on the timeline (seconds; default after the last clip of its track). Words:
  `add <edit> --text "…" [--style title|subtitle|caption|name|punch] [--at S] [--for S]`.
- `mosim video ops <edit> '<json>'` does anything else the editor can (move, trim, split, delete with
  ripple, set a clip's `transform`/`look`/`volume`/`fadeIn`/`transition`/`duck`/`speed`, effects, keys,
  markers, track mix). Times in ops are microseconds; `undo` steps back.
- `mosim video sound <file>` gives a song's tempo, beats and hits, so cuts and words can land on them.

Check what you made, don't guess: `mosim video show <edit>` lists every clip with its times and says where
the picture is black; `mosim video look <edit> [--at 1,4.5] [--count 6]` draws the edit as it will export and
prints the stills to open and look at (captions readable? the right moment? nothing cut off for the shape?).
Look again after changes that matter.

`mosim video export <edit> [--to tiktok,…]` makes the MP4 (its own size, or one per place) into the edit's
exports, the same as the editor's Export button, waits for it and says which of the place's checks failed.
`look` and `export` are drawn by Mosim's window, so it must be open.

## Playable ads

A playable is a small copy of a slice of the game (a level, its actors, its sounds) that plays inside an ad.
It is a copy: the real game is never changed. It lives in `.mosim/studio/<id>/`:

- `src/index.html` and what it loads: the copy you make. Import pictures and sounds from code (or name them in
  the page) so they are packed inside the file; nothing may load from the internet.
- `playable.json`: its steps (intro, play, moment, end card) with their settings, the `things` the user can
  pick in the live view and their `knobs`, whole-ad `knobs`, `networks`, `store` links, and `from` (what it was
  copied from, like `scene:coin-run`). The user changes these in Studio's playable editor.
- The code reads settings from `window.mosimPlayable`: `knob(id, fallback)`, `thing(thing, id, fallback)`,
  `stepNow()`, `goto(step)`, `on(fn)` (settings changed live), `pick(thing)` (when the player taps a thing),
  `install()` for the install button (each network's own call is put in when packed), `end()`, and
  `ready(fn)` to start once the network says the ad may play.
- `mosim playable new --name "…"`, `mosim playable show <id>`, `mosim playable networks` (each network's file
  rules and where they come from), and `mosim playable pack <id>`: one file per network in `out/`, its size
  measured by pictures, sound and code, and checked against the network's rules.

## Made from the Studio home

The user asks for things from Studio's home ("15s TikTok ad from the boss fight, 4 hooks, EN + ES"). Make each
in its own Studio folder: video edits for videos, `mosim pic new <format>` for pictures (versions and
languages are layer versions and `langs` in the design), `mosim playable new` for playables.

## Making pictures (store images, ads, key art…)

You gather and judge; someone else draws. Every picture (store screenshots too, even "a game shot with a
caption") is made by the first of these that works:

1. **Art agent.** If one is set up, it designs the whole finished picture. Grab shots of the real game, write a
   request with `mosim art new` that says what each picture shows and its size, attach the shots as references
   (`--ref`, role "the real game: show this, don't invent features"), send it with `mosim art start --wait`.
2. **Image service.** If the art agent can't run, use `mosim gen image` with a shot as `--image` (it works when
   Settings has a picture service with its key).
3. **By hand.** Only if neither works: lay it out yourself from the shots, text and shapes.

If a way says it is not set up or fails to start, move to the next one. Tell the user which way you used, and
why if it wasn't the art agent.

Shots of the game come from `mosim show` (`scenario:<id> --at <s>` for the game at a Scenario, `ui:<screen>`,
`device:<id>` for a real phone; `mosim scenario list` names the Scenarios), or playing the game any way you're
good at. Use the moments that sell the game best.

Then put what came back into the Studio work: `mosim pic new <format>` (more screens with `--into <work>`),
`add-picture` for each result, and check it with `mosim pic save`. When it's ready, ask the user if they want
to change anything.

### Splitting a picture into layers

When a picture needs layers (so the user can move things around), split it into a **few big, meaningful
layers**: for example background, main character, other characters, effects, logo or text. Don't cut it into
tiny pieces. Same order as above:

1. **Art agent:** send the picture as an edit target and ask for each layer as its own see-through PNG.
2. **Image service:** ask for each layer on one flat colour that is nowhere in the art (bright green `#00FF00`
   or magenta `#FF00FF`), then remove that colour so the layer is see-through. Ask for the background with
   nothing on it.
3. **By hand:** cut the parts out yourself and fill what's left behind in the background.

Add each layer with `add-picture`, lined up where it was in the picture.

## Generated video and pictures

Generated footage comes from `mosim gen video "<prompt>" --seconds 5 --image <first frame> --opt
resolution=720p --opt ratio=9:16 --out .mosim/studio/<work folder>/<name>`, with the service and model picked in Settings;
Mosim holds the key and adds the cost to your session. Pictures from words work the same way (`mosim gen image`).
When that job is set to Agent in Settings, `mosim gen` says so instead: for pictures that means the art agent
(Making pictures); for video and sound, make it with your own tools and save it where it says. A capture of the game works as the first frame so the clip shows the real game. A video costs real
money.

## Renders

Stores reject pages and ads that show features the game doesn't have, so every picture is built from the
game's own shots and art (plus what the user provides), and shows only what the game really has. Renders stay local; the user uploads them.
