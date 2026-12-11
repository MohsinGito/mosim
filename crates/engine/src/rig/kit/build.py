# build: joints and weighted meshes from rig/plan.json, written as a Spine 4.2 rig (rig/spine/), which
# `mosim rig build` then turns into the character (body.json, parts/, scene.json). Moves are move files, written after.
#
# Pictures: the character's scene as it is now (rig/from-scene/, in the scene's order) once it has one, else
# rig/stack/ (from `compose`, in its order) when there is one, else rig/layers/ in plan order.
# Joints (`plan.joints`, canvas pixels, y down), any mix of:
#   {"name": "hip", "parent": null, "at": [x, y], "tip": [x, y]}            a joint where you say
#   {"chain": "tail", "parent": "hip", "along": ["tail"], "from": [x, y], "to": [x, y], "n": 8}
#                                                     n joints on the centre line of those pieces, from -> to
#   {"autochain": "ear_l", "name": "earl", "parent": "head", "on": ["body"], "n": 3}
#                                                     from where the piece touches `on` to its far tip (or `tip`)
#   {"strokechain": "ribbon", "name": "rb", "parent": "chest", "n": 6}   along the piece's first cut stroke
#   {"auto": "spike3", "name": "sp3", "parent": "head", "on": ["head"]}  one joint for a small piece, root to tip
#   legs: {"name": "fla", …}, {"name": "flb", …}, {"name": "flp", …, "inherit": "noRotationOrReflection"},
#         {"name": "flt", "at": ankle, "ik": ["fla", "flb"]}: `mosim rig build` makes `flt` a handle on the
#         foot `flp` that bends `fla`, `flb`; it is free until a pose pins it (`"pin": true`)
# Pieces bend with `"joints": [...]` (joint or chain names; a chain name means all its joints) and `"falloff"` (px:
# smaller = stiffer between joints). A drawn piece split by `compose` (`<piece>_back`) uses its piece's joints.
import json
import math
import os

import cv2
import numpy as np
from PIL import Image, ImageDraw
from scipy import ndimage as nd
from scipy.spatial import Delaunay
from skimage.graph import route_through_array
from skimage.morphology import skeletonize

import common as C


def main(args):
    P = C.load_plan()
    order_file = C.path('stack', 'order.json')
    scene_file = C.path('from-scene', 'order.json')   # the scene as it is now (written by `mosim rig build`)
    if os.path.exists(scene_file):
        order, pic_dir = json.load(open(scene_file))['order'], C.path('from-scene')
        names = {p['name'] for p in P['pieces']}
        halves = {n: n[:-5] for n in order if n not in names and n.endswith('_back') and n[:-5] in names}
        rest_path = C.master_path(P)
    elif os.path.exists(order_file):
        st = json.load(open(order_file))
        order, halves, pic_dir = st['order'], st.get('halves', {}), C.path('stack')
        rest_path = C.path('stack', 'rest.png')
    else:
        order, halves, pic_dir = C.piece_names(P), {}, C.path('layers')
        rest_path = C.master_path(P)
    bypiece = {p['name']: p for p in P['pieces']}
    pics = {}
    for n in order:
        f = os.path.join(pic_dir, f'{n}.png')
        if not os.path.exists(f):
            C.die(f'no picture for {n} ({f}): cut, fit or compose first')
        pics[n] = np.array(Image.open(f).convert('RGBA'))
    H, W = next(iter(pics.values())).shape[:2]
    masks = {n: im[..., 3] > 128 for n, im in pics.items()}
    if P.get('origin'):
        OX, OY = P['origin']
    else:   # the feet: bottom middle of the whole character
        allm = np.any(np.stack(list(masks.values())), 0)
        ys, xs = np.nonzero(allm)
        OY = int(ys.max())
        OX = int(np.median(xs[ys > OY - 0.05 * (OY - ys.min())]))

    def to_spine(p):
        return [p[0] - OX, OY - p[1]]

    def union(names):
        m = np.zeros((H, W), bool)
        for pn in names:
            for q in (pn, pn + '_back'):
                if q in masks:
                    m |= masks[q]
            if pn not in masks and pn + '_back' not in masks:
                C.die(f'joint spec names piece {pn!r}, which has no picture')
        return m

    def medial_path(mask, a, b, n):
        sk = skeletonize(nd.binary_closing(mask, iterations=3))
        ys, xs = np.nonzero(sk)
        if len(ys) < 2:
            C.die('a chain found no centre line in its pieces')

        def near(p):
            j = np.argmin((xs - p[0]) ** 2 + (ys - p[1]) ** 2)
            return ys[j], xs[j]
        cost = np.where(sk, 1.0, 1e3)
        path_, _ = route_through_array(cost, near(a), near(b), fully_connected=True, geometric=True)
        pts = np.vstack([[a], np.array([[x, y] for y, x in path_], float), [b]])
        seg = np.r_[0, np.cumsum(np.hypot(*np.diff(pts, axis=0).T))]
        ts = np.linspace(0, seg[-1], n + 1)
        return [[float(np.interp(t, seg, pts[:, 0])), float(np.interp(t, seg, pts[:, 1]))] for t in ts]

    def touch_point(m, on):
        rest = union(on) if on else np.zeros((H, W), bool)
        touch = m & nd.binary_dilation(rest, iterations=4)
        ys, xs = np.nonzero(touch if touch.sum() > 20 else m)
        return [float(xs.mean()), float(ys.mean())]

    def far_point(m, a):
        my, mx = np.nonzero(m)
        k = np.argmax((mx - a[0]) ** 2 + (my - a[1]) ** 2)
        return [float(mx[k]), float(my[k])]

    # ---------- joints ----------
    bones, chains = {}, {}
    for j in P.get('joints', []):
        if 'strokechain' in j:
            s = bypiece[j['strokechain']].get('strokes')
            if not s:
                C.die(f'{j["strokechain"]} has no strokes for a strokechain')
            j = dict(chain=j['name'], parent=j['parent'], along=[j['strokechain']], n=j['n'], **{'from': s[0][0], 'to': s[0][-1]})
        if 'autochain' in j:
            m = union([j['autochain']])
            a = touch_point(m, j.get('on'))
            b = j.get('tip') or far_point(m, a)
            j = dict(chain=j['name'], parent=j['parent'], along=[j['autochain']], n=j['n'], **{'from': a, 'to': b})
        if 'chain' in j:
            pts = medial_path(union(j['along']), j['from'], j['to'], j['n'])
            parent = j['parent']
            chains[j['chain']] = []
            for k in range(j['n']):
                bn = f'{j["chain"]}{k + 1}'
                bones[bn] = dict(parent=parent, at=pts[k], tip=pts[k + 1])
                chains[j['chain']].append(bn)
                parent = bn
        elif 'auto' in j:
            m = union([j['auto']])
            at = touch_point(m, j.get('on') or [n for n in masks if n != j['auto']])
            bones[j['name']] = dict(parent=j['parent'], at=at, tip=far_point(m, at))
        else:
            bones[j['name']] = dict(parent=j.get('parent'), at=j['at'], tip=j.get('tip'), ik=j.get('ik'), inherit=j.get('inherit'))
    if not bones:
        C.die('rig/plan.json has no joints')
    for bn, b in bones.items():
        if b['parent'] and b['parent'] not in bones:
            C.die(f'joint {bn}: parent {b["parent"]!r} does not exist')
        if b['tip'] is None:
            kids = [c for c, cb in bones.items() if cb['parent'] == bn]
            b['tip'] = bones[kids[0]]['at'] if kids else None

    def world_angle(b):
        if b['tip'] is None:
            return 0.0
        dx, dy = b['tip'][0] - b['at'][0], -(b['tip'][1] - b['at'][1])
        return math.degrees(math.atan2(dy, dx)) if (dx or dy) else 0.0
    names = list(bones)
    for bn in names:
        b = bones[bn]
        b['wa'] = world_angle(b) if b['tip'] else (bones[b['parent']]['wa'] if b['parent'] else 0.0)
        b['len'] = math.hypot(b['tip'][0] - b['at'][0], b['tip'][1] - b['at'][1]) if b['tip'] else 0
        b['w'] = to_spine(b['at'])

    def local_of(bn, wp):
        b = bones[bn]
        dx, dy = wp[0] - b['w'][0], wp[1] - b['w'][1]
        r = math.radians(b['wa'])
        return [dx * math.cos(r) + dy * math.sin(r), -dx * math.sin(r) + dy * math.cos(r)]
    spine_bones = [{'name': 'root'}]
    for bn in names:
        b = bones[bn]
        par = b['parent'] or 'root'
        pw = bones[par]['wa'] if par in bones else 0.0
        loc = local_of(par, b['w']) if par in bones else b['w']
        rot = b['wa'] if b.get('inherit') == 'noRotationOrReflection' else b['wa'] - pw
        e = {'name': bn, 'parent': par, 'x': round(loc[0], 2), 'y': round(loc[1], 2), 'rotation': round(rot, 3)}
        if b['len']:
            e['length'] = round(b['len'], 2)
        if b.get('inherit'):
            e['inherit'] = b['inherit']
        spine_bones.append(e)
        b['local'] = (loc[0], loc[1], rot)
    bones['root'] = dict(parent=None, at=[OX, OY], tip=None, wa=0.0, len=0, w=[0, 0], local=(0, 0, 0))

    def expand(lst):
        out = []
        for x in ([lst] if isinstance(lst, str) else lst):
            if x in chains:
                out += chains[x]
            elif x in bones:
                out.append(x)
            else:
                C.die(f'no joint or chain named {x!r}')
        return out

    # ---------- meshes + weights ----------
    def seg_dist(p, a, b):
        ab = b - a
        t = np.clip(((p - a) @ ab) / max(ab @ ab, 1e-6), 0, 1)
        return np.hypot(*(p - (a + t[:, None] * ab)).T)

    def piece_mesh(ext, step):
        ext = nd.binary_dilation(ext, iterations=3)       # the mesh edge sits just outside the art
        cs, _ = cv2.findContours(ext.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        c = max(cs, key=cv2.contourArea)
        hull = cv2.approxPolyDP(c, 1.0, True)[:, 0, :].astype(float)
        pts = []
        for k in range(len(hull)):
            a, b = hull[k], hull[(k + 1) % len(hull)]
            L = np.hypot(*(b - a))
            for t in np.arange(0, L, step * 0.8):
                pts.append(a + (b - a) * t / max(L, 1e-6))
        hull = np.array(pts)
        inner = nd.binary_erosion(nd.binary_fill_holes(ext), iterations=int(step * 0.4))
        gy, gx = np.mgrid[0:H:step, 0:W:step]
        g = np.c_[gx.ravel(), gy.ravel()].astype(float)
        g = g[inner[g[:, 1].astype(int), g[:, 0].astype(int)]]
        v = np.vstack([hull, g])
        tri = Delaunay(v).simplices
        cen = v[tri].mean(1)
        full = nd.binary_dilation(nd.binary_fill_holes(ext), iterations=2)   # holes stay inside the mesh
        ok = full[np.clip(cen[:, 1].astype(int), 0, H - 1), np.clip(cen[:, 0].astype(int), 0, W - 1)]
        return v, tri[ok], len(hull)

    def weights(v, bl, falloff):
        D = []
        for bn in bl:
            b = bones[bn]
            a = np.array(b['at'], float)
            t = np.array(b['tip'] if b['tip'] else b['at'], float)
            if np.allclose(a, t):
                t = a + 1e-3
            D.append(seg_dist(v, a, t))
        D = np.array(D)
        w = np.exp(-(D - D.min(0)) / falloff)
        keep = np.argsort(-w, 0)[:3]
        out = []
        for k in range(v.shape[0]):
            idx = keep[:, k]
            ww = w[idx, k] / w[idx, k].sum()
            kept = [(bl[i], float(x)) for i, x in zip(idx, ww) if x > 0.02]
            tot = sum(x for _, x in kept)
            out.append([(b, x / tot) for b, x in kept])   # must sum to 1, or the vertex drifts toward the root
        return out

    C.ensure('spine')
    for f in os.listdir(C.path('spine')):
        os.remove(C.path('spine', f))
    pages, slots, skin = [], [], {}
    bone_index = {e['name']: i for i, e in enumerate(spine_bones)}
    step = P.get('mesh_step', 26)
    nverts = 0
    for name in order:
        pc = bypiece.get(halves.get(name, name), {})
        img = pics[name].copy()
        ext = img[..., 3] > 8
        lab_, n_ = nd.label(img[..., 3] > 20)
        if n_ > 1:   # loose specks far smaller than the piece go
            sz = nd.sum(np.ones_like(lab_), lab_, range(1, n_ + 1))
            dead = np.isin(lab_, [k + 1 for k, v in enumerate(sz) if v < max(80, 0.02 * sz.max())])
            img[dead] = 0
            ext &= ~dead
        if not ext.any():
            continue
        ys, xs = np.nonzero(ext)
        x0, y0 = max(xs.min() - 6, 0), max(ys.min() - 6, 0)
        x1, y1 = xs.max() + 7, ys.max() + 7
        crop = img[y0:y1, x0:x1]
        Image.fromarray(crop).save(C.path('spine', f'{name}.png'))
        w, h = crop.shape[1], crop.shape[0]
        pages.append(f'{name}.png\nsize: {w},{h}\nfilter: Linear,Linear\n{name}\nbounds: 0,0,{w},{h}\n')
        if not pc.get('joints'):
            C.die(f'piece {halves.get(name, name)} has no "joints" in the plan')
        bl = expand(pc['joints'])
        v, tri, nh = piece_mesh(ext, pc.get('step', step))
        wts = weights(v, bl, pc.get('falloff', P.get('falloff', 18)))
        verts, uvs = [], []
        for (px, py), wl in zip(v, wts):
            sp = to_spine([px, py])
            verts.append(len(wl))
            for bn, ww in wl:
                lx, ly = local_of(bn, sp)
                verts += [bone_index[bn], round(lx, 2), round(ly, 2), round(ww, 4)]
            uvs += [round((px - x0) / w, 5), round((py - y0) / h, 5)]
        nverts += len(v)
        slots.append({'name': name, 'bone': 'root', 'attachment': name})
        skin[name] = {name: {'type': 'mesh', 'uvs': uvs, 'triangles': tri.ravel().tolist(), 'vertices': verts,
                             'hull': nh, 'width': w, 'height': h}}

    doc = {'skeleton': {'spine': '4.2.28', 'x': -OX, 'y': OY - H, 'width': W, 'height': H},
           'bones': spine_bones, 'slots': slots, 'ik': [], 'skins': [{'name': 'default', 'attachments': skin}],
           'animations': {'still': {}}}
    json.dump(doc, open(C.path('spine', 'rig.json'), 'w'))
    open(C.path('spine', 'rig.atlas'), 'w').write('\n'.join(pages))
    # x-ray: joints over the pieces, to check by eye
    rest = np.array(Image.open(rest_path).convert('RGBA')) if os.path.exists(rest_path) else np.zeros((H, W, 4), np.uint8)
    dbg = (C.on_dark(rest) if rest.shape[:2] == (H, W) else Image.new('RGB', (W, H)))
    dbg = Image.fromarray((np.array(dbg) * 0.45).astype(np.uint8))
    dr = ImageDraw.Draw(dbg)
    for bn, b in bones.items():
        if bn == 'root':
            continue
        if b['tip']:
            dr.line([tuple(b['at']), tuple(b['tip'])], fill=(255, 255, 255), width=3)
        a = b['at']
        dr.ellipse([a[0] - 5, a[1] - 5, a[0] + 5, a[1] + 5], fill=(255, 60, 60), outline=(0, 0, 0))
    dbg.save(C.path('spine', 'xray.png'))
    print(f'{len(spine_bones) - 1} joints, {len(slots)} pieces, {nverts} mesh points')
    print('rig/spine/xray.png shows the joints over the pieces')
