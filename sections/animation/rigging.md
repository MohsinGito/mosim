# Rigging with the rig kit

The plan format for `mosim rig`, and the art agent requests that worked.

## The commands

`mosim rig regions` numbers the master's regions; `cut` cuts the plan's pieces along its lines; `spikes` finds
the points of a cut piece (mane, crest) as strokes for the plan; `ask` makes one picture per drawn piece for
the art agent; `fit` puts drawings back where their piece sits; `compose` stacks every piece into the character; `build`
writes joints, meshes and wave moves from the plan; `film` renders every frame of a move; `audit` makes close-ups
that follow each part; `compare` picks the closer of two tries; `inventory` shows what moves in a reference move.

## The plan

`rig/plan.json` in the character folder. Canvas pixels of the master, y down. Pieces back to front.

```json
{
  "master": "master.png",
  "pieces": [
    { "name": "tail_a", "from": "drawn", "strokes": [[[650, 470], [680, 330], [600, 35]]], "tuck": "body",
      "joints": ["hip", "ta"], "falloff": 26 },
    { "name": "leg_hind", "strokes": [[[690, 870], [690, 960], [685, 1060]]], "hide": 70,
      "joints": ["hip", "hla", "hlb"] },
    { "name": "body", "regions": [12, 13, 40], "seeds": [[700, 820]], "joints": ["hip", "spine", "chest"], "falloff": 60 },
    { "name": "claw_1", "seeds": [[702, 1180]], "hull": true, "root_sweep": 1.0, "joints": ["c1"] },
    { "name": "ear", "from": "drawn", "outline": [[925, 420], [905, 300], [960, 395]], "joints": ["head", "ear"] }
  ],
  "cut": { "smooth_cuts": 6, "hide_k": 0.3, "max_hide": 90 },
  "order": "master",
  "front": [["ribbon", "chest"]],
  "joints": [
    { "name": "hip", "parent": null, "at": [640, 790], "tip": [790, 760] },
    { "autochain": "tail_a", "name": "ta", "parent": "hip", "on": ["body"], "n": 8 },
    { "chain": "rib", "parent": "chest", "along": ["ribbon"], "from": [880, 610], "to": [690, 640], "n": 7 },
    { "auto": "claw_1", "name": "c1", "parent": "toe", "on": ["toe"] },
    { "name": "hla", "parent": "hip", "at": [690, 860], "tip": [680, 985] },
    { "name": "hlb", "parent": "hla", "at": [680, 985], "tip": [688, 1112] },
    { "name": "hlp", "parent": "hlb", "at": [688, 1112], "tip": [722, 1175], "inherit": "noRotationOrReflection" },
    { "name": "hlt", "parent": null, "at": [688, 1112], "ik": ["hla", "hlb"] }
  ],
  "moves": {
    "idle": { "length": 4, "waves": [
      { "joints": "hip", "prop": "y", "amp": 4 },
      { "joints": "ta", "amp": 2.6, "delay": 0.17, "grow": 1.14, "phase": 0.0 },
      { "joints": "ta", "from": 3, "amp": 1.1, "delay": 0.12, "grow": 1.15, "phase": 0.7, "cycles": 2 }
    ] }
  }
}
```

**Pieces.** Guides for the cut: `regions` (numbers from `mosim rig regions`), `strokes` (polylines along the piece,
the best guide for long things), `seeds` (points inside). A piece with `"from": "drawn"` takes its picture from
`rig/drawn/` (the art agent, through `ask` and `fit`); its guides, `outline` or `box` only tell the tools where it shows.
`covers` lets one drawn piece stand for several cut ones (a leg with its paw). `base: true` marks a whole-frame edit
(the body with its moving parts removed): placed by a shift, never recoloured, not asked for piece by piece. Cut options per piece: `hide` (how
far its hidden part reaches, px), `free` (no shape limit on it), `hull` + `root_sweep` (small hard pieces: the hidden
part keeps the hull, the root is swept on under the piece in front). `tuck: "<piece>"`: grows from under that piece,
goes behind it, root carried on under it. `recolour: false`, `split: false` turn off those compose steps for a piece.

**Cut options** (`cut`): `smooth_cuts` (blur where there is no line, px; 0 off), `hide_k` / `max_hide` (hidden part
reach from the piece's size), `follow_strokes` (hidden parts of long pieces follow their strokes, default on),
`core_palette` (colours from this far inside), `feather` (soft edge where two pieces meet with no line, px; it can
open light cracks between fluffy pieces), `stroke_width_k`, `close_k`, `speck_max`, `gold_fix`.

**Order** (`compose`): `"plan"` keeps the list; `"master"` (default once drawings are in) asks the painting for every
overlap that involves a drawing. `front` pairs win over both.

**Joints** (`build`): a plain joint (`at`, `tip`), `chain` (n joints on the centre line of `along` pieces, `from` to
`to`), `autochain` (from where the piece touches `on` to its far point or `tip`), `strokechain` (along the piece's
first stroke), `auto` (one joint for a small piece). A leg is two joints, a foot with `inherit:
noRotationOrReflection`, and a target with `ik`: every move keeps that foot planted; the knee bends with the drop
(`leg_bend: [deg per px, max]`, default `[1.5, 8]`) and the bones give a pixel for the rest.
`origin` (the feet) defaults to the bottom middle of the art; `mesh_step` (px between mesh points, 26) and
`falloff` (px, smaller is stiffer between joints) shape the meshes.

**Piece joints.** `joints` lists joint or chain names (a chain name means all its joints). A split half
(`<piece>_back`) uses its piece's joints.

**Moves.** `length` seconds, `waves`, optional `keys` (`{ "joint": { "rotate": [[t, v]…] } }`) and `colors`
(`{ "slot": [[t, "rrggbbaa"]…] }`). A wave: `joints` (a chain or list), `prop` (`rotate` degrees, `x`/`y` px with y
up, `scale` as a ratio with `sy` its share on y), `amp`, `delay` (s per joint down the chain), `grow` (per joint
toward the tip), `phase` (s), `cycles` (per loop), `from` (first joint index). Waves on the same channel add.
`plant: false` on a move lets the feet go. The built moves are ordinary moves afterwards.

## Requests that worked

These are for cutting a new painting into a rig. A new look on a rig that already exists doesn't need them: see
the skill's "New look on an existing rig".

Ask pictures and `master.png` are attached to a request with `mosim art new … --ref`.

**A part, whole** (with `rig/asks/*.png`):

> Each ask image is a square crop of the character in master.png: ONE part in full colour, everything else faded
> grey, flat bright green background. For each, draw ONLY the full-colour part, alone and WHOLE, as a separate rig
> piece: same design, colours, markings, lineart and shading as master.png; same position, size, angle and curve in
> the frame; complete what is hidden behind other parts, continuing its own shape and outline to its root (a simple
> rounded end is fine); nothing else in the picture, a transparent background (real alpha, no green or other
> backdrop); same square framing. Save each as `<name>.png`.

For a leg add: "continue the top of the leg up into the body as the thigh or shoulder, ending in a rounded top well
inside where the body would be, so it can turn at the hip without a gap."

**The body without its moving parts** (master attached, one edit of the master, not an edit of an edit):

> The same character in exactly the same position, size and framing, the same colours (say what they are), with
> the [tails, ribbons, …] removed; where they were, finish the body as [fur] with a clean outline. Keep [the head,
> face, jewellery, …] exactly as they are. Transparent background (real alpha, no green or other backdrop). Make
> two independent tries.

Then `mosim rig fit <char> <file> --as body` (a whole-frame edit is placed by a shift) and `mosim rig compare` to
pick the closer try.

**Hidden part of a cut piece**: the piece on white with its hidden part in bright green, "paint only the green as
the plain continuation of this piece's own surface; never another body part; no outlines inside the green". Use
the painting as shading shapes only; its lines sit 1–2 px off the master's.
