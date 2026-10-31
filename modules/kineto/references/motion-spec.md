# Motion spec

One file per animation: `motions/<name>.json`. `kineto motion <dir>` turns it into keys.

```json
{
  "name": "walk", "fps": 30, "frames": 24, "loop": true,
  "poses": { "contact": { "@hip": { "y": -5 }, "thigh_f": { "rotate": 20 } } },
  "keys": [ { "frame": 0, "pose": "contact" }, { "frame": 12, "pose": "contact", "mirror": true } ],
  "layers": [ { "type": "overlap", "chain": ["@trunk[0]", "@head"], "delay": 2 } ]
}
```

## Poses

- Bone name, `@role`, or `@role[i]` for one bone of a chain role (`@arm_f[1]` = forearm).
- Channels, all relative to the setup pose: `rotate` (deg, + = counter-clockwise), `x`, `y` (px along the parent bone's axes), `sx`, `sy` (scale factors), `shx`, `shy`.
- `wx`, `wy`: px on screen (x right, y up), whatever the parent points at. Use them to sink, lift or slide a bone under a tilted or upright parent.
- `[value, ease]` overrides the ease for one channel (`[22, "linear"]` for a planted foot).
- A channel missing from a pose gets no key there. The curve flows through.

## Pose library

`poses.json` next to `motions/`: poses every motion of this character can use. Same format as `poses` above.

- A key's `pose` can be a library name, or a list that merges (later wins): `"pose": ["guard", "angry"]`.
- `"$swap": { "eyes": "eyes--closed" }` in a pose swaps images. A later key whose poses don't name that slot puts it back. A `swap` layer on the slot wins.
- `kineto pose <dir> <anim> <frame> <name>` saves a pose from an animation. `--bones` keeps only some bones (`@arm_f` = the whole chain).
- Saved poses only hold channels that differ from setup. To return to rest, key a pose with explicit zeros.

## Keys

- `frame`, `pose`.
- `ease`: how motion arrives at this key.
  - `auto` (default): smooth through, eases only where the motion turns. Use this almost always.
  - `hold`: eases in and out of this pose (a real stop).
  - `in` (speeds up into it: strikes), `out` (slows into it: landings), `inOut`, `snap` (fast then settles: reactions), `overshoot`, `backIn`, `linear`, `stepped`, or `[x1, y1, x2, y2]`.
- `mirror`: swaps `_f/_b`, `_l/_r` bones. The second half of a walk.
- `amount`: 0..1 toward the pose (a breakdown).
- `only`: limit the key to some bones.
- A loop gets its last key copied from frame 0.

## Layers (passes on top)

| type | does | fields |
|---|---|---|
| `overlap` | children trail the first bone | `chain`, `delay` (frames per link), `gain`, `channels` |
| `wave` | sine down a chain (tails, hair) | `chain`, `amp`, `period` (divide `frames`), `lag`, `gain`, `phase`, `channel` |
| `squash` | squash (+) / stretch (−), volume kept | `bone`, `at: [{frame, amount, width}]` |
| `settle` | damped wobble after an impact | `bone`, `frame`, `amp`, `freq`, `decay`, `channel` |
| `shake` | impact shake, fades out | `bone`, `from`, `to`, `amp`, `channels` |
| `drift` | tiny life during holds | `bones`, `from`, `to`, `amp` |
| `swap` | attachment change (blink, mouth, hand, fx) | `slot`, `keys: [{frame, part}]`; `part: null` hides |
| `color` | tint keys (hit flash, fx fade: alpha in `rrggbbaa`) | `slot`, `keys: [{frame, color}]` |
| `event` | game event (footstep, hit, sound) | `frame`, `name` |
| `ik` | IK mix / bend keys | `name`, `keys: [{frame, mix, bend}]` |
| `physics` | physics settings, reset | `name`, `keys: [{frame, reset, mix, inertia, ...}]` |
| `sequence` | flipbook playback | `slot`, `keys: [{frame, mode, index, delay}]`; `delay` = animation frames per image |
| `path` | path position, spacing, mixes | `name`, `keys: [{frame, position, spacing, mixRotate, mixX, mixY, ease}]` |
| `transform` | transform constraint mixes | `name`, `keys: [{frame, mix, mixRotate, mixX, mixY, mixScaleX, mixScaleY, mixShearY, ease}]` |

- `sequence` modes: `hold` (show `index`), `once`, `loop`, `pingpong`, `onceReverse`, `loopReverse`, `pingpongReverse`.
- `path` / `transform` keys move linearly; `"ease": "stepped"` on a key jumps to it. Fixed positions and length spacings are canvas px.
- Skins and track layering aren't in motion files: the game picks them at runtime (SKILL.md, "In a game").

## Rules

- Recompiling replaces only the animations named in `motions/`.
- An animation changed in the editor is skipped (`--force` overwrites it).
