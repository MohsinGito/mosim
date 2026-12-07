# inventory <rig.json[.gz] | demo id> [move]: what moves in a reference move, per piece group: how far its main joints
# turn, move and scale, plus how many keys per joint and the delay down chains. An agent's idea of "a lively idle"
# misses most of what pros move (claws, crests, small plates); measuring the closest reference doesn't.
import collections
import glob
import gzip
import json
import math
import os
import re

import common as C


def load(src):
    if not os.path.exists(src):
        # A demo id: `~/.mosim/demos/<id>/` or, inside a game's folder, `~/.mosim/demos/<game>/<id>/`.
        root = os.path.expanduser('~/.mosim/demos')
        dirs = [os.path.join(root, src)] + sorted(glob.glob(os.path.join(glob.escape(root), '*', glob.escape(src))))
        found = [os.path.join(d, f) for d in dirs for f in ('rig.json.gz', 'rig.json') if os.path.isfile(os.path.join(d, f))]
        if not found:
            C.die(f'no rig at {src} or in ~/.mosim/demos/')
        src = found[0]
    op = gzip.open if src.endswith('.gz') else open
    with op(src, 'rt') as f:
        return json.load(f)


def main(args):
    if not args:
        C.die('usage: mosim rig inventory <rig.json[.gz] | demo id> [move]')
    d = load(args[0])
    anims = d.get('animations', {})
    if len(args) < 2 or args[1] not in anims:
        print('moves:', ', '.join(f'{k} ({max((t.get("time", 0) for b in v.get("bones", {}).values() for ks in b.values() for t in ks), default=0):.2f} s)' for k, v in anims.items()))
        if len(args) < 2:
            return
        C.die(f'no move {args[1]!r}')
    an = anims[args[1]].get('bones', {})
    names = [b['name'] for b in d['bones']]
    skins = d['skins']
    sk = skins[0]['attachments'] if isinstance(skins, list) else skins['default']

    def rng(b, ch):
        ks = an.get(b, {}).get(ch, [])
        if not ks:
            return 0
        if ch == 'rotate':
            v = [k.get('value', k.get('angle', 0)) for k in ks]
        elif ch == 'translate':
            v = [math.hypot(k.get('x', 0), k.get('y', 0)) for k in ks]
        else:
            v = [max(abs(k.get('x', 1) - 1), abs(k.get('y', 1) - 1)) * 100 for k in ks]
        return round(max(v) - min(v), 1)
    fps = d.get('skeleton', {}).get('fps') or 30

    def frames(b):
        ks = an.get(b, {}).get('rotate') or an.get(b, {}).get('translate') or []
        return [round(k.get('time', 0) * fps) for k in ks]
    groups = collections.defaultdict(lambda: [0, 0, 0, set(), None])
    for slot, atts in sk.items():
        for a in atts.values():
            top = []
            if a.get('type') == 'mesh' and len(a['vertices']) > len(a['uvs']):
                v, i, w = a['vertices'], 0, collections.Counter()
                while i < len(v):
                    c = int(v[i])
                    for k in range(c):
                        w[names[int(v[i + 1 + 4 * k])]] += v[i + 4 + 4 * k]
                    i += 1 + 4 * c
                top = [b for b, _ in w.most_common(3)]
            else:
                slot_bone = next((s['bone'] for s in d.get('slots', []) if s['name'] == slot), None)
                top = [slot_bone] if slot_bone else []
            if not top:
                continue
            g = re.sub(r'(_?an)?\d*$', '', slot.replace('P_', '')).rstrip('LR').rstrip('_') or slot
            G = groups[g]
            G[3].add(slot)
            G[0] = max(G[0], *[rng(b, 'rotate') for b in top])
            G[1] = max(G[1], *[rng(b, 'translate') for b in top])
            G[2] = max(G[2], *[rng(b, 'scale') for b in top])
            if G[4] is None or (frames(top[0]) and not G[4]):
                G[4] = frames(top[0])
    keyed = [b for b in an if any(an[b].values())]
    nkeys = sorted(len(ks) for b in keyed for ks in an[b].values())
    print(f'{args[1]}: {len(keyed)} joints keyed, median {nkeys[len(nkeys) // 2] if nkeys else 0} keys per channel')
    for g, (r, t, s, sl, fr) in sorted(groups.items(), key=lambda x: -x[1][0]):
        keys = f'  keys at {" ".join(map(str, fr))}' if fr else ''
        print(f'  {g:16s} pieces {len(sl):3d}  turn {r:6}°  move {t:6} px  scale {s:5} %{keys}')
