# New character: {{NAME}}

Brief from the user:

{{BRIEF}}

Make this character with Kineto, start to finish. Folder: `{{DIR}}`. Its brief is in `{{DIR}}/brief.md`.

1. Read `{{KLIN}}/modules/kineto/SKILL.md` and the game (style, size on screen, other characters in `{{SHIPPED}}`).
2. Plan in five lines: body plan, tier, animation set, personality, one signature move. Write them to `{{DIR}}/plan.md`.
3. Art: {{ART}}
4. Ingest, autorig, rig, write motions, lint, render a sheet and gif per animation into `{{DIR}}/review/`.
   Look at them and fix what's off before you call it done.
5. Ship into the game: `bun {{KLIN}}/modules/kineto/tools/kineto.ts ship {{DIR}} .`
6. Tell the user one line per animation. Don't open the editor: the app shows it.
