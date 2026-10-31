# How to animate (pro rules)

What separates pro motion from robot motion. Follow it every time.

## Work order

1. **Story first.** One line: who, what, how they feel (heavy, sneaky, cocky). See Acting.
2. **Key poses.** The extremes only (contact, windup, strike). Strong, readable silhouettes. Check them in `--sheet`.
3. **Timing.** Frame numbers for each key. Most of the feel is here. Check it with `render --blocking`.
4. **Breakdowns.** The in-between pose that sets the arc (`passing`, `amount`).
5. **Spacing.** Eases. `auto` through breakdowns, `hold` only at real stops.
6. **Passes.** Overlap, squash, settle, drift, physics.
7. **Review.** `lint`, then `--arcs` and `--gif`. Fix, repeat.

## The rules

- **Never ease every key.** It stops at each pose and looks robotic. Let `auto` flow through.
- **Arcs.** Hands, feet and head travel on curves. Straight trails in `--arcs` = fix.
- **Overlap.** Children trail parents by 1-3 frames (head after torso, forearm after arm, tail tips last). Nothing starts and stops together.
- **Anticipation.** Move a bit the other way before a big move (crouch before a jump, pull back before a punch). Not for reactions (hits).
- **Snappy strikes.** Slow windup, 1-3 frame strike, long settle. Contrast is power.
- **Squash and stretch.** Keep volume. Small on solid things (0.03-0.08), big on soft ones.
- **Follow-through and settle.** After a stop, loose parts overshoot and wobble back.
- **Moving holds.** Never fully still for more than ~0.3 s. Add `drift` or breathing.
- **Weight.** Heavy things are slow to start and slow to stop. Light things are snappy.
- **Asymmetry.** Arms don't mirror exactly. Offset left and right by a frame or a few degrees.
- **Feet.** A planted foot stays still (or slides back at a constant speed in an in-place cycle: `linear`). Never let an IK leg pull straight.
- **Silhouette.** Limbs off the body at key poses, so the shape reads at small size.

## Timing guide (30 fps)

| move | frames | notes |
|---|---|---|
| walk cycle | 24-32 | contact 0, down 3, passing 6, up 9, mirror at 12 |
| run cycle | 14-18 | feet leave the ground; bigger lean and bob |
| idle | 45-90 | breath: rise/stretch, settle; blink every 2-4 s |
| attack | 18-30 | anticipation 6-10, strike 1-3, follow 4-8, recover 8-12 |
| hit | 12-20 | snap back 2, settle 6-10, recover |
| death | 30-50 | hit, fall with gravity (`in`), land, bounce/settle, still |
| jump | 20-36 | crouch 4-6, launch 2, rise `out`, hang, fall `in`, land squash, recover |
| cast | 24-40 | gather (slow), hold glow, release (snap), settle |
| victory | 30-60 | big up pose, held with moving hold, loopable |

## Acting

A recipe is a start, not the answer. Every animation gets the character's personality and one beat only they would do.

**Personality line.** One line before any keys: "a greedy rat boss, heavy, smug, a coward when hurt". Every timing and pose choice follows it.

| personality | timing | poses | passes |
|---|---|---|---|
| heavy, brute | slow starts, long windups, big holds on impact | low hip, wide stance, head forward | big `shake` on contact, slow `settle` |
| light, quick | short, snappy, few holds | up on the toes, lean forward | small fast `settle`, quick overlap |
| sneaky | slow, then sudden | hunched, low, elbows in | eyes swap before the body moves |
| cocky, smug | relaxed, late reactions | chest out, chin up, one hand idle | slow `drift`, a lazy extra beat |
| cute, small | bouncy, slightly fast | round shapes, big head tilts | big `squash`, overshoot |
| creepy | uneven, jerky, stops dead | twisted, off-balance | `stepped` or `snap` keys, no breathing |
| old, tired | late starts, long settles | stooped | heavy breathing, wobble |
| mechanical | `linear` moves, hard stops | straight lines | `shake` on stops, no overlap |
| magic, floating | slow `inOut`, never touches down | open arms, toes down | `wave` on cloth and hair, constant `drift` |

**Signature beats.** Pick one per animation. Small, readable, on-character:

- idle: a fidget every few loops worth (scratch, look over the shoulder, weapon spin, adjust a hat, yawn), a blink that's late on one eye.
- walk, run: a swagger in the hip, a hop every other step, arms that drag, a tail that leads.
- attack: an extra flourish after the hit, a taunt at the windup, a two-hit rhythm that breaks on the third.
- hit: react to where it came from; a cute one squashes flat, a brute barely flinches, a coward covers its head.
- death: dramatic (stagger, knee, fall) or comic (spin, pop, flatten). Match the game's tone.
- victory: what the character wants most (counts coins, flexes, bows, dances badly).
- talk: gestures on the stressed words, head nods, not a mouth flapping on a still body.

**Fx and juice.** Each strike gets a hit event and, if the game has them, a slash or dust fx. Landings get dust. Casts get a glow that grows on the gather and pops on release. Put fx in hidden slots (SKILL.md, Gotchas).

**Push it.** If a pose reads as "fine", push it 20-30% further. Game characters are small on screen: subtle reads as stiff.

**Variety.** A one-shot the player sees often (attack, hit) wants 2 versions. Name them `attack`, `attack_2`. The game picks one.

## Facing and signs

- Characters face right (+x). y is up.
- A limb pointing down: + rotate swings it forward.
- The trunk pointing up: − rotate leans forward.
- IK feet: move `@foot_*_target` x/y; knees follow.
- `x`/`y` run along the parent bone. Under an upright body, `x` is up. Say `wx`/`wy` to mean screen directions.

## Review checklist

- `lint` clean (or each warning understood).
- `--sheet`: every key pose reads as a silhouette.
- `--arcs`: smooth curves; dots wide apart = fast, bunched = slow, where you meant.
- `--gif`: watch it loop 5 times. Look for pops, floaty bits, frozen bits.
- In the editor: play at 0.25x and 1x, mix into other animations.
