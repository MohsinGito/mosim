# fit <folder|file…> [--as <piece>]: put drawings back where their piece sits in the master.
#
# A drawing of one piece, in any framing (its own alpha, or flat green keyed out), is trimmed and placed by its SHAPE
# where the piece shows in the master: it must cover the piece's visible area and must not stick out of the master's
# silhouette (everything hidden lies behind something opaque). That search over size and shift is colour-blind, so it
# also places mostly hidden pieces whose colours differ; an image alignment (ECC) then refines it when it stays sane.
# A `base` piece (a whole-frame edit, like the body with its moving parts removed) is placed by a shift only, found
# from the outlines (an edit keeps the framing; a big shift would be a false match).
# Writes rig/drawn/<piece>.png (canvas-sized, transparent) and rig/drawn/fit.json; prints how well each fits.
import json
import os

import cv2
import numpy as np
from PIL import Image

import common as C


def gray(rgba):
    g = cv2.cvtColor((rgba[..., :3] * (rgba[..., 3:] / 255)).astype(np.float32), cv2.COLOR_RGB2GRAY)
    return cv2.GaussianBlur(g, (0, 0), 1.5)


def edges(rgba):
    g = cv2.cvtColor(np.clip(rgba[..., :3], 0, 255).astype(np.uint8), cv2.COLOR_RGB2GRAY)
    return cv2.GaussianBlur(cv2.Canny(g, 60, 120).astype(np.float32), (0, 0), 2)


def measure(al, M, vis):
    a = al[..., 3] > 128
    cov = float((a & vis).sum() / max(vis.sum(), 1))
    both = vis & a
    diff = float(np.abs(al[..., :3] - M[..., :3]).mean(-1)[both].mean()) if both.any() else -1
    dark_m = (M[..., :3].mean(-1) < 90) & cv2.dilate(vis.astype(np.uint8), np.ones((3, 3), np.uint8)).astype(bool)
    dark_p = (al[..., :3].mean(-1) < 90) & a
    dt = cv2.distanceTransform((~dark_p).astype(np.uint8), cv2.DIST_L2, 3)
    off = float(np.median(dt[dark_m])) if dark_m.any() and dark_p.any() else -1
    return cov, diff, off


def fit_piece(D, vis, M):
    H, W = M.shape[:2]
    ys, xs = np.nonzero(D[..., 3] > 128)
    D = D[ys.min():ys.max() + 1, xs.min():xs.max() + 1]
    ys, xs = np.nonzero(vis)
    vx0, vy0, vx1, vy1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    k = max(vx1 - vx0, vy1 - vy0) / max(D.shape[:2])     # drawing scaled so its long side spans the visible part
    G = cv2.resize(D, (max(round(D.shape[1] * k), 1), max(round(D.shape[0] * k), 1)), interpolation=cv2.INTER_AREA)
    pad = max(vx1 - vx0, vy1 - vy0) // 3                  # room for what hides under its neighbours
    bx, by, side = vx0 - pad, vy0 - pad, max(vx1 - vx0, vy1 - vy0) + 2 * pad
    # shape score at half size over scale and shift
    h, Pd = 2, 220
    sil = cv2.dilate((M[..., 3] > 128).astype(np.uint8), np.ones((7, 7), np.uint8))
    visd = cv2.copyMakeBorder(cv2.resize(vis.astype(np.float32), None, fx=1 / h, fy=1 / h), Pd, Pd, Pd, Pd, cv2.BORDER_CONSTANT, value=0)
    outd = cv2.copyMakeBorder(cv2.resize(1 - sil.astype(np.float32), None, fx=1 / h, fy=1 / h), Pd, Pd, Pd, Pd, cv2.BORDER_CONSTANT, value=1)
    Ga = G[..., 3] / 255
    vsum = vis.sum() / h / h
    best = (-9, 1.0, bx, by)
    for s in np.geomspace(0.3, 2.5, 41):   # where a piece shows can be smaller or bigger than the whole piece
        As = cv2.resize(Ga, None, fx=s / h, fy=s / h, interpolation=cv2.INTER_AREA).astype(np.float32)
        if As.shape[0] >= visd.shape[0] or As.shape[1] >= visd.shape[1] or As.sum() < 1:
            continue
        cov = cv2.matchTemplate(visd, As, cv2.TM_CCORR) / vsum
        out = cv2.matchTemplate(outd, As, cv2.TM_CCORR) / As.sum()
        r = cov - 2 * out - 0.1 * (As.sum() - cov * vsum) / As.sum()   # mild: the size that hides least
        _, mv, _, (mx, my) = cv2.minMaxLoc(r)
        if mv > best[0]:
            best = (mv, s, mx * h - Pd * h, my * h - Pd * h)
    score, s, ox, oy = best      # drawing pixel g (crop px) lands at canvas (ox + g * s)
    # inverse map (canvas -> crop px) for the refine, in canvas coordinates
    Wm = np.float32([[1 / s, 0, -ox / s], [0, 1 / s, -oy / s]])
    W0 = Wm.copy()
    ok = True
    x0, y0, x1, y1 = max(bx, 0), max(by, 0), min(bx + side, W), min(by + side, H)
    try:
        tpl = gray(M)[y0:y1, x0:x1]
        # the drawing in canvas space at the coarse fit, then ECC refines a small residual on top
        coarse = cv2.warpAffine(G, Wm, (W, H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
        inp = gray(coarse)[y0:y1, x0:x1]
        mask = cv2.erode(vis.astype(np.uint8), np.ones((5, 5), np.uint8))[y0:y1, x0:x1]
        R = np.eye(2, 3, dtype=np.float32)
        for sig in (4, 2, 1):
            _, R = cv2.findTransformECC(cv2.GaussianBlur(tpl, (0, 0), sig), cv2.GaussianBlur(inp, (0, 0), sig), R,
                                        cv2.MOTION_AFFINE, (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 200, 1e-6), mask, 5)
        if np.abs(R[:, 2]).max() > 0.05 * side or abs(np.linalg.det(R[:, :2]) - 1) > 0.08:
            raise cv2.error('wandered')
        # compose: canvas -> (R in crop coords) -> coarse canvas -> crop px
        Rc = R.copy()
        Rc[:, 2] += np.array([x0, y0], np.float32) - R[:, :2] @ np.array([x0, y0], np.float32)
        Wm = (np.vstack([Wm, [0, 0, 1]]) @ np.vstack([Rc, [0, 0, 1]]))[:2].astype(np.float32)
    except cv2.error:
        ok = False
        Wm = W0
    al = cv2.warpAffine(G, Wm, (W, H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderValue=0)
    return al, dict(shape_score=round(float(score), 3), size=round(float(s * k), 3), refined=ok)


def fit_frame(D, M):
    H, W = M.shape[:2]
    if D.shape[:2] != (H, W):
        D = cv2.resize(D, (W, H), interpolation=cv2.INTER_AREA)
    keep = (D[..., 3] > 128) & (M[..., 3] > 128)
    mask = cv2.erode(keep.astype(np.uint8), np.ones((9, 9), np.uint8)).astype(np.float32)
    near = cv2.dilate(mask, np.ones((41, 41), np.uint8))
    (sx, sy), resp = cv2.phaseCorrelate(edges(M) * mask, edges(D) * near)
    if max(abs(sx), abs(sy)) > 6:
        sx = sy = 0.0
    al = cv2.warpAffine(D, np.float32([[1, 0, sx], [0, 1, sy]]), (W, H), flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP)
    return al, dict(shift=[round(float(sx), 2), round(float(sy), 2)]), keep


def main(args):
    plan = C.load_plan()
    M = C.load_master(plan).astype(np.float32)
    H, W = M.shape[:2]
    forced = None
    files = []
    it = iter(args)
    for a in it:
        if a == '--as':
            forced = next(it)
        elif os.path.isdir(a):
            files += [os.path.join(a, f) for f in sorted(os.listdir(a)) if f.lower().endswith('.png')]
        else:
            files.append(a)
    if not files:
        C.die('usage: mosim rig fit <char> <folder or files> [--as <piece>]')
    names = C.piece_names(plan)
    vis_all = C.visible_masks(plan, (H, W))
    C.ensure('drawn')
    rep = json.load(open(C.path('drawn', 'fit.json'))) if os.path.exists(C.path('drawn', 'fit.json')) else {}
    for f in files:
        stem = os.path.basename(f)[:-4]
        n = forced or next((c for c in (stem, stem.removeprefix('part_'), stem.removeprefix('fill_')) if c in names), None)
        if not n:
            print(f'  {os.path.basename(f)}: no piece of that name in the plan, skipped')
            continue
        D = C.load_drawing(f)
        base = next((p.get('base') for p in plan['pieces'] if p['name'] == n), False)
        if not base and n not in vis_all:
            print(f'  {n}: no visible area to place it by (cut it, or give it an `outline` or `box` in the plan), skipped')
            continue
        if not base:
            vis = vis_all[n] & (M[..., 3] > 64)
            al, info = fit_piece(D, vis, M)
        else:
            al, info, vis = fit_frame(D, M)
            if n in vis_all:
                vis = vis_all[n] & (al[..., 3] > 128)
        cov, diff, off = measure(al, M, vis)
        info.update(covers_visible=round(cov, 3), colour_off=round(diff, 1), line_off_px=round(off, 2), file=f)
        rep[n] = info
        Image.fromarray(np.clip(al, 0, 255).astype(np.uint8)).save(C.path('drawn', f'{n}.png'))
        flag = '' if cov > 0.85 and 0 <= off <= 2.5 else '   <- look at it'
        print(f'  {n:16s} covers {cov:5.1%} of where it shows, outline {off:4.1f} px off, colour {diff:5.1f} off{flag}')
    json.dump(rep, open(C.path('drawn', 'fit.json'), 'w'), indent=1)
    print('placed in rig/drawn/. Then `mosim rig compose <char>`')
