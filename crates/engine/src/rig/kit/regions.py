# regions: the master split along its own outlines into numbered regions (split again by colour family, so a gap in a
# line doesn't merge two parts of different colour). A plan can then name a piece by region numbers instead of
# drawing it. Works best on clean cel art with closed lines; on loose pencil lines the regions leak, and strokes and
# seeds do the cutting instead.
import json

import cv2
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd

import common as C


def line_map(im):
    """Dark, thin strokes of the art (its outlines): a black-hat on brightness plus plain dark pixels."""
    a = im[..., 3] > 128
    v = im[..., :3].max(-1).astype(np.float32)
    v[~a] = 255
    k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))
    bh = cv2.morphologyEx(v, cv2.MORPH_CLOSE, k) - v
    return a & ((bh > 45) | (v < 105)), bh


def main(args):
    plan = C.load_plan(required=False)
    im = C.load_master(plan)
    a = im[..., 3] > 128
    line, _ = line_map(im)
    line = nd.binary_dilation(line, iterations=1) & a
    hsv = cv2.cvtColor(np.ascontiguousarray(im[..., :3]), cv2.COLOR_RGB2HSV).astype(int)
    h, s_, vv = hsv[..., 0] * 2, hsv[..., 1], hsv[..., 2]
    fam = np.zeros(a.shape, np.int32)
    fam[(h >= 20) & (h <= 70) & (s_ > 60)] = 1          # gold / yellow
    fam[(fam == 0) & (s_ < 50) & (vv > 170)] = 2        # white / cream
    fam[(fam == 0) & (s_ < 140) & (vv > 170)] = 3       # pale tints
    fill = nd.binary_opening(a & ~line, iterations=1)
    lab = np.zeros(a.shape, np.int32)
    n = 0
    for f_ in range(4):
        l_, k_ = nd.label(fill & (fam == f_))
        lab[l_ > 0] = l_[l_ > 0] + n
        n += k_
    sizes = nd.sum(np.ones_like(lab), lab, range(1, n + 1))
    keep = [i + 1 for i, s in enumerate(sizes) if s >= 60]
    cents = nd.center_of_mass(fill, lab, keep)
    orderk = sorted(zip(keep, cents), key=lambda t: (int(t[1][0] // 60), t[1][1]))
    remap = np.zeros(n + 1, np.int32)
    for i, (k_, _) in enumerate(orderk):
        remap[k_] = i + 1
    lab2 = remap[lab]
    C.ensure('cut')
    np.save(C.path('regions.npy'), lab2)
    K = len(orderk)
    rng = np.random.default_rng(3)
    col = np.zeros((K + 1, 3))
    col[1:] = rng.integers(60, 255, (K, 3))
    o = np.full(im.shape[:2] + (3,), 255.0)
    m = lab2 > 0
    o[m] = col[lab2[m]] * 0.6 + im[..., :3][m] * 0.4
    o[line] = 0
    img = Image.fromarray(o.astype(np.uint8)).resize((im.shape[1] * 2, im.shape[0] * 2), Image.NEAREST)
    d = ImageDraw.Draw(img)
    f = C.font(18)
    info = {}
    for k_ in range(1, K + 1):
        ys, xs = np.nonzero(lab2 == k_)
        cy, cx = ys.mean(), xs.mean()
        j = np.argmin((ys - cy) ** 2 + (xs - cx) ** 2)
        cy, cx = ys[j], xs[j]
        d.text((cx * 2 - 8, cy * 2 - 9), str(k_), fill=(255, 255, 255), font=f, stroke_width=3, stroke_fill=(0, 0, 0))
        info[k_] = [int(cx), int(cy), int(len(ys))]
    img.save(C.path('regions.png'))
    json.dump(info, open(C.path('regions.json'), 'w'))
    leaky = sum(1 for v in info.values() if v[2] > 0.08 * a.sum())
    print(f'{K} regions -> rig/regions.png (2x, numbered), rig/regions.json (number: centre x, y, size)')
    if leaky:
        print(f'{leaky} region(s) cover more than 8 % of the character: its lines have gaps there; '
              f'cut those parts with strokes and seeds instead of region numbers')
