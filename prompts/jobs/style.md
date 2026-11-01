# Write the style guide

The user wants a style guide for {{GAME}} that every Klin tool follows: Codex art, VFX and feedback sequences, sound, video.

From the user:

{{ASK}}

1. Look at the game: {{DOCS}}, its art (shipped PNGs, sprite sheets, UI), its existing effects and tweens, and its sounds.
2. Write `{{STYLE_FILE}}` as JSON with these keys (plain, specific words; a few sentences each):
   - `summary`: the game in one paragraph: genre, mood, who it's for.
   - `palette`: 5 to 10 hex colours actually used by the game's art.
   - `art`: rendering style, outlines, shading, proportions, texture, how UI looks.
   - `motion`: how things move and react: easing, timing, how big hits and rewards feel, how much shake and flash suits it.
   - `audio`: instruments, tone, loudness, what pickups and hits sound like.
   - `avoid`: what would look or sound wrong for this game.
3. Copy 3 to 6 images that best show the style (characters, UI, a scene) into `{{STYLE_REFS}}/` with short names.
   Copy, never move; keep the originals where they are.
4. Tell the user what you wrote in a few lines and ask them to check the Style tab. End with `STATUS: done`.
