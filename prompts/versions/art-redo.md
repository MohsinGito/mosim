Phase {{PHASE}} of {{GAME}} {{VERSION}}: swap reviewed art in `{{SLUG}}` for its redo `{{REDO}}`.

- The user rejected these images and the redo made new ones: {{FILES}}.
- New images are in `{{ART}}/{{REDO}}/in/` (or its latest run's `generated/`).
- Copy each unchanged over the same name in `{{ART}}/{{SLUG}}/in/` and `originals/`.
- Run the Integrate rules in `{{KLIN}}/modules/art/guide.md` for these files only.
- Run the gate: {{GATE}}.

Don't commit. No sub-agents. End with a short summary.

Never release: no `git push`, PR, deploy, upload, store submission or turning anything live.
