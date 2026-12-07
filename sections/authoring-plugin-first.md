## Authoring: through the plugin (measurement arm)

This game is built plugin-first, to compare with plain Phaser (doc 25 A9). Make every visible object as content
and create it through `this.mosim`:

- Each object is an actor file (`.mosim/content/actors/<id>.actor.json`) or a node in a scene file
  (`.mosim/content/scenes/<id>.scene.json`). Create it with `this.mosim.actor("<id>", x, y)` or
  `this.mosim.scene.load("<id>")`, never `this.add.*`.
- Put tunable values in the content files or a config (`this.mosim.config.use("player")`), not in code.
- Code holds only rules and state: input, physics, scoring, spawning (by calling `this.mosim.actor`).
