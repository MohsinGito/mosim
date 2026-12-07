# build: joints, weighted meshes and wave moves from rig/plan.json, written as a Spine 4.2 rig (rig/spine/), which
# `mosim rig build` then turns into the character (body.json, parts/, moves/).
#
# Pictures: rig/stack/ (from `compose`, in its order) when there is one, else rig/layers/ in plan order.
# Joints (`plan.joints`, canvas pixels, y down), any mix of:
#   {"name": "hip", "parent": null, "at": [x, y], "tip": [x, y]}            a joint where you say
#   {"chain": "tail", "parent": "hip", "along": ["tail"], "from": [x, y], "to": [x, y], "n": 8}
#                                                     n joints on the centre line of those pieces, from -> to
#   {"autochain": "ear_l", "name": "earl", "parent": "head", "on": ["body"], "n": 3}
#                                                     from where the piece touches `on` to its far tip (or `tip`)
#   {"strokechain": "ribbon", "name": "rb", "parent": "chest", "n": 6}   along the piece's first cut stroke
#   {"auto": "spike3", "name": "sp3", "parent": "head", "on": ["head"]}  one joint for a small piece, root to tip
#   legs: {"name": "fla", …}, {"name": "flb", …}, {"name": "flp", …, "inherit": "noRotationOrReflection"},
#         {"name": "flt", "at": ankle, "ik": ["fla", "flb"]}: the foot stays planted in every move (solved per frame)
# Pieces bend with `"joints": [...]` (joint or chain names; a chain name means all its joints) and `"falloff"` (px:
# smaller = stiffer between joints). A drawn piece split by `compose` (`<piece>_back`) uses its piece's joints.
# Moves (`plan.moves.<name>`): {"length": s, "waves": [...], "keys": {...}, "colors": {...}}. A wave is the reference
# idles' recipe: {"joints": "tail" | [..], "amp": deg (px for x/y, ratio for scale), "delay": s per joint,
# "grow": per joint toward the tip, "phase": s, "cycles": per loop, "prop": "rotate" | "x" | "y" | "scale",
# "sy": scale's y share, "from": first joint index}. Keys come out at the turning points with bezier handles.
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
    if os.path.exists(order_file):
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

    # ---------- moves ----------
    def channels(rec):
        out = []
        for ch in rec.get('waves', []):
            js = expand(ch['joints'])[ch.get('from', 0):]
            out.append(dict(ch, bones=js))
        return out

    def wave_value(ch, k, t, T):
        amp = ch.get('amp', 0) * (ch.get('grow', 1.0) ** k)
        ph = ch.get('phase', 0) + ch.get('delay', 0) * k
        cyc = ch.get('cycles', 1)
        return amp * np.sin(2 * np.pi * (cyc * t / T - ph / T * cyc)) + ch.get('offset', 0)

    def sampled(rec):
        """(bone, prop) -> per-component arrays on a fine grid, the sum of every wave on that channel."""
        T = rec['length']
        grid = np.linspace(0, T, 1601)
        funcs = {}
        for ch in channels(rec):
            prop = ch.get('prop', 'rotate')
            key = {'rotate': 'rotate', 'y': 'translate', 'x': 'translate', 'scale': 'scale'}[prop]
            for k, bn in enumerate(ch['bones']):
                cur = funcs.setdefault((bn, key), [np.zeros_like(grid)] if key == 'rotate' else [np.zeros_like(grid), np.zeros_like(grid)])
                v = wave_value(ch, k, grid, T)
                if prop in ('rotate', 'x'):
                    cur[0] += v
                elif prop == 'y':      # y up, like the rig
                    cur[1] += v
                else:
                    cur[0] += v
                    cur[1] += v * ch.get('sy', 1)
        return grid, funcs

    def peaks(rec):
        """Pro-style keys: one at every turning point of each channel (plus the loop ends), bezier handles from the
        motion's own slope (~4 keys per joint per cycle, like the reference idles)."""
        grid, funcs = sampled(rec)
        anim = {}
        for (bn, prop), comps in funcs.items():
            idx = {0, len(grid) - 1}
            for c in comps:
                d = np.diff(c)
                idx.update((np.nonzero(np.sign(d[1:]) * np.sign(d[:-1]) < 0)[0] + 1).tolist())
            idx = sorted(idx)
            keep = [idx[0]]
            for i in idx[1:]:
                if grid[i] - grid[keep[-1]] >= 0.1 or i == idx[-1]:
                    keep.append(i)
            if len(keep) > 2 and grid[keep[-1]] - grid[keep[-2]] < 0.1:
                keep.pop(-2)
            slope = [np.gradient(c, grid) for c in comps]
            keys = []
            for a, b in zip(keep, keep[1:] + [None]):
                t0 = float(grid[a])
                off = 1 if prop == 'scale' else 0
                vals = [float(c[a]) + off for c in comps]
                k = {'time': round(t0, 4)}
                if prop == 'rotate':
                    k['value'] = round(vals[0], 3)
                else:
                    k['x'], k['y'] = round(vals[0], 4), round(vals[1], 4)
                if b is not None:
                    t1 = float(grid[b])
                    dt = t1 - t0
                    curve = []
                    for ci, c in enumerate(comps):
                        v0, v1 = float(c[a]) + off, float(c[b]) + off
                        curve += [round(t0 + dt / 3, 4), round(v0 + slope[ci][a] * dt / 3, 4),
                                  round(t1 - dt / 3, 4), round(v1 - slope[ci][b] * dt / 3, 4)]
                    k['curve'] = curve
                if k['time'] == 0:
                    k.pop('time')
                keys.append(k)
            anim.setdefault(bn, {})[prop] = keys
        for bn, chs in rec.get('keys', {}).items():
            for prop, ks in chs.items():
                anim.setdefault(bn, {})[prop] = [dict({'time': k[0]}, **({'x': k[1], 'y': k[2]} if prop != 'rotate' else {'value': k[1]})) for k in ks]
        out = {'bones': anim}
        if rec.get('colors'):
            out['slots'] = {sl: {'rgba': [{'time': k[0], 'color': k[1]} for k in ks]} for sl, ks in rec['colors'].items()}
        return out

    def world_at(rec, t, T):
        """World transform of every bone at time t from the waves (forward kinematics, Spine's y-up space)."""
        add = {}
        for ch in channels(rec):
            prop = ch.get('prop', 'rotate')
            for k, bn in enumerate(ch['bones']):
                v = float(wave_value(ch, k, np.array(t), T))
                a = add.setdefault(bn, [0.0, 0.0, 0.0])
                if prop == 'rotate':
                    a[2] += v
                elif prop == 'x':
                    a[0] += v
                elif prop == 'y':
                    a[1] += v
        world = {'root': (np.eye(2), np.zeros(2), 0.0)}
        for bn in names:
            b = bones[bn]
            lx, ly, lr = b['local']
            dx, dy, dr = add.get(bn, (0, 0, 0))
            pm, pp, pr = world[b['parent'] or 'root']
            pos = pp + pm @ np.array([lx + dx, ly + dy])
            if b.get('inherit') == 'noRotationOrReflection':
                rot = lr + dr
            else:
                rot = pr + lr + dr
            c, s = math.cos(math.radians(rot)), math.sin(math.radians(rot))
            world[bn] = (np.array([[c, -s], [s, c]]), pos, rot)
        return world

    def bake_legs(anim, rec, legs):
        """Planted feet: each two-joint leg solved per key so its ankle stays on its spot. A near-straight leg
        flips its knee for a few px of body drop, so the knee bends a little in proportion to the drop (at most `cap`) and
        both leg bones shorten a hair for the rest; the children slide along their parent."""
        T = rec['length']
        gain, cap = P.get('leg_bend', [1.5, 8.0])
        for tgt, (a, b) in legs:
            pchild = next((n for n, bb in bones.items() if bb['parent'] == b and bb.get('inherit')), None)
            A0, B0, Cc = np.array(bones[a]['w']), np.array(bones[b]['w']), np.array(bones[tgt]['w'])
            L1, L2 = np.linalg.norm(B0 - A0), np.linalg.norm(Cc - B0)
            D0 = np.linalg.norm(Cc - A0)
            par = bones[a]['parent'] or 'root'
            pr0 = 0.0 if par == 'root' else bones[par]['wa']
            ac, ab = Cc - A0, B0 - A0
            side = np.sign(ac[0] * ab[1] - ac[1] * ab[0]) or 1.0   # knee stays on the side it is drawn
            beta0 = math.pi - math.acos(np.clip((L1 * L1 + L2 * L2 - D0 * D0) / (2 * L1 * L2), -1, 1))
            ka, kb, kbt, kpt = [], [], [], []
            lx, ly, _ = bones[a]['local']
            times = [f / 30 for f in range(0, int(round(T * 30)) + 1, 2)]
            hips = []
            for t in times:
                pm, pp, pr = world_at(rec, t, T)[par]
                hips.append((pp + pm @ np.array([lx, ly]), pr))
            # the bend follows the drop linearly; a bigger drop lowers the gain rather than hitting the cap (a
            # capped bend races through the middle of the breath and stalls at the ends)
            drop = max(abs(D0 - np.linalg.norm(Cc - h)) for h, _ in hips) or 1.0
            g = min(gain, cap / drop)
            for t, (Apos, pr) in zip(times, hips):
                d = Cc - Apos
                D = np.linalg.norm(d)
                beta = beta0 + math.radians(g * (D0 - D))
                lo, hi = 0.85, 1.15
                for _ in range(40):
                    s = (lo + hi) / 2
                    span = math.sqrt((s * L1) ** 2 + (s * L2) ** 2 + 2 * s * L1 * s * L2 * math.cos(beta))
                    lo, hi = (s, hi) if span < D else (lo, s)
                l1, l2 = s * L1, s * L2
                base = math.atan2(d[1], d[0])
                th_a = base + side * math.acos(np.clip((l1 * l1 + D * D - l2 * l2) / (2 * l1 * D), -1, 1))
                Bp = Apos + l1 * np.array([math.cos(th_a), math.sin(th_a)])
                th_b = math.atan2(Cc[1] - Bp[1], Cc[0] - Bp[0])
                wa, wb = math.degrees(th_a), math.degrees(th_b)
                ra = ((wa - pr) - (bones[a]['wa'] - pr0) + 180) % 360 - 180
                rb = ((wb - wa) - (bones[b]['wa'] - bones[a]['wa']) + 180) % 360 - 180
                tt = round(t, 4)
                ka.append({'time': tt, 'value': round(ra, 3)})
                kb.append({'time': tt, 'value': round(rb, 3)})
                kbt.append({'time': tt, 'x': round(l1 - L1, 3), 'y': 0})
                kpt.append({'time': tt, 'x': round(l2 - L2, 3), 'y': 0})
            anim['bones'].setdefault(a, {})['rotate'] = ka
            anim['bones'].setdefault(b, {})['rotate'] = kb
            anim['bones'][b]['translate'] = kbt
            if pchild:
                anim['bones'].setdefault(pchild, {})['translate'] = kpt
            yield a, max(abs(k['value']) for k in kb), max(abs(x['value'] - y['value']) for x, y in zip(kb, kb[1:])) if len(kb) > 1 else 0

    legs = [(bn, b['ik']) for bn, b in bones.items() if b.get('ik')]
    moves = P.get('moves', {})
    animations = {name: peaks(rec) for name, rec in moves.items()}
    leg_notes = []
    for name, rec in moves.items():
        if legs and rec.get('plant', True):
            for a, rng_, stepmax in bake_legs(animations[name], rec, legs):
                leg_notes.append(f'{name}: leg {a} knee turns up to {rng_:.1f} deg, at most {stepmax:.2f} deg per key')
    doc = {'skeleton': {'spine': '4.2.28', 'x': -OX, 'y': OY - H, 'width': W, 'height': H},
           'bones': spine_bones, 'slots': slots, 'ik': [], 'skins': [{'name': 'default', 'attachments': skin}],
           'animations': animations or {'still': {}}}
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
    print(f'{len(spine_bones) - 1} joints, {len(slots)} pieces, {nverts} mesh points, moves: {", ".join(moves) or "none"}')
    for s in leg_notes:
        print('  ' + s)
    print('rig/spine/xray.png shows the joints over the pieces')
