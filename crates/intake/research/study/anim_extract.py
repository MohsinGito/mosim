"""Animation clips and Animator controllers (0 tokens).

usage: ~/.mosim/research-venv/bin/python -I tools/anim_extract.py <REF>
AnimationClip / AnimatorController / AnimatorOverrideController / Animator / Animation are Unity built-in types, read with
UnityPy's type trees for 2022.3. Mecanim clips keep their curves in m_MuscleClip (streamed Hermite keys, dense samples,
constants) bound by m_ClipBindingConstant; the decode follows AssetStudio's AnimationClipConverter. Legacy clips keep
named curves. Binding names are CRC32 hashes: properties are matched against field names harvested from raw/code plus a
list of Unity/UGUI/TMP properties, paths against every relative path under the UI layout trees (ui/*/*/layout.json) and
under every Animator/Animation root found in the scanned bundles. Unmatched hashes stay hashes; nothing is guessed.
Appearance (Spine) clips get a count-only pass.
writes anim/clips/clips.csv, anim/clips/<bundle-short>/<clip>.json, anim/clips/controllers.csv,
       anim/clips/controllers/<bundle-short>/<controller>.json, anim/clips/usage.csv, anim/clips/_summary.json,
       anim/clips/README.md (method, verification, findings)
"""
import sys, os, re, json, csv, zlib, struct, sqlite3, collections, math, statistics
from multiprocessing import Pool

REF = None
OUT = None
F32 = struct.Struct('<f')

# ---------------------------------------------------------------- names

UNITY_PROPS = """
m_LocalPosition m_LocalScale m_LocalRotation localEulerAnglesRaw localEulerAngles localEulerAnglesBaked
m_AnchoredPosition m_SizeDelta m_AnchorMin m_AnchorMax m_Pivot m_AnchoredPosition3D
m_IsActive m_Enabled m_Alpha m_Interactable m_BlocksRaycasts
m_Color m_Sprite m_FillAmount m_FillOrigin m_RaycastTarget m_Material m_Maskable m_Text m_FontSize m_LineSpacing
m_fontColor m_fontColor32 m_fontSize m_characterSpacing m_wordSpacing m_lineSpacing m_text m_fontSharedMaterial
m_faceColor m_outlineColor m_outlineWidth m_margin m_maxVisibleCharacters m_firstVisibleCharacter
m_FlipX m_FlipY m_SortingOrder m_SortingLayer m_Size m_DrawMode m_EffectColor m_EffectDistance
m_Value m_NormalizedPosition m_Spacing m_Padding m_Offset m_Intensity m_Range m_SpotAngle
InitialModule EmissionModule ShapeModule startLifetime startSpeed startSize startColor maxColor minColor scalar
rateOverTime gravityModifier simulationSpeed m_PlayOnAwake
m_Center m_Radius m_Height m_Weight m_Speed m_Volume m_Pitch m_Mute
material _Color _MainTex _TintColor _Alpha _Intensity _Dissolve _DissolveAmount _Progress _Fade _Brightness
_Saturation _Gray _Grey _GrayScale _EmissionColor _Cutoff _Offset _Speed _FlowSpeed _Strength _Amount _Radius _Width
_OutlineColor _OutlineWidth _GlowColor _GlowPower _FaceColor _UnderlayColor _Stencil _ClipRect _Tint _Mask
"""
SUFFIXES = ['', '.x', '.y', '.z', '.w', '.r', '.g', '.b', '.a']
NESTED = ['scalar', 'maxColor.a', 'maxColor.r', 'maxColor.g', 'maxColor.b', 'minColor.a', 'minScalar', 'm_Curve',
          'enabled', 'm_Enabled', 'left', 'right', 'top', 'bottom', 'rgba', 'm_Value']
MODULES = ['InitialModule', 'EmissionModule', 'ShapeModule', 'ColorModule', 'SizeModule', 'VelocityModule',
           'RotationModule', 'NoiseModule', 'UVModule', 'TrailModule', 'ForceModule', 'ColorBySpeedModule']


def build_props():
    tokens = set(UNITY_PROPS.split())
    rx = re.compile(r'\b[A-Za-z_][A-Za-z0-9_]{1,60}\b')
    for root, _, files in os.walk(os.path.join(REF, 'raw/code')):
        if '/console' in root:
            continue
        for f in files:
            if f.endswith('.cs'):
                try:
                    tokens.update(rx.findall(open(os.path.join(root, f), encoding='utf-8', errors='ignore').read()))
                except OSError:
                    pass
    names = {}

    def add(s):
        names.setdefault(zlib.crc32(s.encode()), s)
    for t in tokens:
        for s in SUFFIXES:
            add(t + s)
        if t.startswith('_'):
            for s in SUFFIXES:
                add('material.' + t + s)
    for m in MODULES:
        for t in tokens:
            if t[:1].islower() or t.startswith('m_'):
                for n in [''] + NESTED:
                    add(m + '.' + t + ('.' + n if n else ''))
    for t in ('m_Color', 'm_fontColor', 'm_EffectColor', 'm_faceColor', 'm_outlineColor', 'material._Color'):
        for c in 'rgba':
            add(t + '.' + c)
    return names


def tree_paths(node, out):
    """every path relative to every node of a layout tree"""
    def walk(n, chains):
        name = n.get('name', '')
        new = [c + [name] for c in chains] + [[name]]
        for c in new[:-1]:
            pass
        for c in new:
            out.add('/'.join(c[1:])) if len(c) > 1 else None
        for ch in n.get('children') or []:
            walk(ch, new)
    walk(node, [])


def build_paths():
    paths = set()
    ui = os.path.join(REF, 'ui')
    for b in os.listdir(ui):
        d = os.path.join(ui, b)
        if not os.path.isdir(d):
            continue
        for p in os.listdir(d):
            f = os.path.join(d, p, 'layout.json')
            if os.path.exists(f):
                try:
                    t = json.load(open(f)).get('tree')
                except Exception:
                    continue
                if t:
                    tree_paths(t, paths)
    return paths

# ---------------------------------------------------------------- clip decode


def curve_count(b):
    if b['typeID'] == 4 and not b.get('isPPtrCurve'):
        return {1: 3, 2: 4, 3: 3, 4: 3}.get(b['attribute'], 1)
    return 1


def read_streamed(words):
    data = struct.pack('<%dI' % len(words), *words) if words else b''
    pos, frames = 0, []
    n = len(data)
    while pos < n:
        if pos + 8 > n:
            raise ValueError('truncated frame header at %d/%d' % (pos, n))
        t, k = struct.unpack_from('<fi', data, pos)
        pos += 8
        if k < 0 or pos + k * 20 > n:
            raise ValueError('bad key count %d at %d/%d' % (k, pos, n))
        keys = []
        for _ in range(k):
            idx, c0, c1, c2, c3 = struct.unpack_from('<i4f', data, pos)
            pos += 20
            keys.append((idx, (c0, c1, c2, c3)))
        frames.append((t, keys))
    if pos != n:
        raise ValueError('stream not consumed: %d/%d' % (pos, n))
    return frames


def next_in_slope(prev_t, prev_c, t, value):
    c0, c1, c2, c3 = prev_c
    if c0 == 0 and c1 == 0 and c2 == 0:
        return math.inf
    dx = max(t - prev_t, 0.0001)
    dy = value - c3
    length = 1.0 / (dx * dx)
    d1 = c2 * dx
    d2 = dy + dy + dy - d1 - d1 - c1 / length
    return d2 / dx


def fin(x):
    if x is None or isinstance(x, str):
        return x
    if math.isinf(x):
        return 'inf' if x > 0 else '-inf'
    if math.isnan(x):
        return 'nan'
    return round(x, 5)


def decode_mecanim(t):
    mc = t['m_MuscleClip']
    data = mc['m_Clip']['data']
    sc, dc, cc = data['m_StreamedClip'], data['m_DenseClip'], data['m_ConstantClip']['data']
    ns, nd, nc = sc['curveCount'] + sc.get('discreteCurveCount', 0), dc['m_CurveCount'], len(cc)
    curves = collections.defaultdict(list)
    frames = read_streamed(sc['data'])
    last = {}
    for fi, (ft, keys) in enumerate(frames):
        for idx, c in keys:
            if 0 < fi < len(frames) - 1:
                if idx in last and last[idx][2] > 0:
                    pt, pc, _ = last[idx]
                    ins = next_in_slope(pt, pc, ft, c[3])
                else:
                    ins = 0.0
                curves[idx].append([ft, c[3], ins, c[2]])
            last[idx] = (ft, c, fi)
    for idx in curves:
        if idx < 0 or idx >= ns:
            raise ValueError('streamed index %d out of %d' % (idx, ns))
    if nd:
        arr, fc, sr, bt = dc['m_SampleArray'], dc['m_FrameCount'], dc['m_SampleRate'], dc['m_BeginTime']
        if len(arr) != fc * nd:
            raise ValueError('dense size %d != %d*%d' % (len(arr), fc, nd))
        for i in range(nd):
            ks = []
            for f in range(fc):
                ks.append([bt + f / sr, arr[f * nd + i], None, None])
            for j, k in enumerate(ks):
                if j + 1 < len(ks):
                    s = (ks[j + 1][1] - k[1]) / max(ks[j + 1][0] - k[0], 1e-6)
                    k[3] = s
                    ks[j + 1][2] = s
            curves[ns + i] = ks
    for i, v in enumerate(cc):
        curves[ns + nd + i] = [[mc['m_StartTime'], v, 0.0, 0.0], [mc['m_StopTime'], v, 0.0, 0.0]]
    binds = t['m_ClipBindingConstant']['genericBindings']
    need = sum(curve_count(b) for b in binds)
    dropped = False
    if need != ns + nd + nc:
        if sum(curve_count(b) for b in binds if not b['isPPtrCurve']) == ns + nd + nc:
            dropped = True  # PPtr curves whose targets are missing (null pptrCurveMapping) carry no data
        else:
            raise ValueError('bindings need %d curves, clip has %d+%d+%d' % (need, ns, nd, nc))
    out, ci = [], 0
    for b in binds:
        n = 0 if (dropped and b['isPPtrCurve']) else curve_count(b)
        comps = [curves.get(ci + j, []) for j in range(n)]
        ci += n
        out.append({'path': b['path'], 'attribute': b['attribute'], 'typeID': b['typeID'],
                    'customType': b['customType'], 'pptr': bool(b['isPPtrCurve']), 'int': bool(b.get('isIntCurve')),
                    'script': b['script'], 'curves': comps,
                    'source': ['streamed' if ci - n + j < ns else 'dense' if ci - n + j < ns + nd else 'constant'
                               for j in range(n)]})
    return out, (ns, nd, nc), len(frames)


TRANSFORM_ATTR = {1: ('m_LocalPosition', 'xyz'), 2: ('m_LocalRotation', 'xyzw'), 3: ('m_LocalScale', 'xyz'),
                  4: ('localEulerAnglesRaw', 'xyz')}


def decode_legacy(t):
    out = []
    for key, name, comps in (('m_PositionCurves', 'm_LocalPosition', 'xyz'), ('m_ScaleCurves', 'm_LocalScale', 'xyz'),
                             ('m_EulerCurves', 'localEulerAnglesRaw', 'xyz'), ('m_RotationCurves', 'm_LocalRotation', 'xyzw')):
        for c in t.get(key) or []:
            ks = c['curve']['m_Curve']
            cv = []
            for ax in comps:
                cv.append([[k['time'], k['value'][ax], k['inSlope'][ax], k['outSlope'][ax]] for k in ks])
            out.append({'path_name': c['path'], 'attr_name': name, 'typeID': 4, 'curves': cv, 'source': ['legacy'] * len(comps)})
    for c in t.get('m_FloatCurves') or []:
        ks = c['curve']['m_Curve']
        out.append({'path_name': c['path'], 'attr_name': c['attribute'], 'typeID': c['classID'],
                    'script': c['script'],
                    'curves': [[[k['time'], k['value'], k['inSlope'], k['outSlope']] for k in ks]], 'source': ['legacy']})
    for c in t.get('m_PPtrCurves') or []:
        out.append({'path_name': c['path'], 'attr_name': c['attribute'], 'typeID': c['classID'], 'pptr': True,
                    'curves': [[[k['time'], None, None, None] for k in c['curve']]], 'source': ['legacy']})
    return out

# ---------------------------------------------------------------- worker


def ptr(o, p):
    fid, pid = p['m_FileID'], p['m_PathID']
    if pid == 0:
        return None
    if fid == 0:
        cab = o.assets_file.name
    else:
        try:
            cab = os.path.basename(o.assets_file.externals[fid - 1].path)
        except Exception:
            return None
    return (cab.lower(), pid)


def scan(args):
    bname, h, appearance = args
    import UnityPy
    res = {'bundle': bname, 'clips': [], 'controllers': [], 'overrides': [], 'animators': [], 'animations': [],
           'paths': [], 'appearance': [], 'err': None}
    try:
        env = UnityPy.load(os.path.join(REF, 'raw/extracted/assets/yoo/DefaultPackage', h + '.bundle'))
    except Exception as e:
        res['err'] = 'load: %s' % e
        return res
    objs = list(env.objects)
    tf, go_name, go_comps = {}, {}, collections.defaultdict(list)
    anim_roots = []
    for o in objs:
        tn = o.type.name
        try:
            if tn == 'AnimationClip':
                t = o.read_typetree()
                mc = t['m_MuscleClip']
                ev = [[fin(e['time']), e['functionName'], e['data'], e.get('intParameter', 0), fin(e.get('floatParameter', 0))]
                      for e in t.get('m_Events') or []]
                rec = {'path_id': o.path_id, 'cab': o.assets_file.name.lower(), 'name': t['m_Name'],
                       'legacy': t['m_Legacy'], 'sample_rate': t['m_SampleRate'], 'wrap': t['m_WrapMode'],
                       'start': mc['m_StartTime'], 'stop': mc['m_StopTime'], 'loop': bool(mc['m_LoopTime']),
                       'events': ev}
                if appearance:
                    d = mc['m_Clip']['data']
                    res['appearance'].append({'name': t['m_Name'], 'length': mc['m_StopTime'] - mc['m_StartTime'],
                                              'curves': d['m_StreamedClip']['curveCount'] + d['m_DenseClip']['m_CurveCount'] + len(d['m_ConstantClip']['data']),
                                              'bindings': len(t['m_ClipBindingConstant']['genericBindings']),
                                              'events': len(ev), 'legacy_curves': sum(len(t.get(k) or []) for k in ('m_FloatCurves', 'm_PositionCurves', 'm_ScaleCurves', 'm_EulerCurves', 'm_RotationCurves', 'm_PPtrCurves'))})
                    continue
                try:
                    if t['m_Legacy']:
                        rec['bindings'] = decode_legacy(t)
                        rec['counts'] = None
                        rec['status'] = 'ok-legacy'
                        rec['stop'] = max([k[0] for b in rec['bindings'] for c in b['curves'] for k in c] or [0])
                        rec['start'] = 0.0
                        rec['loop'] = t['m_WrapMode'] in (2, 4)
                    else:
                        rec['bindings'], rec['counts'], rec['frames'] = decode_mecanim(t)
                        rec['status'] = 'ok'
                    rec['pptr_map'] = [ptr(o, p) for p in t['m_ClipBindingConstant']['pptrCurveMapping']]
                    for b in rec['bindings']:
                        if isinstance(b.get('script'), dict):
                            b['script'] = ptr(o, b['script'])
                except Exception as e:
                    rec['status'] = 'fail: %s' % e
                    rec['bindings'] = []
                res['clips'].append(rec)
            elif tn == 'AnimatorController' and not appearance:
                t = o.read_typetree()
                tos = t['m_TOS']
                if isinstance(tos, dict):
                    tos = list(tos.items())
                tosd = {int(k): v for k, v in tos}
                res['controllers'].append({'path_id': o.path_id, 'cab': o.assets_file.name.lower(), 'name': t['m_Name'],
                                           'controller': t['m_Controller'], 'tos': tosd,
                                           'clips': [ptr(o, p) for p in t['m_AnimationClips']]})
            elif tn == 'AnimatorOverrideController' and not appearance:
                t = o.read_typetree()
                res['overrides'].append({'path_id': o.path_id, 'cab': o.assets_file.name.lower(), 'name': t['m_Name'],
                                         'controller': ptr(o, t['m_Controller']),
                                         'clips': [[ptr(o, c['m_OriginalClip']), ptr(o, c['m_OverrideClip'])] for c in t['m_Clips']]})
            elif tn in ('Transform', 'RectTransform'):
                t = o.read_typetree()
                tf[o.path_id] = (t['m_GameObject']['m_PathID'], [c['m_PathID'] for c in t['m_Children']])
            elif tn == 'GameObject':
                t = o.read_typetree()
                go_name[o.path_id] = t['m_Name']
                for c in t['m_Component']:
                    go_comps[o.path_id].append(c['component']['m_PathID'])
            elif tn == 'Animator' and not appearance:
                t = o.read_typetree()
                anim_roots.append(t['m_GameObject']['m_PathID'])
                res['animators'].append({'go': t['m_GameObject']['m_PathID'], 'controller': ptr(o, t['m_Controller'])})
            elif tn == 'Animation' and not appearance:
                t = o.read_typetree()
                anim_roots.append(t['m_GameObject']['m_PathID'])
                res['animations'].append({'go': t['m_GameObject']['m_PathID'], 'default': ptr(o, t['m_Animation']),
                                          'clips': [ptr(o, c) for c in t['m_Animations']],
                                          'play_auto': t.get('m_PlayAutomatically')})
        except Exception as e:
            res.setdefault('obj_errors', []).append('%s %s: %s' % (tn, o.path_id, e))
    # paths under each animator root; prefab name for usage
    go_tf = {}
    for tid, (g, ch) in tf.items():
        go_tf[g] = tid
    parent = {}
    for tid, (g, ch) in tf.items():
        for c in ch:
            parent[c] = tid

    def full(tid):
        names = []
        while tid in tf:
            names.append(go_name.get(tf[tid][0], '?'))
            tid = parent.get(tid)
        return list(reversed(names))
    paths = set()
    for g in set(anim_roots):
        root = go_tf.get(g)
        if root is None:
            continue
        stack = [(root, '')]
        while stack:
            tid, p = stack.pop()
            if p:
                paths.add(p)
            if p.count('/') > 14:
                continue
            for c in tf.get(tid, (0, []))[1]:
                if c in tf:
                    nm = go_name.get(tf[c][0], '?')
                    stack.append((c, p + '/' + nm if p else nm))
    res['paths'] = sorted(paths)
    for lst in (res['animators'], res['animations']):
        for a in lst:
            tid = go_tf.get(a['go'])
            a['node'] = '/'.join(full(tid)) if tid else go_name.get(a['go'], '?')
    return res

# ---------------------------------------------------------------- analysis helpers


def seg_ease(k0, k1):
    t0, v0, _, o0 = k0[:4]
    t1, v1, i1, _ = k1[:4]
    if isinstance(o0, str) or isinstance(i1, str) or o0 is None or i1 is None:
        return 'step' if (isinstance(i1, str) or isinstance(o0, str)) else 'sampled'
    dt = t1 - t0
    if dt <= 0:
        return 'instant'
    s = (v1 - v0) / dt
    if abs(v1 - v0) < 1e-6:
        return 'hold' if abs(o0) < 1e-4 and abs(i1) < 1e-4 else 'wobble'
    r0, r1 = o0 / s, i1 / s
    if abs(r0 - 1) < 0.15 and abs(r1 - 1) < 0.15:
        return 'linear'
    if r0 > 1.15 and r1 < 0.85:
        return 'ease-out'
    if r0 < 0.85 and r1 > 1.15:
        return 'ease-in'
    if r0 < 0.85 and r1 < 0.85:
        return 'ease-in-out'
    return 'other'


def short(b):
    s = b[:-7] if b.endswith('.bundle') else b
    return s.replace('defaultpackage_assets_', '').replace('defaultpackage_', '')


def safe(n):
    return re.sub(r'[^\w\-\.]+', '_', n)[:120] or '_'


CATS = [('reddot', r'reddot|red_dot|hongdian|dot_'), ('popup-show', r'(show|open|appear|_in$|enter|popup)'),
        ('popup-hide', r'(hide|close|disappear|_out$|exit)'), ('reward', r'award|reward|receive|getitem|gain|claim'),
        ('levelup', r'levelup|level_up|lvup|upgrade|uplevel'), ('unlock', r'unlock'),
        ('gacha', r'gacha|draw|lottery|summon|card'), ('result', r'result|victory|win|lose|fail|settle'),
        ('power', r'power|fight_?value|combat'), ('button', r'click|press|btn|button|toggle|tab'),
        ('loop', r'loop|idle|breath|float|twinkle|shine|flash|rotate|pulse')]


def category(name):
    n = name.lower()
    for c, rx in CATS:
        if re.search(rx, n):
            return c
    return 'other'

# ---------------------------------------------------------------- main


def main():
    global REF, OUT
    REF = os.path.abspath(sys.argv[1])
    OUT = os.path.join(REF, 'anim/clips')
    os.makedirs(OUT, exist_ok=True)
    db = sqlite3.connect(os.path.join(REF, 'index/assets.db'))
    hashes = dict(db.execute('select bundle, hash from bundles'))
    cab2b = {c.lower(): b for c, b in db.execute('select cab, bundle from cab')}
    mscript = {(c.lower(), p): n for c, p, n in db.execute("select cab, path_id, name from assets where type='MonoScript'")}
    target = set(b for (b,) in db.execute(
        "select distinct bundle from assets where type in ('AnimationClip','AnimatorController','AnimatorOverrideController')"))
    users = set(b for (b,) in db.execute(
        "select bundle from bundles where types like '%\"Animator\"%' or types like '%\"Animation\"%'"))
    jobs = sorted(target | users)
    limit = int(os.environ.get('LIMIT', '0'))
    if limit:
        jobs = jobs[:limit]
    print('bundles', len(jobs), file=sys.stderr)
    print('harvesting names', file=sys.stderr)
    props = build_props()
    ui_paths = build_paths()
    results = []
    with Pool(int(os.environ.get('PROCS', '12')), initializer=_init, initargs=(REF,)) as pool:
        for i, r in enumerate(pool.imap_unordered(scan, [(b, hashes[b], 'appearanceassets' in b) for b in jobs if b in hashes], chunksize=4)):
            results.append(r)
            if i % 250 == 0:
                print(i, file=sys.stderr)
    all_paths = set(ui_paths)
    for r in results:
        all_paths.update(r['paths'])
    pathd = {}
    for p in all_paths:
        pathd.setdefault(zlib.crc32(p.encode()), p)
    pathd[0] = ''
    # clip index
    clip_by_ref = {}
    for r in results:
        for c in r['clips']:
            clip_by_ref[(c['cab'], c['path_id'])] = (r['bundle'], c)
    # usage: animator -> controller -> clips ; override ; animation
    ctrl_by_ref = {}
    for r in results:
        for c in r['controllers']:
            ctrl_by_ref[(c['cab'], c['path_id'])] = (r['bundle'], c)
    ovr_by_ref = {}
    for r in results:
        for c in r['overrides']:
            ovr_by_ref[(c['cab'], c['path_id'])] = (r['bundle'], c)
    ctrl_users = collections.Counter()
    clip_users = collections.Counter()
    clip_user_bundles = collections.defaultdict(set)
    usage_rows = []
    for r in results:
        for a in r['animators']:
            ref = a['controller']
            if not ref:
                continue
            clips = []
            if ref in ctrl_by_ref:
                ctrl_users[ref] += 1
                clips = ctrl_by_ref[ref][1]['clips']
                kind = 'controller'
            elif ref in ovr_by_ref:
                o = ovr_by_ref[ref][1]
                ctrl_users[o['controller']] += 1
                base = ctrl_by_ref.get(o['controller'], (None, {'clips': []}))[1]['clips']
                rep = {a_: b_ for a_, b_ in o['clips']}
                clips = [rep.get(c) or c for c in base]
                kind = 'override'
            else:
                kind = 'unresolved'
            name = ctrl_by_ref.get(ref, ovr_by_ref.get(ref, (None, {'name': '?'})))[1]['name']
            usage_rows.append([r['bundle'], a['node'], 'Animator', kind, name, len(clips)])
            for c in set(x for x in clips if x):
                clip_users[c] += 1
                clip_user_bundles[c].add(r['bundle'])
        for a in r['animations']:
            clips = set(x for x in a['clips'] + [a['default']] if x)
            usage_rows.append([r['bundle'], a['node'], 'Animation', 'legacy', '', len(clips)])
            for c in clips:
                clip_users[c] += 1
                clip_user_bundles[c].add(r['bundle'])
    # write clips
    rows, stats = [], collections.Counter()
    seen = collections.defaultdict(set)
    bind_total = bind_path = bind_attr = 0
    summary_clips = []
    for r in sorted(results, key=lambda x: x['bundle']):
        for c in r['clips']:
            stats['clips'] += 1
            stats[c['status'].split(':')[0]] += 1
            props_named, nres_p, nres_a = [], 0, 0
            bjson = []
            for b in c['bindings']:
                if 'path_name' in b:
                    pn, an = b['path_name'], b['attr_name']
                    p_ok = a_ok = True
                else:
                    p_ok = b['path'] in pathd
                    pn = pathd.get(b['path'], '#%d' % b['path'])
                    if b['typeID'] == 4 and b['attribute'] in TRANSFORM_ATTR and not b['pptr']:
                        an = TRANSFORM_ATTR[b['attribute']][0]
                        a_ok = True
                    else:
                        a_ok = b['attribute'] in props
                        an = props.get(b['attribute'], '#%d' % b['attribute'])
                bind_total += 1
                bind_path += p_ok
                bind_attr += a_ok
                nres_p += p_ok
                nres_a += a_ok
                comp = None
                if b['typeID'] == 114 and b.get('script'):
                    comp = mscript.get(tuple(b['script']))
                    if comp:
                        comp = comp.split('||')[-1]
                axes = TRANSFORM_ATTR.get(b.get('attribute'), (None, 'xyzw'))[1] if b['typeID'] == 4 and len(b['curves']) > 1 else None
                curves = []
                for j, ks in enumerate(b['curves']):
                    curves.append({'axis': axes[j] if axes else None, 'source': b['source'][j] if j < len(b['source']) else None,
                                   'keys': [[fin(k[0]), fin(k[1]), fin(k[2]), fin(k[3])] for k in ks]})
                bjson.append({'path': pn, 'property': an, 'class_id': b['typeID'], 'script': comp,
                              'pptr': b.get('pptr', False), 'curves': curves})
                props_named.append(an.split('.')[0] if not an.startswith('#') else '#')
            nb = len(c['bindings'])
            length = c['stop'] - c['start']
            ref = (c['cab'], c['path_id'])
            users_n = clip_users.get(ref, 0)
            sub = short(r['bundle'])
            fn = safe(c['name'])
            if fn in seen[sub]:
                fn = fn + '_' + str(c['path_id'])
            seen[sub].add(fn)
            rel = os.path.join(sub, fn + '.json')
            os.makedirs(os.path.join(OUT, sub), exist_ok=True)
            json.dump({'bundle': r['bundle'], 'clip': c['name'], 'path_id': c['path_id'], 'legacy': c['legacy'],
                       'length_s': fin(length), 'sample_rate': c['sample_rate'], 'loop': c['loop'], 'status': c['status'],
                       'events': c['events'], 'used_by': users_n, 'bindings': bjson},
                      open(os.path.join(OUT, rel), 'w'), ensure_ascii=False, indent=1)
            pr = sorted(set(props_named))
            rows.append([r['bundle'], c['name'], fin(length), c['sample_rate'], int(c['loop']), sum(len(b['curves']) for b in c['bindings']),
                         ' '.join(pr), round(100 * (nres_p + nres_a) / (2 * nb), 1) if nb else '',
                         ' '.join('%s@%s' % (e[1], e[0]) for e in c['events']), users_n, c['status'], rel])
            summary_clips.append({'bundle': r['bundle'], 'clip': c['name'], 'len': length, 'loop': c['loop'],
                                  'bindings': bjson, 'users': users_n, 'nbund': len(clip_user_bundles.get(ref, ())),
                                  'rel': rel, 'events': c['events'], 'status': c['status']})
    with open(os.path.join(OUT, 'clips.csv'), 'w', newline='') as f:
        w = csv.writer(f)
        w.writerow(['bundle', 'clip', 'length_s', 'sample_rate', 'loop', 'n_curves', 'properties', 'resolved_pct', 'events',
                    'used_by', 'status', 'json'])
        w.writerows(rows)
    # controllers
    crow = []
    for r in sorted(results, key=lambda x: x['bundle']):
        for c in r['controllers']:
            j = controller_json(c, clip_by_ref)
            j['bundle'] = r['bundle']
            j['used_by'] = ctrl_users.get((c['cab'], c['path_id']), 0)
            sub = os.path.join('controllers', short(r['bundle']))
            os.makedirs(os.path.join(OUT, sub), exist_ok=True)
            rel = os.path.join(sub, safe(c['name']) + '_' + str(c['path_id']) + '.json')
            json.dump(j, open(os.path.join(OUT, rel), 'w'), ensure_ascii=False, indent=1)
            stats['controllers'] += 1
            crow.append([r['bundle'], c['name'], j['used_by'], len(j['parameters']), sum(len(l['states']) for l in j['layers']),
                         ' | '.join(' '.join(s['name'] for s in l['states']) for l in j['layers']),
                         ' '.join(p['name'] + ':' + p['type'] for p in j['parameters']), rel])
            stats['controller_states'] += sum(len(l['states']) for l in j['layers'])
    with open(os.path.join(OUT, 'controllers.csv'), 'w', newline='') as f:
        w = csv.writer(f)
        w.writerow(['bundle', 'controller', 'used_by_animators', 'n_params', 'n_states', 'states', 'parameters', 'json'])
        w.writerows(crow)
    with open(os.path.join(OUT, 'usage.csv'), 'w', newline='') as f:
        w = csv.writer(f)
        w.writerow(['bundle', 'node', 'component', 'kind', 'controller', 'n_clips'])
        w.writerows(usage_rows)
    # appearance
    app = [a for r in results for a in r['appearance']]
    stats['appearance_clips'] = len(app)
    stats['appearance_with_curves'] = sum(1 for a in app if a['curves'] or a['legacy_curves'])
    stats['appearance_with_events'] = sum(1 for a in app if a['events'])
    stats['appearance_bindings_max'] = max([a['bindings'] for a in app] or [0])
    stats['bindings'] = bind_total
    stats['bindings_path_named'] = bind_path
    stats['bindings_prop_named'] = bind_attr
    stats['animators'] = sum(len(r['animators']) for r in results)
    stats['animation_components'] = sum(len(r['animations']) for r in results)
    stats['bundle_errors'] = sum(1 for r in results if r['err'])
    stats['object_errors'] = sum(len(r.get('obj_errors', [])) for r in results)
    errs = [e for r in results for e in r.get('obj_errors', [])][:50]
    fails = [(r['bundle'], c['name'], c['status']) for r in results for c in r['clips'] if c['status'].startswith('fail')][:50]
    json.dump({'stats': stats, 'object_errors': errs, 'clip_fails': fails,
               'appearance_sample': app[:20]}, open(os.path.join(OUT, '_summary.json'), 'w'), indent=1, default=str)
    findings = analyse(summary_clips, ctrl_by_ref, ctrl_users, results, clip_by_ref)
    json.dump(findings, open(os.path.join(OUT, '_findings.json'), 'w'), indent=1, default=str, ensure_ascii=False)
    print(json.dumps(stats, default=str))


def _init(ref):
    global REF
    REF = ref


PTYPES = {1: 'float', 3: 'int', 4: 'bool', 9: 'trigger'}
CMODES = {1: 'if', 2: 'ifnot', 3: 'greater', 4: 'less', 5: 'exittime', 6: 'equals', 7: 'notequal'}


def controller_json(c, clip_by_ref):
    tos = c['tos']
    nm = lambda h: tos.get(h, '#%d' % h)
    ctl = c['controller']
    clipnames = []
    for ref in c['clips']:
        x = clip_by_ref.get(ref)
        clipnames.append(x[1]['name'] if x else ('?' if ref else None))
    params = []
    vals = ctl['m_Values']['data']['m_ValueArray']
    for v in vals:
        params.append({'name': nm(v['m_ID']), 'type': PTYPES.get(v['m_Type'], str(v['m_Type']))})
    layers = []
    for L in ctl['m_LayerArray']:
        L = L['data']
        sm = ctl['m_StateMachineArray'][L['m_StateMachineIndex']]['data']
        states = []
        for s in sm['m_StateConstantArray']:
            s = s['data']
            motions = []
            for bt in s['m_BlendTreeConstantArray']:
                for n in bt['data']['m_NodeArray']:
                    n = n['data']
                    cid = n['m_ClipID']
                    if cid != 4294967295 and cid < len(clipnames):
                        motions.append(clipnames[cid])
            states.append({'name': nm(s['m_NameID']), 'speed': s['m_Speed'], 'loop': s['m_Loop'], 'motions': motions,
                           'transitions': [trans(t['data'], sm, nm) for t in s['m_TransitionConstantArray']]})
        layers.append({'name': nm(L['m_Binding']), 'default_weight': L['m_DefaultWeight'], 'default_state': sm.get('m_DefaultState'),
                       'states': states, 'any_state': [trans(t['data'], sm, nm) for t in sm['m_AnyStateTransitionConstantArray']]})
    for L in layers:
        for s in L['states']:
            for t in s['transitions']:
                d = t['to']
                t['to'] = L['states'][d]['name'] if isinstance(d, int) and d < len(L['states']) else ('exit' if isinstance(d, int) else d)
        for t in L['any_state']:
            d = t['to']
            t['to'] = L['states'][d]['name'] if isinstance(d, int) and d < len(L['states']) else d
        ds = L['default_state']
        L['default_state'] = L['states'][ds]['name'] if isinstance(ds, int) and ds < len(L['states']) else ds
    return {'controller': c['name'], 'parameters': params, 'layers': layers, 'clips': clipnames}


def trans(t, sm, nm):
    return {'to': t['m_DestinationState'], 'duration': fin(t['m_TransitionDuration']), 'offset': fin(t['m_TransitionOffset']),
            'has_exit_time': t['m_HasExitTime'], 'exit_time': fin(t['m_ExitTime']), 'fixed': t['m_HasFixedDuration'],
            'conditions': [{'mode': CMODES.get(x['data']['m_ConditionMode'], x['data']['m_ConditionMode']),
                            'param': nm(x['data']['m_EventID']), 'threshold': fin(x['data']['m_EventThreshold'])}
                           for x in t['m_ConditionConstantArray']]}

# ---------------------------------------------------------------- findings


def num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def curve_profile(keys):
    ks = [k for k in keys if num(k[0]) and num(k[1])]
    if len(ks) < 2:
        return None
    vals = [k[1] for k in ks]
    v0, v1 = vals[0], vals[-1]
    peak = max(vals) if v1 >= v0 else min(vals)
    ti = vals.index(peak)
    eases = [seg_ease(ks[i], ks[i + 1]) for i in range(len(ks) - 1)]
    return {'from': round(v0, 3), 'to': round(v1, 3), 'peak': round(peak, 3), 'peak_t': round(ks[ti][0], 3),
            'end_t': round(ks[-1][0], 3), 'start_t': round(ks[0][0], 3), 'n': len(ks), 'eases': eases,
            'times': [round(k[0], 3) for k in ks], 'values': [round(k[1], 3) for k in ks]}


def analyse(clips, ctrl_by_ref, ctrl_users, results, clip_by_ref):
    ui = [c for c in clips if c['status'].startswith('ok')]
    out = {}
    bycat = collections.defaultdict(list)
    for c in ui:
        bycat[category(c['clip'])].append(c)
    out['categories'] = {k: {'n': len(v), 'len_median': round(statistics.median([c['len'] for c in v]), 3),
                             'len_p25': round(sorted(c['len'] for c in v)[len(v) // 4], 3),
                             'len_p75': round(sorted(c['len'] for c in v)[3 * len(v) // 4], 3),
                             'loop_share': round(sum(c['loop'] for c in v) / len(v), 2)} for k, v in bycat.items()}
    # property usage
    pc = collections.Counter()
    for c in ui:
        for b in c['bindings']:
            pc[b['property'].split('.')[0]] += 1
    out['properties'] = pc.most_common(40)
    # scale overshoot in show clips
    over, alpha_in, alpha_out, eases = [], [], [], collections.Counter()
    for c in ui:
        cat = category(c['clip'])
        for b in c['bindings']:
            p = b['property']
            for cv in b['curves']:
                pr = curve_profile(cv['keys'])
                if not pr:
                    continue
                for e in pr['eases']:
                    eases[(p.split('.')[0], e)] += 1
                if p == 'm_LocalScale' and cv['axis'] in ('x', None) and pr['from'] < pr['to'] and pr['peak'] > pr['to'] * 1.01 and cat in ('popup-show', 'reward', 'unlock', 'levelup', 'gacha', 'result', 'other', 'button', 'power'):
                    over.append({'clip': c['clip'], 'bundle': c['bundle'], 'from': pr['from'], 'peak': pr['peak'], 'peak_t': pr['peak_t'],
                                 'to': pr['to'], 'end_t': pr['end_t'], 'start_t': pr['start_t'], 'eases': pr['eases'], 'rel': c['rel']})
                if p in ('m_Alpha', 'm_Color.a', 'm_fontColor.a') and pr['n'] >= 2 and pr['end_t'] > pr['start_t']:
                    d = pr['end_t'] - pr['start_t']
                    if pr['from'] <= 0.05 and pr['to'] >= 0.95:
                        alpha_in.append(d)
                    elif pr['from'] >= 0.95 and pr['to'] <= 0.05:
                        alpha_out.append(d)
    out['scale_overshoot'] = {'n': len(over),
                              'from_median': statistics.median([o['from'] for o in over]) if over else None,
                              'peak_median': statistics.median([o['peak'] for o in over]) if over else None,
                              'peak_t_median': statistics.median([o['peak_t'] - o['start_t'] for o in over]) if over else None,
                              'end_t_median': statistics.median([o['end_t'] - o['start_t'] for o in over]) if over else None,
                              'peak_hist': collections.Counter(round(o['peak'], 2) for o in over).most_common(10),
                              'samples': over[:40]}
    out['alpha'] = {'fade_in_n': len(alpha_in), 'fade_in_median': statistics.median(alpha_in) if alpha_in else None,
                    'fade_in_hist': collections.Counter(round(x, 2) for x in alpha_in).most_common(8),
                    'fade_out_n': len(alpha_out), 'fade_out_median': statistics.median(alpha_out) if alpha_out else None,
                    'fade_out_hist': collections.Counter(round(x, 2) for x in alpha_out).most_common(8)}
    out['eases'] = [[k[0], k[1], v] for k, v in eases.most_common(60)]
    loops = [c for c in ui if c['loop']]
    out['loops'] = {'n': len(loops), 'period_hist': collections.Counter(round(c['len'], 2) for c in loops).most_common(15),
                    'period_median': statistics.median([c['len'] for c in loops]) if loops else None}
    out['events'] = collections.Counter(e[1] for c in ui for e in c['events']).most_common(40)
    out['top_used'] = [{'clip': c['clip'], 'bundle': c['bundle'], 'users': c['users'], 'bundles': c['nbund'], 'len': round(c['len'], 3),
                        'loop': c['loop'], 'props': sorted(set(b['property'] for b in c['bindings']))[:12], 'rel': c['rel']}
                       for c in sorted(ui, key=lambda x: -x['users'])[:60]]
    # controllers: state-name patterns
    pat = collections.Counter()
    for (b, c) in ctrl_by_ref.values():
        j = controller_json(c, clip_by_ref)
        pat[' > '.join(sorted(s['name'] for l in j['layers'] for s in l['states']))] += 1
    out['controller_patterns'] = pat.most_common(30)
    out['top_controllers'] = sorted([(ctrl_users.get(k, 0), v[1]['name'], v[0]) for k, v in ctrl_by_ref.items()], reverse=True)[:40]
    # theme clips
    themes = {}
    for key in ('levelup', 'unlock', 'reward', 'gacha', 'result', 'power', 'reddot', 'button', 'popup-show', 'popup-hide'):
        v = sorted(bycat.get(key, []), key=lambda x: -x['users'])[:15]
        themes[key] = [{'clip': c['clip'], 'bundle': short(c['bundle']), 'len': round(c['len'], 3), 'loop': c['loop'], 'users': c['users'],
                        'props': sorted(set(b['property'] for b in c['bindings']))[:10], 'rel': c['rel']} for c in v]
    out['themes'] = themes
    return out


if __name__ == '__main__':
    main()
