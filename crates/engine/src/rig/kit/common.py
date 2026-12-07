# Shared helpers of the rig kit (`mosim rig …`). Every command runs in the character folder
# (`.mosim/characters/<id>/`); its work lives in `rig/` there: `rig/plan.json` (written by the agent), and what the
# tools make from it (`regions`, `cut/`, `layers/`, `asks/`, `drawn/`, `stack/`, `spine/`, `film/`, `audit/`).
import json
import os
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFont

RIG = 'rig'


def die(msg, code=2):
    print(msg, file=sys.stderr)
    sys.exit(code)


def path(*p):
    return os.path.join(RIG, *p)


def ensure(*p):
    d = path(*p)
    os.makedirs(d, exist_ok=True)
    return d


def load_plan(required=True):
    p = path('plan.json')
    if not os.path.exists(p):
        if required:
            die('no rig/plan.json yet: write the plan first (pieces back to front; see the rigging guide)')
        return {'pieces': []}
    try:
        return json.load(open(p))
    except json.JSONDecodeError as e:
        die(f'rig/plan.json: {e}')


def save_json(obj, *p):
    with open(path(*p), 'w') as f:
        json.dump(obj, f, indent=1)


def master_path(plan):
    return plan.get('master', 'master.png')


def load_rgba(p):
    if not os.path.exists(p):
        die(f'missing {p}')
    return np.array(Image.open(p).convert('RGBA'))


def load_master(plan):
    return load_rgba(master_path(plan))


def piece_names(plan):
    return [p['name'] for p in plan.get('pieces', [])]


def piece(plan, name):
    for p in plan.get('pieces', []):
        if p['name'] == name:
            return p
    die(f'no piece {name!r} in rig/plan.json')


def font(size):
    for f in ('/System/Library/Fonts/Helvetica.ttc', '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
              'C:/Windows/Fonts/arial.ttf'):
        if os.path.exists(f):
            return ImageFont.truetype(f, size)
    return ImageFont.load_default()


def on_dark(rgba, bg=(28, 30, 38)):
    """An RGBA picture over the review backdrop (the app's dark canvas)."""
    im = Image.fromarray(np.ascontiguousarray(rgba.astype(np.uint8)))
    out = Image.new('RGBA', im.size, bg + (255,))
    out.alpha_composite(im)
    return out.convert('RGB')


def key_green(im, key=(0, 255, 0)):
    """RGBA from a drawing on a flat key colour (bright green by default): alpha from how close a pixel is to the
    key, the key's spill removed from soft edges. Only green keys are tuned; other keys use a distance."""
    im = im.astype(np.float32)
    r, g, b = im[..., 0], im[..., 1], im[..., 2]
    if tuple(key) == (0, 255, 0):
        greenness = g - np.maximum(r, b)              # ~255 on the backdrop, <= 0 on art without green
        a = np.clip(1 - (greenness - 30) / 120, 0, 1)
        rgb = im[..., :3].copy()
        rgb[..., 1] = np.minimum(g, np.maximum(r, b) + 10)
    else:
        d = np.sqrt(((im[..., :3] - np.array(key, np.float32)) ** 2).sum(-1))
        a = np.clip((d - 30) / 90, 0, 1)
        rgb = im[..., :3].copy()
    import cv2
    a = cv2.morphologyEx(a, cv2.MORPH_OPEN, np.ones((3, 3), np.uint8))
    return np.dstack([rgb, a * 255])


def load_drawing(p):
    """A drawing as RGBA float: real alpha when it has some, else the flat green backdrop keyed out."""
    im = Image.open(p)
    if im.mode in ('RGBA', 'LA') or 'transparency' in im.info:
        a = np.array(im.convert('RGBA')).astype(np.float32)
        if (a[..., 3] < 250).mean() > 0.02:
            return a
    return key_green(np.array(im.convert('RGB')))


def label(img, xy, text, size=16):
    d = ImageDraw.Draw(img)
    d.text(xy, text, fill=(255, 255, 255), font=font(size), stroke_width=3, stroke_fill=(0, 0, 0))


def stack_rows(rows, pad=10):
    W = max(r.width for r in rows)
    H = sum(r.height + pad for r in rows)
    out = Image.new('RGB', (W, H), 'white')
    y = 0
    for r in rows:
        out.paste(r, (0, y))
        y += r.height + pad
    return out


def visible_masks(plan, shape):
    """Where each piece shows in the master: from the cut (`rig/cut/pieces.npy`) when there is one, else from the
    piece's rough `outline` polygon, else its `box`. Pieces with none are missing from the result."""
    import cv2
    H, W = shape
    out = {}
    seg = np.load(path('cut', 'pieces.npy')) if os.path.exists(path('cut', 'pieces.npy')) else None
    names = piece_names(plan)
    for i, p in enumerate(plan.get('pieces', [])):
        groups = p.get('covers', [p['name']])
        m = np.zeros((H, W), bool)
        if seg is not None:
            for g in groups:
                if g in names:
                    m |= seg == names.index(g) + 1
        if not m.any() and p.get('outline'):
            c = np.zeros((H, W), np.uint8)
            cv2.fillPoly(c, [np.array(p['outline'], np.int32)], 1)
            m = c.astype(bool)
        if not m.any() and p.get('box'):
            x0, y0, x1, y1 = [int(v) for v in p['box']]
            m[max(y0, 0):y1, max(x0, 0):x1] = True
        if m.any():
            out[p['name']] = m
    return out
