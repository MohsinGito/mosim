# Body plans

Standard bone names and roles. Use them so motion recipes work on any character.
`_f` = front (near the camera), `_b` = back. Characters face right.

## Biped

- Bones: `root > hip > torso (> chest) > neck? > head`
  - arms: `torso > upperarm_f > forearm_f > hand_f`, same for `_b`
  - legs: `hip > thigh_f > shin_f > foot_f`, same for `_b`
  - targets on `root`: `foot_f_target`, `foot_b_target`. IK `thigh > shin` to each.
  - face on `head`: `eyes`, `mouth`, `brow`
- Roles: `hip`, `trunk` [torso, chest], `head`, `arm_f` [upper, fore], `hand_f`, `leg_f` [thigh, shin], `foot_f`, `foot_f_target`, same for `_b`, `eyes`, `mouth`
- Parts: head, torso, arm_f, arm_b, leg_f, leg_b, (hand_f, hand_b, foot_f, foot_b if drawn apart), eyes, eyes--closed, mouth, mouth--open
- Chibi: head is 40-50% of height. Short limbs: one part per limb, weighted mesh over 2 bones. A leg drawn with its foot also gets a foot bone on the IK target, so the foot stays flat. Hide hip joins under the torso.
- Normal proportions: split hands and feet into their own parts. Neck bone. Optional `chest` for twist.

## Quadruped

- Bones: `root > hip > trunk_1 > trunk_2 > chest > neck > head`
  - legs per corner: `thigh_fl > shin_fl > paw_fl` (fl, fr, bl, br; `l` = near, `r` = far)
  - tail: `hip > tail_1 > tail_2 > tail_3`
  - targets: `paw_fl_target`... IK on each leg.
- Roles: `hip`, `trunk` [...], `chest`, `head`, `leg_fl`... , `paw_fl_target`..., `tail` [...], `jaw`, `ears` [...]
- Parts: body (one mesh over the trunk bones), head, jaw, 4 legs, tail, ear_l, ear_r, eyes, eyes--closed

## Flyer

- Biped or quadruped body, plus wings on `chest`:
  - `wing_f_1 > wing_f_2 > wing_f_3`, same for `_b`
- Roles: add `wing_f` [...], `wing_b` [...]
- Parts: wing_f, wing_b (each one weighted mesh over 3 bones), plus a folded swap: wing_f--folded

## Blob / slime

- Bones: `root > base > body > top`, plus `face` on `body`. Optional `side_l`, `side_r` on `base`.
- Roles: `hip` = base, `trunk` [body, top], `head` = top, `eyes`, `mouth`
- Parts: body (weighted mesh over base, body, top, sides), eyes, eyes--closed, mouth, mouth--open
- Squash and stretch carries all the acting. Keep the bottom flat on the ground.

## Serpent / tails / chains

- Bones: a chain `seg_1 > seg_2 > ... > seg_n`, 6-12 links, each about the body's width long.
- Roles: `trunk` [seg_1...seg_n], `head`, `tail` [last few]
- Parts: body (one weighted mesh over the chain), head, jaw
- Physics on the last 3-4 links, softer toward the tip.

## Prop / effect

- Bones: `root > prop`, plus a chain for anything that bends (flag, rope).
- Effects (slash, dust, sparkles): their own bone on `root`. Swaps for flipbook frames (`fx--1`, `fx--2`...), additive blend.
- Roles: `prop`, `fx`
