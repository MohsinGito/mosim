# spikes <piece>[+<piece>…] [min_len]: the spikes of a shape found by the tool (mane points, crest spikes, strands).
# Skeleton of the shape -> its end points (tips) -> each tip's branch back to where the shape gets wide (the root).
# Prints one stroke per spike, ready to paste into the plan as a new piece's `strokes` (the cut then splits along
# the art's own lines). It also finds false spikes (a bump of the outline): look at the picture and keep the real ones.
import json

import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from skimage.graph import route_through_array
from skimage.morphology import skeletonize

import common as C


def main(args):
    if not args:
        C.die('usage: mosim rig spikes <char> <piece>[+<piece>…] [min_len]')
    plan = C.load_plan()
    import os
    if not os.path.exists(C.path('cut', 'pieces.npy')):
        C.die('run `mosim rig cut` first: spikes are found on a cut piece')
    seg = np.load(C.path('cut', 'pieces.npy'))
    names = C.piece_names(plan)
    want = args[0].split('+')
    min_len = float(args[1]) if len(args) > 1 else 40
    m = np.zeros(seg.shape, bool)
    for w in want:
        if w not in names:
            C.die(f'no piece {w!r}')
        m |= seg == names.index(w) + 1
    m = nd.binary_fill_holes(nd.binary_closing(m, iterations=2))
    dist = nd.distance_transform_edt(m)
    sk = skeletonize(nd.binary_opening(m, iterations=2))
    ys, xs = np.nonzero(sk)
    nb = nd.convolve(sk.astype(int), np.ones((3, 3), int), mode='constant') - 1
    ends = [(y, x) for y, x in zip(ys, xs) if nb[y, x] == 1]
    cy, cx = np.unravel_index(np.argmax(np.where(sk, dist, 0)), dist.shape)
    cost = np.where(sk, 1.0, 1e4)
    core_w = dist[cy, cx]
    spikes = []
    for e in ends:
        path_, _ = route_through_array(cost, e, (cy, cx), fully_connected=True, geometric=True)
        path_ = np.array(path_)
        w = dist[path_[:, 0], path_[:, 1]]
        k = np.argmax(w > 0.55 * core_w) if (w > 0.55 * core_w).any() else len(path_) - 1
        seglen = np.hypot(*np.diff(path_[:k + 1], axis=0).T).sum() if k > 1 else 0
        if seglen < min_len:
            continue
        stroke = path_[:max(int(k * 0.8), 2)]
        spikes.append(dict(tip=[int(e[1]), int(e[0])], root=[int(path_[k][1]), int(path_[k][0])],
                           length=round(float(seglen)), stroke=[[int(x), int(y)] for y, x in stroke[::6]]))
    keep = []
    for s in sorted(spikes, key=lambda s: -s['length']):
        if all(np.hypot(s['tip'][0] - t['tip'][0], s['tip'][1] - t['tip'][1]) > 25 for t in keep):
            keep.append(s)
    im = Image.fromarray(C.load_master(plan)[..., :3].copy())
    d = ImageDraw.Draw(im)
    for i, s in enumerate(keep):
        d.line([tuple(p) for p in s['stroke']], fill=(0, 255, 0), width=4)
        d.ellipse([s['root'][0] - 5, s['root'][1] - 5, s['root'][0] + 5, s['root'][1] + 5], fill=(0, 0, 255))
        d.text((s['tip'][0] + 4, s['tip'][1]), str(i), fill=(255, 255, 255), font=C.font(16), stroke_width=2, stroke_fill=(0, 0, 0))
    ys, xs = np.nonzero(m)
    out = C.path('cut', f'spikes_{want[0]}.png')
    im.crop((max(xs.min() - 20, 0), max(ys.min() - 20, 0), xs.max() + 20, ys.max() + 20)).save(out)
    print(json.dumps(dict(core=[int(cx), int(cy)], spikes=keep)))
    print(f'{len(keep)} spike(s) -> {out} (green: stroke, blue: root, number: index)')
