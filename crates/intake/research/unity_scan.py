"""Unity assets -> tables, counts, clips and sample sprites (0 tokens). Parses files; never runs them.
usage: python -I unity_scan.py <extracted dir> <out dir>
writes <out>/tables/<name>.json   rows from TextAssets (JSON/CSV) and MonoBehaviour lists (type trees)
       <out>/luban/<name>.bytes   binary TextAssets (Luban/MessagePack/protobuf candidates) for later steps
       <out>/sprites/<name>.png   up to 120 sample sprites (>= 64 px) for contact sheets
       <out>/clips.json           AnimationClips: name, length (ms), scale keys when readable
       <out>/scan.report.json     the step report Mosim reads (counts, not decoded, coverage, images, clips)
Bundles that are XOR-ed with one byte, or have junk before `UnityFS`, are read too (counted as encrypted).
"""
import csv
import io
import json
import os
import re
import sys

SAMPLES = 120
UI_WORDS = re.compile(r'(panel|window|dialog|popup|pop|view|ui|page|screen|form|wnd)', re.I)
POPUP_WORDS = re.compile(r'(popup|pop|dialog|tips|alert|confirm|reward)', re.I)
SCREEN_WORDS = re.compile(r'(panel|window|view|page|screen|wnd|main|hud|ui$)', re.I)


def safe(name):
    return re.sub(r'[^\w.-]', '_', name)[:120] or 'unnamed'


def rows_of(text):
    s = text.strip()
    if s[:1] in '[{':
        try:
            d = json.loads(s)
        except ValueError:
            return None
        if isinstance(d, dict):
            lists = [v for v in d.values() if isinstance(v, list) and v and isinstance(v[0], dict)]
            d = lists[0] if len(lists) == 1 else None
        return d if isinstance(d, list) and len(d) >= 2 and isinstance(d[0], dict) else None
    lines = s.splitlines()
    if len(lines) >= 3 and lines[0].count(',') >= 1 and lines[1].count(',') == lines[0].count(','):
        return list(csv.DictReader(io.StringIO(s)))
    return None


def unity_bytes(path):
    """(bytes, how) for a Unity file, un-XORed or with leading junk cut; (None, None) if it isn't one."""
    with open(path, 'rb') as fh:
        head = fh.read(4096)
    for magic in (b'UnityFS', b'UnityWeb', b'UnityRaw'):
        if head.startswith(magic):
            return None, 'plain'
        at = head.find(magic)
        if 0 < at < 4096:
            with open(path, 'rb') as fh:
                return fh.read()[at:], 'offset'
    if len(head) > 8:
        key = head[0] ^ ord('U')
        if key and bytes(b ^ key for b in head[:7]) == b'UnityFS':
            with open(path, 'rb') as fh:
                data = fh.read()
            return bytes(b ^ key for b in data), 'xor'
    return None, None


def main():
    import UnityPy

    src, out = sys.argv[1], sys.argv[2]
    tables, luban, sprites, texts = (os.path.join(out, d) for d in ('tables', 'luban', 'sprites', 'textassets'))
    for d in (tables, luban, sprites, texts):
        os.makedirs(d, exist_ok=True)
    used = set()
    counts = {}
    coverage, clips, images, not_decoded = [], [], [], {}
    enc = {'xor': 0, 'offset': 0}
    no_tree = 0

    def count(k, n=1):
        counts[k] = counts.get(k, 0) + n

    def put(d, name, ext, data):
        base = safe(name)
        k, f = 2, base
        while (d, f) in used:
            f, k = '%s_%d' % (base, k), k + 1
        used.add((d, f))
        mode = 'wb' if isinstance(data, bytes) else 'w'
        kw = {} if mode == 'wb' else {'encoding': 'utf-8'}
        p = os.path.join(d, f + ext)
        with open(p, mode, **kw) as fh:
            fh.write(data)
        return f, p

    files = []
    for root, _, names in os.walk(src):
        for f in names:
            files.append(os.path.join(root, f))
    files.sort()
    for path in files:
        low = path.lower()
        if low.endswith(('.so', '.dex', '.png', '.jpg', '.ogg', '.mp3', '.wav', '.json', '.xml', '.txt', '.dll', '.dat', '.bnk', '.wem')):
            continue
        try:
            data, how = unity_bytes(path)
            if how is None and not (low.endswith(('.assets', '.unity3d', '.bundle', '.ab', '.resource')) or 'level' in os.path.basename(low) or os.path.basename(low) in ('globalgamemanagers', 'data.unity3d', 'maindata')):
                continue
            if how in enc:
                enc[how] += 1
            env = UnityPy.load(data) if data is not None else UnityPy.load(path)
        except Exception:
            continue
        for obj in env.objects:
            t = obj.type.name
            try:
                if t == 'TextAsset':
                    count('text_assets')
                    d = obj.read()
                    name = getattr(d, 'm_Name', None) or getattr(d, 'name', 'text')
                    raw = getattr(d, 'm_Script', None) or getattr(d, 'script', b'')
                    if isinstance(raw, str):
                        raw = raw.encode('utf-8', 'surrogateescape')
                    try:
                        text = raw.decode('utf-8')
                    except UnicodeDecodeError:
                        text = None
                    rows = rows_of(text) if text else None
                    if rows:
                        f, _ = put(tables, name, '.json', json.dumps(rows, ensure_ascii=False))
                        coverage.append({'table': f, 'rows': len(rows), 'bytesLeft': 0, 'ok': True})
                    elif raw and (text is None or name.endswith('.g')):
                        # Luban tables (`*.g`): small ones can be valid UTF-8 and are still binary.
                        put(luban, name if name.endswith('.g') else name + '.g', '.bytes', raw)
                        count('binary_tables')
                    elif text:
                        put(texts, name, '.txt', text)
                        count('text_files')
                elif t == 'MonoBehaviour':
                    count('scripts_objects')
                    try:
                        tree = obj.read_typetree()
                    except Exception:
                        no_tree += 1
                        continue
                    name = tree.get('m_Name') or 'mono_%d' % obj.path_id
                    for k, v in tree.items():
                        if isinstance(v, list) and len(v) >= 3 and all(isinstance(x, dict) for x in v[:5]):
                            f, _ = put(tables, '%s_%s' % (name, k), '.json', json.dumps(v, ensure_ascii=False, default=str))
                            coverage.append({'table': f, 'rows': len(v), 'bytesLeft': 0, 'ok': True})
                elif t in ('Sprite', 'Texture2D'):
                    count('sprites' if t == 'Sprite' else 'textures')
                    if len(images) < SAMPLES and (t == 'Sprite' or counts.get('sprites', 0) == 0):
                        d = obj.read()
                        img = d.image
                        if img.width >= 64 and img.height >= 64:
                            name = getattr(d, 'm_Name', None) or getattr(d, 'name', 'sprite')
                            _, p = put(sprites, name, '.png', b'')
                            img.save(p)
                            images.append(p)
                elif t == 'AudioClip':
                    count('audio')
                elif t == 'VideoClip':
                    count('video')
                elif t == 'Font':
                    count('fonts')
                elif t == 'ParticleSystem':
                    count('particle_systems')
                elif t == 'AnimationClip':
                    d = obj.read()
                    name = getattr(d, 'm_Name', None) or getattr(d, 'name', 'clip')
                    length = None
                    mc = getattr(d, 'm_MuscleClip', None)
                    if mc is not None:
                        length = float(getattr(mc, 'm_StopTime', 0) - getattr(mc, 'm_StartTime', 0))
                    curve = None
                    for sc in getattr(d, 'm_ScaleCurves', None) or []:
                        keys = getattr(getattr(sc, 'curve', None), 'm_Curve', None) or []
                        if keys:
                            vals = [round(float(k.value.x), 3) for k in keys]
                            curve = '→'.join(str(v) for v in vals[:6])
                            if length is None:
                                length = float(keys[-1].time)
                            break
                    if UI_WORDS.search(name):
                        count('ui_clips')
                    count('clips')
                    if length:
                        c = {'name': name, 'duration': round(length * 1000, 1), 'cite': 'anim/clips/%s' % name}
                        if curve:
                            c['curve'] = curve
                        clips.append(c)
                elif t == 'GameObject':
                    count('game_objects')
                elif t == 'RectTransform':
                    # A root RectTransform is one UI prefab; its object's name says screen or popup.
                    count('rect_transforms')
                    d = obj.read()
                    father = getattr(d, 'm_Father', None)
                    if father is not None and getattr(father, 'path_id', 0) != 0:
                        continue
                    go = d.m_GameObject.read() if getattr(d, 'm_GameObject', None) else None
                    name = getattr(go, 'm_Name', '') if go else ''
                    count('ui_prefabs')
                    if POPUP_WORDS.search(name):
                        count('popups')
                    elif SCREEN_WORDS.search(name):
                        count('ui_screens')
            except Exception:
                continue
    if enc['xor'] or enc['offset']:
        counts['encrypted_bundles_read'] = enc['xor'] + enc['offset']
    if no_tree:
        not_decoded['monobehaviour'] = {'format': 'monobehaviour', 'files': no_tree, 'why': 'MonoBehaviours without type trees (IL2CPP): their layout comes from the code', 'reader': 'mono_read.py (needs raw/code)'}
    if counts.get('binary_tables'):
        not_decoded['binary-textasset'] = {'format': 'binary-textasset', 'files': counts['binary_tables'], 'why': 'binary tables (Luban, MessagePack, protobuf): decoded by the next steps when the code is readable'}
    report = {
        'counts': counts,
        'handled': ['assets', 'bundle', 'ab', 'unity3d', 'resource'],
        'notDecoded': list(not_decoded.values()),
        'coverage': coverage,
        'images': images,
        'clips': sorted(clips, key=lambda c: 0 if UI_WORDS.search(c['name']) else 1)[:4000],
        'notes': [],
    }
    with open(os.path.join(out, 'clips.json'), 'w', encoding='utf-8') as fh:
        json.dump(clips, fh, ensure_ascii=False)
    with open(os.path.join(out, 'scan.report.json'), 'w', encoding='utf-8') as fh:
        json.dump(report, fh, ensure_ascii=False)
    print('%d tables, %d sprites, %d clips, %d binary tables' % (len(coverage), counts.get('sprites', 0), len(clips), counts.get('binary_tables', 0)))


if __name__ == '__main__':
    main()
