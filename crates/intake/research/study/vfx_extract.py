"""VFX: ParticleSystem settings for every prefab that has particles (0 tokens).

usage: ~/.mosim/research-venv/bin/python -I tools/vfx_extract.py <REF>
ParticleSystem / ParticleSystemRenderer / Material are Unity built-in types, read with UnityPy's type trees for 2022.3.
Fields that fail to parse are recorded as {"error": ...}; nothing is guessed.
writes vfx/<bundle-short>/<prefab>.json (per effect prefab: systems with timing, emission, look, renderer, textures)
       vfx/effects.csv (one row per effect prefab), vfx/_summary.json (per category stats)
"""
import sys, os, re, json, sqlite3, collections
from multiprocessing import Pool

REF = None
SHAPES = {0: 'Sphere', 1: 'SphereShell', 2: 'Hemisphere', 3: 'HemisphereShell', 4: 'Cone', 5: 'Box', 6: 'Mesh',
          7: 'ConeShell', 8: 'ConeVolume', 9: 'ConeVolumeShell', 10: 'Circle', 11: 'CircleEdge', 12: 'SingleSidedEdge',
          13: 'MeshRenderer', 14: 'SkinnedMeshRenderer', 15: 'BoxShell', 16: 'BoxEdge', 17: 'Donut', 18: 'Rectangle',
          19: 'Sprite', 20: 'SpriteRenderer'}
RENDER = {0: 'Billboard', 1: 'Stretch', 2: 'HorizontalBillboard', 3: 'VerticalBillboard', 4: 'Mesh', 5: 'None'}


def r3(x):
    return round(float(x), 3)


def minmax(c):
    """MinMaxCurve -> scalar | [min, max] | 'curve'."""
    st = c.get('minMaxState', 0)
    if st == 0:
        return r3(c['scalar'])
    if st == 3:
        return [r3(c['minScalar']), r3(c['scalar'])]
    keys = c.get('maxCurve', {}).get('m_Curve', [])
    vals = [k['value'] for k in keys] if keys else []
    if vals:
        return {'curve': [r3(min(vals) * c['scalar']), r3(max(vals) * c['scalar'])]}
    return {'curve': r3(c['scalar'])}


def hexcol(c):
    f = lambda v: max(0, min(255, int(round(v * 255))))
    return '#%02x%02x%02x%02x' % (f(c['r']), f(c['g']), f(c['b']), f(c['a']))


def gradient(g):
    """Unity Gradient -> list of color keys [(t, #rrggbb), ...] and alpha keys."""
    n = g.get('m_NumColorKeys', 0); na = g.get('m_NumAlphaKeys', 0)
    cols = [(round(g['ctime%d' % i] / 65535, 2), hexcol(g['key%d' % i])[:7]) for i in range(n)]
    alph = [(round(g['atime%d' % i] / 65535, 2), round(g['key%d' % i]['a'], 2)) for i in range(na)]
    return {'colors': cols, 'alpha': alph}


def mmgradient(mg):
    st = mg.get('minMaxState', 0)
    if st == 0:
        return hexcol(mg['maxColor'])
    if st == 2:
        return [hexcol(mg['minColor']), hexcol(mg['maxColor'])]
    if st == 1:
        return gradient(mg['maxGradient'])
    return {'random_gradient': [gradient(mg['minGradient']), gradient(mg['maxGradient'])]}


def ps_summary(t):
    im = t['InitialModule']; em = t['EmissionModule']; sh = t['ShapeModule']
    out = {'duration': r3(t['lengthInSec']), 'loop': bool(t['looping']), 'prewarm': bool(t['prewarm']),
           'delay': minmax(t['startDelay']), 'sim_speed': r3(t.get('simulationSpeed', 1)),
           'lifetime': minmax(im['startLifetime']), 'speed': minmax(im['startSpeed']), 'size': minmax(im['startSize']),
           'color': mmgradient(im['startColor']), 'max_particles': im['maxNumParticles'],
           'gravity': minmax(im['gravityModifier']) if isinstance(im.get('gravityModifier'), dict) else None}
    if em.get('enabled'):
        out['rate'] = minmax(em['rateOverTime'])
        rd = minmax(em['rateOverDistance'])
        if rd:
            out['rate_distance'] = rd
        bursts = [{'time': r3(b['time']), 'count': minmax(b['countCurve']), 'cycles': b.get('cycleCount', 1)}
                  for b in em.get('m_Bursts', [])]
        if bursts:
            out['bursts'] = bursts
    else:
        out['rate'] = 0
    if sh.get('enabled'):
        out['shape'] = SHAPES.get(sh.get('type'), sh.get('type'))
        rad = sh.get('radius', {})
        out['shape_radius'] = r3(rad.get('value', 0)) if isinstance(rad, dict) else r3(rad)
    for mod, key in (('ColorModule', 'color_over_life'), ('SizeModule', 'size_over_life'),
                     ('RotationModule', 'rotation_over_life'), ('VelocityModule', 'velocity'), ('NoiseModule', 'noise'),
                     ('TrailModule', 'trails'), ('SubModule', 'sub_emitters'), ('LightsModule', 'lights'),
                     ('CollisionModule', 'collision'), ('UVModule', 'texture_sheet'), ('ForceModule', 'force')):
        m = t.get(mod) or {}
        if not m.get('enabled'):
            continue
        if mod == 'ColorModule':
            out[key] = mmgradient(m['gradient'])
        elif mod == 'SizeModule':
            out[key] = minmax(m['curve'])
        elif mod == 'UVModule':
            out[key] = [m.get('tilesX'), m.get('tilesY')]
        elif mod == 'NoiseModule':
            out[key] = minmax(m['strength']) if 'strength' in m else True
        elif mod == 'SubModule':
            out[key] = len(m.get('subEmitters', []))
        else:
            out[key] = True
    return out


def texnames(env_objs, mat_ptr, res):
    """Material PPtr -> (material name, shader, [texture names])."""
    fid, pid = mat_ptr['m_FileID'], mat_ptr['m_PathID']
    if pid == 0:
        return None
    if fid == 0 and pid in env_objs:
        try:
            m = env_objs[pid].read_typetree()
        except Exception as e:
            return {'error': str(e)[:60]}
        texs = []
        for k, v in m.get('m_SavedProperties', {}).get('m_TexEnvs', []):
            tp = v['m_Texture']
            if tp['m_PathID']:
                texs.append({'slot': k, **(res(tp) or {})})
        return {'material': m.get('m_Name'), 'textures': texs}
    return res(mat_ptr)


def scan(args):
    bname, h = args
    import UnityPy
    db = sqlite3.connect(os.path.join(REF, 'index/assets.db'))
    cab = scan.cab
    try:
        env = UnityPy.load(os.path.join(REF, 'raw/extracted/assets/yoo/DefaultPackage', h + '.bundle'))
    except Exception as e:
        return []
    sf = env.assets[0]
    objs = {o.path_id: o for o in env.objects}

    def res(ptr):
        fid, pid = ptr['m_FileID'], ptr['m_PathID']
        b = bname
        if fid:
            try:
                b = cab.get(sf.externals[fid - 1].path.split('/')[-1].lower())
            except Exception:
                b = None
        if not b:
            return {'unresolved': [fid, pid]}
        row = db.execute('select type, name, container from assets where bundle=? and path_id=?', (b, pid)).fetchone()
        return {'bundle': b, 'type': row[0], 'name': row[1]} if row else {'bundle': b, 'path_id': pid}

    containers = {}
    for o in env.objects:
        if o.type.name == 'AssetBundle':
            for k, v in o.read().m_Container:
                o2 = objs.get(v.asset.m_PathID)
                if v.asset.m_FileID == 0 and o2 is not None and o2.type.name == 'GameObject':
                    containers[v.asset.m_PathID] = k
    # GameObject -> transform parent chain -> root GameObject
    go_tr, tr_parent, tr_go = {}, {}, {}
    for o in env.objects:
        if o.type.name in ('Transform', 'RectTransform'):
            try:
                d = o.read()
                tr_go[o.path_id] = d.m_GameObject.m_PathID
                go_tr[d.m_GameObject.m_PathID] = o.path_id
                tr_parent[o.path_id] = d.m_Father.m_PathID
            except Exception:
                pass
    def root_of(go):
        tr = go_tr.get(go); seen = 0
        while tr and tr_parent.get(tr) and seen < 200:
            tr = tr_parent[tr]; seen += 1
        return tr_go.get(tr, go)
    names = {}
    def go_name(pid):
        if pid not in names:
            try:
                names[pid] = objs[pid].read().m_Name
            except Exception:
                names[pid] = '?'
        return names[pid]
    renderers = {}
    for o in env.objects:
        if o.type.name == 'ParticleSystemRenderer':
            try:
                t = o.read_typetree()
                renderers[t['m_GameObject']['m_PathID']] = t
            except Exception:
                pass
    by_root = collections.defaultdict(list)
    for o in env.objects:
        if o.type.name != 'ParticleSystem':
            continue
        try:
            t = o.read_typetree()
            go = t['m_GameObject']['m_PathID']
            s = {'node': go_name(go)}
            s.update(ps_summary(t))
        except Exception as e:
            go = None
            s = {'error': str(e)[:80]}
        r = renderers.get(go)
        if r:
            s['render'] = RENDER.get(r.get('m_RenderMode'), r.get('m_RenderMode'))
            s['sorting_order'] = r.get('m_SortingOrder')
            mats = [texnames(objs, m, res) for m in r.get('m_Materials', [])]
            s['materials'] = [m for m in mats if m]
        by_root[root_of(go) if go else 0].append(s)
    out = []
    short = bname.replace('defaultpackage_assets_', '').replace('.bundle', '')
    for root, systems in by_root.items():
        prefab = containers.get(root) or go_name(root) if root else '?'
        name = os.path.basename(prefab).replace('.prefab', '')
        d = os.path.join(REF, 'vfx', re.sub(r'[^\w.-]', '_', short)[:120])
        os.makedirs(d, exist_ok=True)
        f = os.path.join(d, re.sub(r'[^\w.-]', '_', name)[:100] + '.json')
        texs = sorted({t.get('name', '') for s in systems for m in s.get('materials', []) if isinstance(m, dict)
                       for t in m.get('textures', []) if t.get('name')})
        life = [x for s in systems for x in (s.get('lifetime') if isinstance(s.get('lifetime'), list) else
                [s.get('lifetime')]) if isinstance(x, (int, float))]
        dur = [s['duration'] for s in systems if 'duration' in s]
        maxp = sum(s.get('max_particles', 0) for s in systems)
        burst = sum((b['count'] if isinstance(b['count'], (int, float)) else (b['count'][1] if isinstance(b['count'], list) else 0))
                    for s in systems for b in s.get('bursts', []))
        rate = sum((s['rate'] if isinstance(s.get('rate'), (int, float)) else (s['rate'][1] if isinstance(s.get('rate'), list) else 0))
                   for s in systems)
        meta = {'bundle': bname, 'prefab': prefab, 'systems': len(systems), 'loop': any(s.get('loop') for s in systems),
                'duration_max': max(dur) if dur else None, 'lifetime_max': max(life) if life else None,
                'max_particles_sum': maxp, 'burst_sum': burst, 'rate_sum': round(rate, 2),
                'colors': sorted({s['color'] for s in systems if isinstance(s.get('color'), str)})[:12],
                'textures': texs[:30], 'errors': sum(1 for s in systems if 'error' in s)}
        json.dump({**meta, 'particle_systems': systems}, open(f, 'w'), indent=1, default=str)
        out.append({**meta, 'file': os.path.relpath(f, REF), 'category': category(bname, prefab)})
    return out


def category(bname, prefab):
    s = (bname + ' ' + prefab).lower()
    for k, rx in (('skill', r'fightskill|skill|bullet|hit'), ('status', r'status|buff'), ('monster', r'monster|boss'),
                  ('ui', r'prefabs_ui|uieffect'), ('character', r'appearance|character|weapon|wing'),
                  ('map', r'map|scene|partition|home'), ('timeline', r'playables'), ('pet', r'pet')):
        if re.search(rx, s):
            return k
    return 'other'


def init(ref):
    global REF
    REF = ref
    scan.cab = dict(sqlite3.connect(os.path.join(ref, 'index/assets.db')).execute('select cab, bundle from cab'))


def main():
    ref = os.path.abspath(sys.argv[1])
    db = sqlite3.connect(os.path.join(ref, 'index/assets.db'))
    jobs = db.execute('select bundle, hash from bundles where n_particles > 0 order by n_particles desc').fetchall()
    rows = []
    with Pool(max(2, os.cpu_count() - 2), initializer=init, initargs=(ref,)) as pool:
        for i, r in enumerate(pool.imap_unordered(scan, jobs, chunksize=4)):
            rows += r
            if i % 500 == 0:
                print(i, len(rows), flush=True)
    rows.sort(key=lambda r: (r['category'], r['bundle'], r['prefab']))
    cols = ['category', 'bundle', 'prefab', 'systems', 'loop', 'duration_max', 'lifetime_max', 'max_particles_sum',
            'burst_sum', 'rate_sum', 'errors', 'file']
    with open(os.path.join(ref, 'vfx/effects.csv'), 'w') as f:
        f.write(','.join(cols + ['colors', 'textures']) + '\n')
        for r in rows:
            f.write(','.join(str(r[c]) for c in cols) + ',' + ' '.join(r['colors']) + ',' + ' '.join(r['textures'][:8]).replace(',', ' ') + '\n')
    summ = {}
    for c in sorted({r['category'] for r in rows}):
        rs = [r for r in rows if r['category'] == c]
        sysn = sorted(r['systems'] for r in rs)
        life = sorted(r['lifetime_max'] for r in rs if r['lifetime_max'] is not None)
        dur = sorted(r['duration_max'] for r in rs if r['duration_max'] is not None)
        mp = sorted(r['max_particles_sum'] for r in rs)
        med = lambda a: a[len(a) // 2] if a else None
        p90 = lambda a: a[int(len(a) * .9)] if a else None
        summ[c] = {'effects': len(rs), 'systems': sum(sysn), 'systems_median': med(sysn), 'systems_p90': p90(sysn),
                   'lifetime_median': med(life), 'lifetime_p90': p90(life), 'duration_median': med(dur),
                   'max_particles_median': med(mp), 'max_particles_p90': p90(mp),
                   'looping_share': round(sum(r['loop'] for r in rs) / len(rs), 2),
                   'parse_errors': sum(r['errors'] for r in rs)}
    json.dump(summ, open(os.path.join(ref, 'vfx/_summary.json'), 'w'), indent=1)
    print(json.dumps(summ, indent=1))


if __name__ == '__main__':
    main()
