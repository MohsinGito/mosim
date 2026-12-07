# audit <move> [--frames 30,90] [--box name=x0,y0,x1,y1 …]: 1:1 close-ups that FOLLOW the part. For every box the
# crop is found again in each frame by template matching against the rest picture, so what you compare is the joint
# itself, not the part sliding out of a fixed box. Rows: rest | frame a | frame b. Reads rig/film/<move>/ (from
# `mosim rig film`). Boxes: `--box`, else plan "audit" boxes, else ~300 px tiles over the whole character.
# Small contact sheets hide seams, double lines and cut edges; these don't.
import json
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw

import common as C


def main(args):
    if not args:
        C.die('usage: mosim rig audit <char> <move> [--frames a,b] [--box name=x0,y0,x1,y1]')
    move = args[0]
    frames, boxes = None, {}
    it = iter(args[1:])
    for a in it:
        if a == '--frames':
            frames = [int(x) for x in next(it).split(',')]
        elif a == '--box':
            n, v = next(it).split('=')
            boxes[n] = [int(x) for x in v.split(',')]
    plan = C.load_plan(required=False)
    fdir = C.path('film', move)
    if not os.path.isdir(fdir):
        C.die(f'no frames in rig/film/{move}: run `mosim rig film <char> {move}` first')
    files = sorted(f for f in os.listdir(fdir) if f.startswith('f') and f.endswith('.png'))
    if not files:
        C.die(f'rig/film/{move} is empty')
    ref = C.path('stack', 'rest.png') if os.path.exists(C.path('stack', 'rest.png')) else C.master_path(plan)
    R = np.array(C.on_dark(C.load_rgba(ref)))
    Fsize = Image.open(os.path.join(fdir, files[0])).size
    if R.shape[1::-1] != Fsize:   # the film is drawn on the body's canvas; match the reference to it
        canvas = Image.new('RGB', Fsize, (28, 30, 38))
        canvas.paste(Image.fromarray(R).crop((0, 0) + Fsize), (0, 0))
        R = np.array(canvas)
    H, W = R.shape[:2]
    if not frames:
        n = len(files)
        frames = [n // 4, (3 * n) // 4]
    boxes = boxes or plan.get('audit', {})
    if not boxes:
        a = np.abs(R.astype(int) - np.array([28, 30, 38])).sum(-1) > 30
        ys, xs = np.nonzero(a)
        T = 300
        for y in range(ys.min(), ys.max(), T):
            for x in range(xs.min(), xs.max(), T):
                x0, y0 = min(x, W - T), min(y, H - T)   # full-size tiles, shifted in at the edges
                if a[y0:y0 + T, x0:x0 + T].mean() > 0.15:
                    boxes[f'{x0},{y0}'] = [x0, y0, x0 + T, y0 + T]
    F = []
    for f in frames:
        p = os.path.join(fdir, f'f{f:04d}.png')
        if not os.path.exists(p):
            C.die(f'no frame {f} in rig/film/{move} ({len(files)} frames)')
        F.append(np.array(Image.open(p).convert('RGB')))
    rows = []
    S = 90
    fnt = C.font(16)
    for name, b in boxes.items():
        x0, y0, x1, y1 = b
        w, h = x1 - x0, y1 - y0
        tpl = cv2.cvtColor(R[y0:y1, x0:x1], cv2.COLOR_RGB2GRAY)
        tiles = [R[y0:y1, x0:x1]]
        for im in F:
            X0, Y0, X1, Y1 = max(x0 - S, 0), max(y0 - S, 0), min(x1 + S, W), min(y1 + S, H)
            area = cv2.cvtColor(im[Y0:Y1, X0:X1], cv2.COLOR_RGB2GRAY)
            r = cv2.matchTemplate(area, tpl, cv2.TM_CCOEFF_NORMED)
            _, _, _, (bx, by) = cv2.minMaxLoc(r)
            tiles.append(im[Y0 + by:Y0 + by + h, X0 + bx:X0 + bx + w])
        row = Image.new('RGB', (len(tiles) * (w + 10), h + 22), (255, 255, 255))
        for k, t in enumerate(tiles):
            row.paste(Image.fromarray(np.ascontiguousarray(t)), (k * (w + 10), 22))
        ImageDraw.Draw(row).text((4, 2), f'{name}: rest | ' + ' | '.join(f'frame {i}' for i in frames) + ' (crop follows the part)',
                                 fill=(0, 0, 0), font=fnt)
        rows.append(row)
    out = C.ensure('audit')
    for f in os.listdir(out):
        if f.startswith(move + '-'):
            os.remove(os.path.join(out, f))
    paths = []
    for k in range(0, len(rows), 4):
        p = os.path.join(out, f'{move}-{k // 4}.png')
        C.stack_rows(rows[k:k + 4]).save(p)
        paths.append(p)
    print(f'{len(rows)} close-ups at 1:1 of frames {frames} -> ' + ', '.join(paths))
    print('look at every one: seams, double lines, cut edges, gaps at joints, parts sliding apart')
