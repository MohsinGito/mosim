Build phase {{PHASE}} of {{GAME}} {{VERSION}}: `{{FILE}}`. The user has said build.

1. Read {{DOCS}}, `{{PLANS}}/{{VERSION}}/README.md` and the phase file.
2. Art first: write every brief the phase needs with the Request rules in `{{KLIN}}/modules/art/guide.md`, then start them all:
   `bun {{KLIN}}/agents/art.ts start <slug>...`. Write the slugs as a JSON array to `{{ART_LIST}}` (`[]` if none).
3. Build the phase while art runs. Placeholders for art: absolute minimum effort.
4. Wait for art: `bun {{KLIN}}/agents/art.ts wait <slug>...`. Exit 3 means still running: run it again.
   Exit 2: read `.codex.out` and `.runs/`. Images in the run's `generated/` are fine to use: copy them unchanged into
   `in/` and `originals/`. If images are missing, restart that slug once with `art.ts start`. You own finishing the phase.
5. Integrate the art with the Integrate rules in `{{KLIN}}/modules/art/guide.md`. Never change images in `originals/` or `in/`.
6. Run the gate: {{GATE}}.
7. Write what you did in the phase file's "Progress" section.

Game notes:

{{BUILD_NOTES}}

{{ART_NOTES}}

Style guide:

{{STYLE}}

Don't commit. No sub-agents. End with a short summary: built, left, unsure.

Never release: no `git push`, PR, deploy, upload, store submission or turning anything live. Write release steps as a checklist for the user instead.
