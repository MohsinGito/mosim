# {{MODE}} animation `{{ANIM}}` for {{NAME}}

From the user:

{{ASK}}

- Character folder: `{{DIR}}`. Read `{{KLIN}}/modules/kineto/SKILL.md` and `{{KLIN}}/modules/kineto/references/motion-craft.md` first.
- Use the motion spec route (`{{DIR}}/motions/{{ANIM}}.json`, then `kineto.ts motion`). Start from the closest example.
- {{LOOP}}
- Lint clean, then render the sheet, arcs and gif into `{{DIR}}/review/`. Look and fix before you show.
- Ship again so the game has it: `bun {{KLIN}}/modules/kineto/tools/kineto.ts ship {{DIR}} .`
- No source folder (only a shipped export in `{{SHIPPED}}/{{NAME}}`)? Say so and ask before rebuilding one.
