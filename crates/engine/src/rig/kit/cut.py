# cut: pieces cut from the master along its own lines, each made whole.
#
# 1. Every piece in the plan that has guides (`regions` numbers, `strokes` polylines along it, `seeds` points in it)
#    grows over the art by a watershed that stops at outlines. Where the art has no line, `smooth_cuts` lets a blurred
#    vote decide (watershed alone follows faint shading and leaves ragged edges). -> rig/cut/pieces.npy + overlay.png
# 2. Pieces drawn elsewhere (`"from": "drawn"`) stop here: their cut only tells `ask` and `fit` where they show.
#    The others become whole layers (rig/layers/<name>.png): outline pixels go to the front piece of the two they
#    separate; the back piece continues under its front neighbours in its own flat colours with a fresh outline on
#    the hidden edge; the hidden part keeps the piece's own shape (hull for claws, along its strokes for long pieces).
import json
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from skimage.segmentation import watershed

import common as C
from regions import line_map


def segment(plan, im):
    H, W = im.shape[:2]
    a = im[..., 3] > 40
    line, bh = line_map(im)
    lab = cv2.cvtColor(np.ascontiguousarray(im[..., :3]), cv2.COLOR_RGB2LAB).astype(np.float32)
    g = sum(np.hypot(cv2.Sobel(lab[..., c], cv2.CV_32F, 1, 0), cv2.Sobel(lab[..., c], cv2.CV_32F, 0, 1)) for c in range(3))
    elev = np.clip(bh, 0, 120) * 2 + np.clip(g, 0, 300) * 0.3
    regions = np.load(C.path('regions.npy')) if os.path.exists(C.path('regions.npy')) else None
    markers = np.zeros((H, W), np.int32)
    for i, p in enumerate(plan['pieces']):
        if p.get('regions'):
            if regions is None:
                C.die(f'{p["name"]} names regions but there is no region map: run `mosim rig regions` first')
            m = nd.binary_erosion(np.isin(regions, p['regions']), iterations=1)
            markers[m] = i + 1
    for i, p in enumerate(plan['pieces']):
        for s in p.get('seeds', []):
            cv2.circle(markers, (int(s[0]), int(s[1])), 5, i + 1, -1)
        for st in p.get('strokes', []):
            cv2.polylines(markers, [np.array(st, np.int32)], False, i + 1, 5)
    markers[~a] = 0
    seg = watershed(elev, markers, mask=a)
    sig = plan.get('cut', {}).get('smooth_cuts', 6)
    if sig:
        far = ~nd.binary_dilation(line, iterations=3) & a
        best = np.full((H, W), -1.0, np.float32)
        arg = seg.copy()
        for L in np.unique(seg[far]):
            if L == 0:
                continue
            v = cv2.GaussianBlur((seg == L).astype(np.float32), (0, 0), sig)
            upd = v > best
            best[upd] = v[upd]
            arg[upd] = L
        seg = np.where(far, arg, seg)
    return seg, line


def overlay(plan, im, seg, out):
    H, W = seg.shape
    names = C.piece_names(plan)
    a = im[..., 3] > 40
    rng = np.random.default_rng(7)
    col = rng.integers(40, 255, (len(names) + 1, 3))
    o = np.full((H, W, 3), 255, np.uint8)
    o[a] = (col[seg[a]] * 0.65 + im[..., :3][a] * 0.35).astype(np.uint8)
    o[(seg != nd.grey_dilation(seg, size=3)) & a] = 0
    img = Image.fromarray(o)
    d = ImageDraw.Draw(img)
    f = C.font(13)
    empty = []
    for i, n in enumerate(names):
        ys, xs = np.nonzero(seg == i + 1)
        if not len(ys):
            if C.piece(plan, n).get('from') != 'drawn' or any(C.piece(plan, n).get(k) for k in ('regions', 'strokes', 'seeds')):
                empty.append(n)
            continue
        j = np.argmin((ys - ys.mean()) ** 2 + (xs - xs.mean()) ** 2)
        d.text((xs[j] - 20, ys[j] - 8), n, fill=(255, 255, 255), font=f, stroke_width=2, stroke_fill=(0, 0, 0))
    img.save(out)
    return empty


def build_layers(plan, im, seg, line, only=None):
    """Whole pieces from the piece map (no image model)."""
    H, W = seg.shape
    rgb = im[..., :3].astype(np.float32)
    A = im[..., 3].astype(np.float32) / 255
    names = C.piece_names(plan)
    N = len(names)
    cfg = plan.get('cut', {})
    seg = seg.copy()
    # specks: islands of a piece that are not its main body go to the neighbour around them
    for _ in range(3):
        moved = 0
        for i in range(1, N + 1):
            lab, n = nd.label(seg == i)
            if n < 2:
                continue
            sz = nd.sum(np.ones_like(lab), lab, range(1, n + 1))
            main = np.argmax(sz) + 1
            for k in range(1, n + 1):
                if k == main or sz[k - 1] > 0.15 * sz.max() or sz[k - 1] > cfg.get('speck_max', 10 ** 9):
                    continue
                m = lab == k
                ring = nd.binary_dilation(m, iterations=2) & ~m & (seg > 0) & (seg != i)
                if ring.any():
                    seg[m] = np.bincount(seg[ring]).argmax()
                    moved += 1
        if not moved:
            break
    # small holes inside a piece (bits of the pieces behind it) become part of it
    for i in range(1, N + 1):
        own = seg == i
        holes = nd.binary_fill_holes(own) & ~own
        lab, n = nd.label(holes)
        if n:
            sz = nd.sum(np.ones_like(lab), lab, range(1, n + 1))
            small = np.isin(lab, [k + 1 for k, s in enumerate(sz) if s < 400])
            seg[small & ((seg < i) | (seg == 0))] = i
    # gold bits that leaked into a non-gold piece go back to the gold piece next to them
    if cfg.get('gold_fix', False):
        hsv = cv2.cvtColor(np.ascontiguousarray(im[..., :3]), cv2.COLOR_RGB2HSV)
        gold = (hsv[..., 0] >= 12) & (hsv[..., 0] <= 35) & (hsv[..., 1] > 80) & (A > 0.5)
        frac = np.array([0] + [gold[seg == i].mean() if (seg == i).any() else 0 for i in range(1, N + 1)])
        goldp = np.isin(seg, np.nonzero(frac > 0.5)[0]) & gold
        dist, (gy, gx) = nd.distance_transform_edt(~goldp, return_indices=True)
        leak = gold & (frac[seg] < 0.2) & (seg > 0) & (dist < 12)
        seg[leak] = seg[gy[leak], gx[leak]]
    # outline pixels belong to the front-most piece that touches them; silhouette lines to the piece they bound
    body = seg.copy()
    body[line] = 0
    front_lab = nd.maximum_filter(body, size=cfg.get('line_window', 7))
    _, (ny, nx) = nd.distance_transform_edt(body == 0, return_indices=True)
    nearest = body[ny, nx]
    bgnear = nd.binary_dilation(A < 0.5, iterations=3)
    lt = line & (seg > 0)
    seg[lt & bgnear] = nearest[lt & bgnear]
    inner_l = lt & ~bgnear
    seg[inner_l] = np.where(front_lab[inner_l] > 0, front_lab[inner_l], nearest[inner_l])
    dark = line & (A > 0.9) & (rgb.max(-1) < 110)
    LINE_RGB = np.median(rgb[dark], 0) if dark.any() else np.array([40, 30, 40], np.float32)
    cover = np.zeros((N + 2, H, W), bool)   # cover[i]: union of the pieces in front of piece i
    acc = np.zeros((H, W), bool)
    for i in range(N, 0, -1):
        cover[i] = acc.copy()
        acc |= seg == i
    nolinepath = ~nd.binary_dilation(line, iterations=1)
    C.ensure('layers')
    report = []
    for i in range(1, N + 1):
        name = names[i - 1]
        pc = plan['pieces'][i - 1]
        if pc.get('from') == 'drawn' or (only and name not in only):
            continue
        own = seg == i
        area = own.sum()
        if not area:
            continue
        R = int(pc.get('hide', np.clip(cfg.get('hide_k', 0.3) * np.sqrt(area), 10, cfg.get('max_hide', 90))))
        d_out = nd.distance_transform_edt(~own)
        E = (d_out <= R) & cover[i] & (A > 0.5)
        if not pc.get('free'):
            # the hidden part continues the piece's own shape: hull for small hard pieces (claws, spikes), the
            # piece's closed outline otherwise; never a blob sticking out sideways
            ys_, xs_ = np.nonzero(own)
            y0_, y1_ = max(ys_.min() - R - 4, 0), min(ys_.max() + R + 5, H)
            x0_, x1_ = max(xs_.min() - R - 4, 0), min(xs_.max() + R + 5, W)
            sub = own[y0_:y1_, x0_:x1_].astype(np.uint8)
            l8 = np.ones_like(sub)
            if pc.get('hull'):
                hull = cv2.convexHull(np.argwhere(sub)[:, ::-1].astype(np.int32))
                l8 = np.zeros_like(sub)
                cv2.fillPoly(l8, [hull], 1)
                if pc.get('root_sweep'):
                    # hangs behind the piece covering its root: sweep its own outline back along its axis
                    ys2, xs2 = np.nonzero(sub)
                    frontm = seg[y0_:y1_, x0_:x1_] > i
                    tch = sub.astype(bool) & nd.binary_dilation(frontm, iterations=3)
                    if tch.sum() > 5:
                        ry, rx = np.nonzero(tch)
                        root = np.array([rx.mean(), ry.mean()])
                        dd = (xs2 - root[0]) ** 2 + (ys2 - root[1]) ** 2
                        tip = np.array([xs2[dd.argmax()], ys2[dd.argmax()]])
                        ax = (root - tip) / max(np.hypot(*(root - tip)), 1)
                        sw = l8.copy()
                        for st in range(0, int(R * pc['root_sweep']) + 1, 2):
                            M_ = np.float32([[1, 0, ax[0] * st], [0, 1, ax[1] * st]])
                            sw |= cv2.warpAffine(l8, M_, (sub.shape[1], sub.shape[0]), flags=cv2.INTER_NEAREST)
                        l8 = sw
            lim = np.zeros((H, W), bool)
            lim[y0_:y1_, x0_:x1_] = cv2.dilate(l8, np.ones((7, 7), np.uint8)) > 0
            E &= lim
            if pc.get('strokes') and cfg.get('follow_strokes', True):
                # long pieces: the hidden part follows the piece's own centre line (its strokes) at its own width
                dist_in = nd.distance_transform_edt(own)
                core = np.zeros((H, W), np.uint8)
                for st in pc['strokes']:
                    wv = [dist_in[min(max(int(y), 0), H - 1), min(max(int(x), 0), W - 1)] for x, y in st]
                    hw = int(max(6, 0.9 * np.median([v for v in wv if v > 0] or [8]),
                                 cfg.get('stroke_width_k', 0) * dist_in.max()))
                    cv2.polylines(core, [np.array(st, np.int32)], False, 1, 2 * hw)
                ck = cfg.get('close_k', 31)
                cl = cv2.morphologyEx(own.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (ck, ck)))
                E &= cv2.GaussianBlur(((core > 0) | (cl > 0)).astype(np.float32), (0, 0), 4) > 0.5
        M = own | E
        Mb = cv2.GaussianBlur(M.astype(np.float32), (0, 0), 3) > 0.5
        E = (Mb & ~own & (cover[i] | E)) | E & Mb
        lab, n = nd.label(own | E)
        keep = np.unique(lab[own])
        E &= np.isin(lab, keep[keep > 0])
        M = own | E
        inner = own & ~nd.binary_dilation(line, iterations=2) & (A > 0.95)
        deep = inner & (nd.distance_transform_edt(own) > cfg.get('core_palette', 10))
        if deep.sum() > 200:
            inner = deep
        if inner.sum() < 20:
            inner = own
        fill = rgb.copy()
        t = np.clip(d_out / 6.0, 0, 1)[..., None]
        if E.any():
            # the piece's own palette (k flat colours) carried into the hidden part as smooth cel shapes
            px = rgb[inner].reshape(-1, 3)
            k = int(min(cfg.get('k', 3), max(1, len(px) // 200)))
            crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 20, 1.0)
            _, lab_k, cent = cv2.kmeans(px.astype(np.float32), k, None, crit, 2, cv2.KMEANS_PP_CENTERS)
            kmap = np.full((H, W), -1, np.int32)
            kmap[inner] = lab_k.ravel()
            _, (iy, ix) = nd.distance_transform_edt(~inner, return_indices=True)
            kfull = kmap[iy, ix]
            ys, xs = np.nonzero(M)
            y0, y1, x0, x1 = ys.min(), ys.max() + 1, xs.min(), xs.max() + 1
            votes = np.stack([cv2.GaussianBlur((kfull[y0:y1, x0:x1] == c).astype(np.float32), (0, 0), 7) for c in range(k)])
            ksm = np.zeros((H, W), np.int32)
            ksm[y0:y1, x0:x1] = votes.argmax(0)
            flat = cv2.GaussianBlur(cent[ksm].astype(np.float32), (0, 0), 1.0)
            fill = rgb[iy, ix] * (1 - t) + flat * t
        col = np.where(own[..., None], rgb, fill)
        alpha = np.where(own, A, 0.0)
        if E.any():
            dm = nd.distance_transform_edt(M)
            soft = cv2.GaussianBlur(M.astype(np.float32), (0, 0), 0.8)
            ink = np.clip(cfg.get('line_width', 2.6) + 0.5 - dm, 0, 1) * E
            col = col * (1 - ink[..., None]) + LINE_RGB * ink[..., None]
            alpha = np.where(E, np.clip(soft * 1.6 - 0.3, 0, 1), alpha)
            alpha = np.where(E & (dm > 1.5), 1.0, alpha)
        # soft edge where this piece meets a back piece with no art line between them
        fr = cfg.get('feather', 0)
        F = np.zeros((H, W), bool)
        if fr:
            g = own.copy()
            band = np.zeros((H, W), np.float32)
            for k in range(1, fr + 1):
                g2 = nd.binary_dilation(g) & nolinepath & (seg > 0) & (seg < i) & (A > 0.9)
                band[g2 & ~g & ~own] = 1 - k / (fr + 1)
                g = g | g2
            F = (band > 0) & ~E
            col = np.where(F[..., None], rgb, col)
            alpha = np.where(F, np.maximum(alpha, band * A), alpha)
        # alpha bleed: half-transparent pixels take the nearest solid colour (no light specks under filtering)
        solid = alpha >= 0.25
        if solid.any():
            _, (sy, sx) = nd.distance_transform_edt(~solid, return_indices=True)
            col = np.where(solid[..., None], col, col[sy, sx])
        out_im = np.dstack([np.clip(col, 0, 255), np.clip(alpha * 255, 0, 255)]).astype(np.uint8)
        out_im[out_im[..., 3] == 0, :3] = 0
        Image.fromarray(out_im).save(C.path('layers', f'{name}.png'))
        report.append((name, int(area), int(E.sum()), R))
    np.save(C.path('cut', 'pieces_final.npy'), seg)
    return report


def main(args):
    plan = C.load_plan()
    im = C.load_master(plan)
    guided = [p['name'] for p in plan['pieces'] if any(p.get(k) for k in ('regions', 'strokes', 'seeds'))]
    if not guided:
        C.die('no piece has regions, strokes or seeds to cut by')
    seg, line = segment(plan, im)
    C.ensure('cut')
    np.save(C.path('cut', 'pieces.npy'), seg)
    np.save(C.path('cut', 'line.npy'), line)
    empty = overlay(plan, im, seg, C.path('cut', 'overlay.png'))
    only = [a for a in args if not a.startswith('-')] or None
    report = build_layers(plan, im, seg, line, only)
    print(f'cut {len(guided)} guided pieces -> rig/cut/overlay.png (look at it), {len(report)} whole layers in rig/layers/')
    for n, own, hid, R in report:
        print(f'  {n:18s} visible {own:7d} px  hidden part {hid:6d} px (reaches {R} px)')
    for n in empty:
        print(f'  {n}: got no pixels (its guides sit outside the art or another piece took them)')
