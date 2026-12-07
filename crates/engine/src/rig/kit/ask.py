# ask [piece…] [--size 1024]: one picture per piece to send to the art agent: a square crop around the piece with the
# piece in full colour, everything else faded grey, on flat bright green. With the master attached, the art agent draws
# only that piece, alone and whole (its hidden parts too), in the same place and size, so `fit` can put it back.
# Where a piece shows comes from the cut (`rig/cut/pieces.npy`), else from its `outline` or `box` in the plan; a
# piece can stand for several cut pieces with `"covers": ["leg_hn", "leg_hn_paw"]`.
# Writes rig/asks/<piece>.png and rig/asks/asks.json (crop boxes and visible areas for `fit`).
import json

import numpy as np
from PIL import Image

import common as C


def main(args):
    size = 1024
    names = []
    it = iter(args)
    for a in it:
        if a == '--size':
            size = int(next(it))
        else:
            names.append(a)
    plan = C.load_plan()
    M = C.load_master(plan).astype(float)
    H, W = M.shape[:2]
    vis = C.visible_masks(plan, (H, W))
    names = names or [p['name'] for p in plan['pieces'] if p.get('from') == 'drawn' and not p.get('base')]
    if not names:
        C.die('name the pieces to ask for, or mark them `"from": "drawn"` in the plan')
    G = np.array([0, 255, 0], float)
    a = M[..., 3:] / 255
    rgb = M[..., :3] * a + G * (1 - a)
    fade = rgb * 0.25 + 150 * 0.75
    C.ensure('asks')
    book = json.load(open(C.path('asks', 'asks.json'))) if __import__('os').path.exists(C.path('asks', 'asks.json')) else {}
    for n in names:
        if n not in vis:
            C.die(f'{n}: no visible area (cut it, or give it an `outline` or `box` in the plan)')
        m = vis[n] & (M[..., 3] > 64)
        ys, xs = np.nonzero(m)
        x0, y0, x1, y1 = xs.min(), ys.min(), xs.max(), ys.max()
        side = int(max(x1 - x0, y1 - y0) * 1.25) + 40      # room for what hides under its neighbours
        bx, by = (x0 + x1) // 2 - side // 2, (y0 + y1) // 2 - side // 2
        out = np.where(m[..., None], rgb, np.where(a > 0.5, fade, G))
        can = np.zeros((side, side, 3))
        can[:] = G
        sx0, sy0, sx1, sy1 = max(bx, 0), max(by, 0), min(bx + side, W), min(by + side, H)
        can[sy0 - by:sy1 - by, sx0 - bx:sx1 - bx] = out[sy0:sy1, sx0:sx1]
        Image.fromarray(can.astype(np.uint8)).resize((size, size), Image.LANCZOS).save(C.path('asks', f'{n}.png'))
        Image.fromarray((m * 255).astype(np.uint8)).save(C.path('asks', f'{n}.visible.png'))
        book[n] = dict(box=[int(bx), int(by), int(side)])
        print(f'  rig/asks/{n}.png  crop {side}x{side} at {bx},{by}')
    json.dump(book, open(C.path('asks', 'asks.json'), 'w'), indent=1)
    print(f'{len(names)} ask(s). Send them with the master attached; save each result under the piece name '
          f'(<piece>.png, flat green or transparent), then `mosim rig fit <char> <folder>`')
