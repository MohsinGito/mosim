# compare <image…> [--on piece,piece]: how close drawings of the whole character (or a body with parts removed) are
# to the master where they should match: colour off, colour tint (r, g, b), and how far their outlines sit from the
# master's (median / 90th percentile px). Use it to pick between tries; the numbers tell drift the eye misses.
import os

import cv2
import numpy as np

import common as C


def main(args):
    on, files = None, []
    it = iter(args)
    for a in it:
        if a == '--on':
            on = next(it).split(',')
        else:
            files.append(a)
    if not files:
        C.die('usage: mosim rig compare <char> <image…> [--on piece,piece]')
    plan = C.load_plan(required=False)
    M = C.load_master(plan).astype(np.float32)
    H, W = M.shape[:2]
    vis = C.visible_masks(plan, (H, W)) if plan.get('pieces') else {}
    areas = {n: m for n, m in vis.items() if not on or n in on}
    if not areas:
        areas = {'whole': M[..., 3] > 128}
    for f in files:
        if not os.path.exists(f):
            C.die(f'missing {f}')
        D = C.load_drawing(f)
        if D.shape[:2] != (H, W):
            D = cv2.resize(D, (W, H), interpolation=cv2.INTER_AREA)
        dark_p = (D[..., :3].mean(-1) < 90) & (D[..., 3] > 128)
        dt = cv2.distanceTransform((~dark_p).astype(np.uint8), cv2.DIST_L2, 3)
        print(f)
        for n, m in areas.items():
            m = m & (D[..., 3] > 128)
            if m.sum() < 100:
                print(f'  {n:14s} missing')
                continue
            diff = np.abs(D[..., :3] - M[..., :3])[m].mean()
            tint = (D[..., :3][m].mean(0) - M[..., :3][m].mean(0)).round(1)
            dm = (M[..., :3].mean(-1) < 90) & m
            line = f'{np.median(dt[dm]):.1f} / {np.percentile(dt[dm], 90):.1f}' if dm.any() else '-'
            print(f'  {n:14s} colour {diff:5.1f} off, tint {tint.tolist()}, outline {line} px')
