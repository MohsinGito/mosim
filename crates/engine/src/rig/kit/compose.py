# compose: stack every piece into the character and check it against the master.
#
# A piece's picture is its drawing (rig/drawn/<piece>.png, from `fit`) when it has one, else its cut layer
# (rig/layers/). Then, in this order:
# - colour: a drawing comes back a little more saturated than the master; a robust colour fit on the pixels that
#   already agree brings it back (`"recolour": false` on a piece keeps it as drawn; the `base` piece is never
#   recoloured: an edit of the whole master has the right colours, and a fit would turn its gold green).
# - order: back to front as the plan lists them (`"order": "plan"`), or found from the master (`"order": "master"`,
#   the default once drawings are in): in every overlap of two pieces, the one the master looks like is in front.
#   Two cut pieces always keep the plan's order. `"front": [["a", "b"]]` in the plan says a is in front of b
#   whatever the master shows.
# - wraps: a drawn piece that is in front of another in one place and behind it in another (a ribbon under fur, a
#   tentacle around a limb) is split in two at the change; both halves keep the piece's joints (`<piece>_back`).
# - tucks: a piece with `"tuck": "<other>"` grows out from under that piece: it goes behind it, and if its drawing
#   stops short, its root is carried on under the other piece in its own colours (never visible at rest).
# Writes rig/stack/ (one picture per piece, order.json, rest.png, diff.png against the master).
import fnmatch
import json
import os

import cv2
import numpy as np
from PIL import Image
from scipy import ndimage as nd

import common as C


def colour_fit(img, X, Y):
    """Affine RGB map from the drawing's colours to the master's, fitted on pixels that already roughly agree."""
    X = np.c_[X, np.ones(len(X))]
    inl = np.abs(X[:, :3] - Y).mean(1) < 45
    if inl.sum() < 200:
        return None
    Cm = None
    for _ in range(3):
        Cm, *_ = np.linalg.lstsq(X[inl], Y[inl], rcond=None)
        r = np.abs(X @ Cm - Y).mean(1)
        inl = r < max(np.percentile(r, 60), 8)
    if inl.mean() < 0.3:
        return None
    flat = img[..., :3].reshape(-1, 3)
    return np.clip(np.c_[flat, np.ones(len(flat))] @ Cm, 0, 255).reshape(img.shape[:2] + (3,))


def main(args):
    plan = C.load_plan()
    M = C.load_master(plan).astype(np.float32)
    H, W = M.shape[:2]
    Ma = M[..., 3] > 128
    pieces = plan['pieces']
    L, src = {}, {}
    for p in pieces:
        n = p['name']
        for kind, f in (('drawn', C.path('drawn', f'{n}.png')), ('cut', C.path('layers', f'{n}.png'))):
            if os.path.exists(f):
                L[n] = np.array(Image.open(f).convert('RGBA')).astype(np.float32)
                src[n] = kind
                break
    missing = [p['name'] for p in pieces if p['name'] not in L]
    if missing:
        C.die('no picture yet for: ' + ', '.join(missing) + ' (cut them, or fit their drawings)')
    vis = C.visible_masks(plan, (H, W))
    notes = []
    # --- colour
    for p in pieces:
        n = p['name']
        if src[n] != 'drawn' or p.get('base') or p.get('recolour') is False or n not in vis:
            continue
        l = L[n]
        v = nd.binary_erosion(vis[n] & (l[..., 3] > 250), iterations=3)
        if v.sum() < 300:
            continue
        before = np.abs(l[..., :3][v] - M[..., :3][v]).mean()
        new = colour_fit(l, l[..., :3][v], M[..., :3][v])
        if new is None:
            notes.append(f'{n}: colour left as drawn (too few pixels agree to fit)')
            continue
        after = np.abs(new[v] - M[..., :3][v]).mean()
        if after < before:
            l[..., :3] = new
            notes.append(f'{n}: colour {before:.0f} -> {after:.0f} off the master')
    A = {n: l[..., 3] > 128 for n, l in L.items()}

    def match(n, r):
        return np.abs(L[n][..., :3][r] - M[..., :3][r]).mean()

    def overlaps():
        res = {}
        names = list(L)
        for i, a in enumerate(names):
            for b in names[i + 1:]:
                ov = nd.binary_erosion(A[a] & A[b] & Ma, iterations=2)
                if ov.sum() < 150:
                    continue
                lab, k = nd.label(ov)
                votes = []
                for c in range(1, k + 1):
                    r = lab == c
                    if r.sum() < 80:
                        continue
                    da, db = match(a, r), match(b, r)
                    votes.append((int(r.sum()), a if da < db else b, round(float(abs(da - db)), 1)))
                if votes:
                    res[(a, b)] = votes
        return res

    tuck = {p['name']: p['tuck'] for p in pieces if p.get('tuck')}
    for pat in plan.get('tuck', {}).get('pieces', []):
        for n in L:
            if fnmatch.fnmatch(n, pat) and n != plan['tuck'].get('into'):
                tuck.setdefault(n, plan['tuck']['into'])
    drawn_any = any(s == 'drawn' for s in src.values())
    mode = plan.get('order', 'master' if drawn_any else 'plan')
    halves = {}
    # --- wraps (drawn pieces only: a cut piece is one depth by construction)
    for _ in range(3):
        if mode != 'master':
            break
        pairs = overlaps()
        split = False
        for (a, b), v in pairs.items():
            winners = {w for _, w, conf in v if conf > 6}
            if len(winners) < 2:
                continue
            tot = sum(s for s, _, _ in v)
            if min(sum(s for s, w, c in v if w == x and c > 6) for x in (a, b)) <= 0.08 * tot:
                continue
            for x, y in ((a, b), (b, a)):
                px = next((q for q in pieces if q['name'] == x), None)
                if px is None or src.get(x) != 'drawn' or px.get('base') or px.get('split') is False or tuck.get(x) == y:
                    continue
                ov = nd.binary_erosion(A[x] & A[y] & Ma, iterations=2)
                lab, k = nd.label(ov)
                tag = np.zeros(lab.shape, np.int8)
                for c in range(1, k + 1):
                    r = lab == c
                    if r.sum() >= 80:
                        tag[r] = 2 if match(x, r) < match(y, r) else 1
                _, (iy, ix) = nd.distance_transform_edt(tag == 0, return_indices=True)
                back = A[x] & (tag[iy, ix] == 1)
                Lb = L[x].copy()
                Lb[~(nd.binary_dilation(back, iterations=2) & A[x]), 3] = 0     # 2 px overlap: the halves never crack
                Lf = L[x].copy()
                Lf[back, 3] = 0
                L[x + '_back'], L[x] = Lb, Lf
                A[x + '_back'], A[x] = Lb[..., 3] > 128, Lf[..., 3] > 128
                src[x + '_back'] = 'drawn'
                halves[x + '_back'] = x
                notes.append(f'{x}: wraps {y} (in front in one place, behind in another): split into {x} and {x}_back')
                split = True
                break
            if split:
                break
        if not split:
            break
    # --- order
    names = list(L)
    plan_rank = {p['name']: i for i, p in enumerate(pieces)}
    rank = lambda n: plan_rank.get(halves.get(n, n), 0)
    before = {n: set() for n in names}          # before[x]: pieces that must be behind x
    if mode == 'master':
        # two cut pieces keep the plan's order (both come from the master as listed); the master decides only
        # where a drawing is involved
        for a in names:
            for b in names:
                if src[a] == 'cut' and src[b] == 'cut' and rank(b) < rank(a):
                    before[a].add(b)
        for (a, b), v in overlaps().items():
            if src[a] == 'cut' and src[b] == 'cut':
                continue
            sa = sum(s for s, w, c in v if w == a)
            sb = sum(s for s, w, c in v if w == b)
            (before[a] if sa > sb else before[b]).add(b if sa > sb else a)
    else:
        for a in names:
            for b in names:
                if rank(b) < rank(a):
                    before[a].add(b)
    for x, y in plan.get('front', []):
        before[y].discard(x)
        before[x].add(y)
    for x, y in tuck.items():
        for q in (x, x + '_back'):
            if q in before:
                before[q].discard(y)
                before[y].add(q)
    order, done = [], set()
    while len(order) < len(names):
        ready = [n for n in names if n not in done and before[n] <= done]
        if not ready:
            ready = [min((n for n in names if n not in done), key=lambda n: len(before[n] - done))]
            notes.append(f'order: a cycle around {ready[0]} (the master says both ways); settled by fewest conflicts')
        n = min(ready, key=lambda n: (-A[n].sum(), rank(n)) if mode == 'master' else (rank(n),))
        order.append(n)
        done.add(n)
    # --- tucks: roots carried on under the piece they grow from
    bridges = {}
    for x, y in tuck.items():
        if x not in L or y not in L:
            continue
        under = nd.binary_erosion(A[y], iterations=3)
        DEEP = int(plan.get('tuck_depth', 28))
        deep = nd.binary_erosion(A[y], iterations=DEEP)
        if not deep.any():
            continue
        l, m = L[x], A[x]
        dd, (iy, ix) = nd.distance_transform_edt(~deep, return_indices=True)
        k = np.argmin(np.where(m, dd, np.inf))
        py, px_ = np.unravel_index(k, m.shape)
        dmin = dd[py, px_]
        root = m & (dd <= dmin + 18)
        ry, rx = np.nonzero(root)
        ay, ax = iy[py, px_], ix[py, px_]
        v = np.array([ax - px_, ay - py], float)
        v /= max(np.linalg.norm(v), 1)
        ax, ay = int(ax + v[0] * DEEP), int(ay + v[1] * DEEP)
        w = max(6, int(np.sqrt(root.sum()) * 0.5))
        pts = np.r_[np.c_[rx, ry], [[ax + dx, ay + dy] for dx, dy in [(-w, 0), (w, 0), (0, -w), (0, w)]]].astype(np.int32)
        hull = np.zeros(m.shape, np.uint8)
        cv2.fillConvexPoly(hull, cv2.convexHull(pts), 1)
        bridge = hull.astype(bool) & ~m & under
        if bridge.sum():
            inner = m & ~nd.binary_dilation(~m, iterations=4)
            _, (jy, jx) = nd.distance_transform_edt(~inner, return_indices=True)
            l[bridge, :3] = l[jy[bridge], jx[bridge], :3]
            l[bridge, 3] = 255
            A[x] = l[..., 3] > 128
            bridges[x] = int(bridge.sum())
    # --- out
    C.ensure('stack')
    for f in os.listdir(C.path('stack')):
        if f.endswith('.png'):
            os.remove(C.path('stack', f))
    rest = np.zeros((H, W, 4), np.float32)
    for n in order:
        l = L[n]
        a = l[..., 3:] / 255
        rest[..., :3] = l[..., :3] * a + rest[..., :3] * (1 - a)
        rest[..., 3:] = 255 * (a + rest[..., 3:] / 255 * (1 - a))
        Image.fromarray(np.clip(l, 0, 255).astype(np.uint8)).save(C.path('stack', f'{n}.png'))
    Image.fromarray(rest.astype(np.uint8)).save(C.path('stack', 'rest.png'))
    d = np.abs(rest[..., :3] * rest[..., 3:] / 255 - M[..., :3] * M[..., 3:] / 255).mean(-1)
    Image.fromarray(np.clip(d * 3, 0, 255).astype(np.uint8)).save(C.path('stack', 'diff.png'))
    C.save_json(dict(order=order, halves=halves, bridges=bridges, source=src, mode=mode), 'stack', 'order.json')
    for s in notes:
        print('  ' + s)
    for x, b in bridges.items():
        print(f'  {x}: root carried {b} px further under {tuck[x]}')
    print(f'order ({mode}), back to front: {", ".join(order)}')
    print(f'rest vs master: {d.mean():.1f} mean, {(d > 40).sum()} px far off -> rig/stack/rest.png, rig/stack/diff.png')
