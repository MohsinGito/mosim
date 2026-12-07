# Built-in demo packs

A demo pack put here (`<id>/demo.json`, `rig.json.gz`, `rig.atlas`, `images/`, `thumb.png`, made by
`runtime/scripts/demo-pack.ts`) is embedded in the core by `build.rs`. None ship today: demos made
from reference rigs (Heroine and the rest) live in `~/.mosim/demos/<id>/` on the machine that made
them, and the core serves them from there. This folder stays so `build.rs` has something to watch.
