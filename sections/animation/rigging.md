# Rigging with the rig kit

The plan format for `mosim rig`, and the art agent requests that worked.

## The commands

`mosim rig regions` numbers the master's regions; `cut` cuts the plan's pieces along its lines; `spikes` finds
the points of a cut piece (mane, crest) as strokes for the plan; `fit` puts drawings back where their piece sits
(by shape, so any framing works); `compose` stacks every piece into the character; `build`
writes joints, meshes and foot handles from the plan (moves are move files, written after). Its pictures are the
newest ones: the Scene tab's pieces as they are now (the scene stays), unless `cut`/`compose` made pieces after
it. The body starts over from the plan: added looks stay, other body.json edits (weights, handles) go; `film` renders every frame of a move; `audit` makes close-ups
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
  ]
}
```

**Pieces.** Guides for the cut: `regions` (numbers from `mosim rig regions`), `strokes` (polylines along the piece,
the best guide for long things), `seeds` (points inside). A piece with `"from": "drawn"` takes its picture from
`rig/drawn/` (the art agent, then `fit`); its guides, `outline` or `box` only tell the tools where it shows.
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
noRotationOrReflection`, and a target with `ik`: `build` makes the target a handle on the foot that bends the two leg joints.
It is free: keyed legs play as keyed, and a pose that wants the foot planted says `"pin": true`.
`origin` (the feet) defaults to the middle of the art's lowest pixels, so set it for a floating or long-tailed
character (the spot under its body where the game stands it); `mesh_step` (px between mesh points, 26) and
`falloff` (px, smaller is stiffer between joints) shape the meshes.

**Piece joints.** `joints` lists joint or chain names (a chain name means all its joints). A split half
(`<piece>_back`) uses its piece's joints.

## Requests that worked

These are for cutting a new painting into a rig. A new look on a rig that already exists doesn't need them: see
the skill's "New look on an existing rig".

Attach `master.png` to a request with `mosim art new … --ref` and say in words which parts you need.

**All the parts on one sheet** (the master attached; this made the cleanest joints):

> master.png is the character (look, proportions, colours, lineart, identity). Study how the demo rigs' parts make
> seamless joints [paths to a demo's `parts/`]: where a part goes under its neighbour its outline stops and its
> plain colour carries on, crisp, deep under it; no rim, cap or fade. Draw ONE picture: these parts laid out apart
> on a transparent background, clear space between them, all at the same scale and proportions as master.png, each
> at its angle there: [wing_far: open root under the body; body: open neck under the head; head: full outline;
> jaw: open hinge end under the head; leg_near: hip to claws in one piece, open top under the body; …].

A first try may come back with blurry or fringed open ends; a redraw that names that fixes it.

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
