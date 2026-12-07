# Motion craft

How motion is said in Mosim's files, and what the lint and render tools look at. The bar is a shipped mobile
RPG: snappy pose-to-pose combat, hair and cloth that sway on their own, hits sold by timed flashes and camera punches.

## Timing and spacing

`snap`, `smooth`, `hold` and `linear` spacing carry the snap, not easing presets. `mosim anim lint` flags
even gaps (`anim.even-spacing`). `mosim show move:<char>/<move>` shows each pose as a still and draws the
trails of hands, feet and weapon tips; `--silhouette` shows each pose as a black shape. Overshoot is an extra
pose, not a curve setting. Picture swaps (`"look": "fist"`) are stepped, so they land exactly on their pose.

## Overlap

`feel.overlap` (by chain depth) and `offsets` (per joint, frames) shift joints in time. Every joint keyed on the
same frames is lockstep (`anim.lockstep`). Dangles add follow-through on their own, so they are not keyed.

## Weight

`feel.weight` sets how heavy a move feels. Pinned feet never slide (`anim.foot-slide`).

## Beats

A `moment` beat fires a Feel moment (shake, flash, stop time and sound together), a `signal` (`hit`) tells
gameplay to apply damage, and an `fx` beat spawns an effect.

## Reference numbers

From the reference study (30 fps): idle 2.67 s, run 0.67 s, hit 0.5–0.67 s, block 0.5 s, die 1.0 s, stun 1.33 s,
knock-up 1.5 s, skill median 1.33 s; mixes 0.1 s. `mosim anim lint` notes a length far from it as info only.

## Rig controls

A character at the reference bar uses more than joints and stiff pieces. What each control is for:

- Long soft parts bend over three or more joints (wings, tails, manes, capes), so they curve instead of folding at
  one hinge. Give them a mesh over the whole chain and, when they should move by themselves, a dangle.
- Faces and cloth change shape, not only angle: a cheek puffs on a roar, eyes squash on a blink, a cape billows on
  a landing. Shape keys do that, keyed by weight like any other key.
- Props and heads point at things: a handle with `aim` turns a gun or a head toward a goal, and `live` lets the
  game aim it at the player while the move plays.
- Things that move together are keyed once: pupils follow one eye target, wheels follow one wheel, a held prop
  follows the hand, wings that flap together follow one wing. Walks and runs move each side on their own, so a
  left/right follow is switched on only in the moves where both sides move as one.
- Snakes, vines and treads slide along a line: a path and one position key do what dozens of joint keys would.
- Fights need shapes: hurt boxes from the body's outline, points where fx spawn, masks for windows and portals.
- `mosim anim target` compares with a reference by its numbers: joints, meshes and keys per second.
