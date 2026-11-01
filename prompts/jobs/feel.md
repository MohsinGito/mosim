# Feel: {{NAME}}

Make this moment of the game feel great: a feedback sequence of VFX, motion and sound. The user previews it in Klin's Feel tab.

From the user:

{{ASK}}

The sequence is `{{FEEL_JSON}}`; its textures, sheets and sounds go in `{{SEQ_DIR}}/`. It may already have layers: keep what works.

1. Read `{{KLIN}}/modules/feel/guide.md` (the format and how to make good textures), then the Style guide above.
   Look at how the game already does effects and where this moment happens in the code, so sizes and colours fit.
2. Write `{{FEEL_JSON}}` with `builtin:` textures first, then tell the user in one line it's ready to preview.
   Put the reasoning (what each beat is for) in its `notes`.
3. If the style needs its own textures, brief Codex for them (textures, not animations; white on transparency when tinted),
   copy the picks into `{{SEQ_DIR}}/textures/`, and switch the layers to them. Same for a short sound, if it should have one.
4. Don't change game code. Say what you made in a few lines, ask the user to preview it in the Feel tab, and end with `STATUS: done`.
   If they reply with changes, edit the sequence and repeat.
