# Wire in: {{NAME}}

The user approved the feedback sequence `{{FEEL_JSON}}` (assets in `{{SEQ_DIR}}/`) and wants it in the game.

From the user:

{{ASK}}

1. Read `{{KLIN}}/modules/feel/guide.md` ("Wiring into the game") and find where this moment happens in the code.
   If it isn't clear where it should play, ask and stop.
2. Port it with the game's own tools (its particles, tweens, camera shake, sound loading) where the game has them;
   use Klin's runtime only where it doesn't. Copy textures and sounds into the game's assets the way it already keeps them.
   Keep the timings, amounts and colours from the sequence.
3. Hit-stop pauses the game's own clock; skip it if the game can't. Respect any settings for reduced motion or haptics.
4. Run the gate: {{GATE}}. Tell the user how to trigger it in the Play tab, and end with `STATUS: done`.
