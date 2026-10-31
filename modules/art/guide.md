---
name: art
description: Request, generate, and integrate a game's raster art with Codex. Use for sprites, icons, UI art, backgrounds, delivered assets, trimming, and atlas packing. Supports direct built-in generation or an agent calling Codex CLI.
---

# Art

Automate the request → image generation → project folder handoff. Use built-in image generation on the signed-in account. Codex CLI is a supported automation route, but copying Work mode's message formatting does not reproduce its session, hidden instructions, or guarantee identical image quality.

## Request

Read the game's docs and its art notes (klin.json `notes.art`).

Save a concise brief in `$KLIN_ART/<slug>/request.md` (klin.json `art.requests`). Existing `<slug>.md` briefs also work. Put actual visual references in `<slug>/reference/`; name each reference's role in the brief (style, layout, character identity, or edit target).

```md
# Store badges
For: offer cards, readable at 60 design pixels.
Style: match reference/kindling.png for outlines, palette, and shading.

Files:
- badge_hot.png — square, transparent. Orange badge with a flame. No text.
- ribbon_corner.png — square, transparent. Red corner ribbon with gold edges. No text.

Return: separate PNGs with real transparency; preserve full-resolution originals.
Game export sizes: badge_hot.png 256x256; ribbon_corner.png 256x256.
```

File lines must start `- name.png` (simple filenames, no subdirectories). Separate intended display/export dimensions from original generation resolution. Preserve the user's composition and style; do not invent creative constraints. If exact source dimensions are essential (e.g. aligned layers), state that explicitly and report generator limitations.

After saving the brief, start `bun $KLIN_HOME/agents/art.ts start <slug>` right away (it runs detached). Build the feature while it runs, then show the PNGs and integrate when it finishes. Don't wait for anything else unless the user says so.

## Generate

**In a chat with the built-in image tool:** use it directly; do not launch another agent unnecessarily. Read the installed imagegen skill. Inspect local references and include their actual image inputs in the generation call using the tool's supported mechanism. Generate each distinct asset separately. Review subject, style, silhouette, transparency, and readability at its intended size. Make at most one targeted correction per asset unless the user asks for more. Copy the selected original byte-for-byte to `<slug>/originals/name.png` and `<slug>/in/name.png`. Save actual prompts, reference inputs, source paths, and any disclosed image model in `generation.json`; use `null` for undisclosed model information.

**From another agent or shell:** run from the game root:

```bash
bun $KLIN_HOME/agents/art.ts start <slug>   # detached; writes .codex.out and .exit
bun $KLIN_HOME/agents/art.ts wait <slug>    # exit 0 ok, 2 failed, 3 still running: call again
python3 $KLIN_HOME/modules/art/codex_art.py <slug> [--model id] [--effort level] [--dry-run]   # foreground
```

The helper attaches every supported image under `reference/`, uses the CLI's configured agent model with reasoning effort `high`, and requests built-in image generation. The agent model prepares the request; it is not the image generator model. Optional `--model <id>` and `--effort <level>` let the user choose the agent settings. These settings do not guarantee better art or match Work mode. `--dry-run` prints the exact command, references, and prompt without calling a model or writing outputs.

The helper preserves originals, validates PNGs and requested transparency, records source hashes and raw CLI events, and copies originals into `in/` without resizing. Pillow is required for validation. It never silently substitutes an image API, SVG, drawing code, or a different image model. If built-in generation is unavailable, report that limitation; API use is a separate explicitly chosen workflow.

Run in the host's background command facility when necessary, then wait using that host's completion/session tools. Default timeout is 30 minutes (`--timeout <seconds>`). Do not impose a shorter arbitrary 10-minute timeout. Do not automatically retry a failed or timed-out run: inspect its `.runs/<run-id>/` logs first, because some images may already have generated. Partial files remain in that run folder and successful files are preserved on subsequent runs. Exit 2 means incomplete or invalid deliverables; another nonzero exit preserves the CLI failure.

`generation.json` contains the agent's backend report and locally checked file hashes; it is not independent proof of an undisclosed backend model. Raw `events.jsonl` and `codex.log` are kept per run. Show the saved PNGs to the user before integrating; apply requested revisions in a new slug/version so previous originals survive. Existing valid PNGs in `in/` are kept on rerun, including legacy/manual deliveries; their provenance may be unknown. A fresh slug is the cleanest comparison against Work mode.

## Integrate

Keep `originals/` and `in/` untouched. Make game-sized derivatives in the game's asset folders (`$KLIN_PNG`).
Follow the game's art notes for authoring scale, sheets and how art is drawn.

```bash
bun $KLIN_HOME/agents/art.ts trim $KLIN_ART/<slug>/in --out $KLIN_PNG/<kind> --max 512
```

Choose the maximum from the largest actual draw size, not a blanket 512. Use `--no-trim` for aligned layers and 9-slice art. `--square N` centers icons; `--crop x,y,w,h` crops first; `--size WxH` can stretch, so use only when intended.

A frame or panel whose middle came back see-through or noisy: `bun $KLIN_HOME/agents/art.ts fill <in/name.png> --out <tmp.png>` floods it with the art's own panel colour (flat for 9-slice), then trim with `--no-trim`. It prints rim widths as inset hints.

Atlases (if the game packs with `$KLIN_PNG/sheets.json`): add or extend an entry, then rebuild only changed sheets:

```bash
bun $KLIN_HOME/agents/art.ts pack --list
bun $KLIN_HOME/agents/art.ts pack --only <sheet>
```

After integration, run the game's gate. Inspect affected screens on a small and a large phone. Report unperformed visual checks honestly.

Official behavior: [image generation](https://learn.chatgpt.com/docs/image-generation), [non-interactive CLI](https://learn.chatgpt.com/docs/non-interactive-mode). CLI capabilities vary by installed version and account; do not claim exact Work parity.
