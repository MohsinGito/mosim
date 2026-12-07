"""Audio index: Wwise packages, banks, events and their names (0 tokens).

usage: ~/.mosim/research-venv/bin/python -I tools/audio_index.py <REF>
Sources (parsed, never played):
  raw/extracted/assets/yoo/WwiseBnk/PackageManifest_WwiseBnk_*.bytes   YooAsset manifest: .pck name -> file hash
  .../EventBankMapping.bytes (wwisebnk_assets_wwisedata_android_eventbankmapping_bytes)  bank names + event id -> banks
  each .pck (AKPK): sound bank LUT -> banks (BKHD id, DIDX media, HIRC objects); streamed .wem LUT
Event names are FNV-1 32 hashes of the lower-cased name (Wwise ShortID). Names are recovered by hashing candidate strings
from tables.db, decompiled code and UI prefab strings; unmatched ids stay ids (never guessed).
writes audio/index.json, audio/events.csv, audio/banks.csv, audio/README.md
"""
import sys, os, re, json, struct, sqlite3, glob, collections

HIRC = {1: 'State', 2: 'Sound', 3: 'Action', 4: 'Event', 5: 'RandomSeq', 6: 'Switch', 7: 'ActorMixer', 8: 'Bus',
        9: 'Layer', 10: 'MusicSegment', 11: 'MusicTrack', 12: 'MusicSwitch', 13: 'MusicRandomSeq', 14: 'Attenuation',
        15: 'DialogueEvent', 16: 'FxShareSet', 17: 'FxCustom', 18: 'AuxBus', 19: 'LFO', 20: 'Envelope',
        21: 'AudioDevice', 22: 'TimeMod'}


def fnv(name):
    h = 2166136261
    for c in name.lower().encode():
        h = (h * 16777619) & 0xffffffff
        h ^= c
    return h


def manifest(wdir):
    m = glob.glob(os.path.join(wdir, 'PackageManifest_WwiseBnk_*.bytes'))[0]
    b = open(m, 'rb').read()
    out = {}
    for mm in re.finditer(rb'([a-z0-9_]+\.(?:rawfile|bundle)) ?\x00([0-9a-f]{32})', b):
        out[mm.group(1).decode()] = mm.group(2).decode()
    return out


def event_bank_map(path):
    b = open(path, 'rb').read()
    p = 1; n = struct.unpack_from('<I', b, p)[0]; p += 4
    banks = []
    for _ in range(n):
        assert b[p] == 2, p
        p += 1; tag, ln = struct.unpack_from('<iI', b, p); p += 8
        banks.append(b[p:p + ln].decode()); p += ln
        p += 1  # flag
    ne = struct.unpack_from('<I', b, p)[0]; p += 4
    ev = {}
    for _ in range(ne):
        eid, c = struct.unpack_from('<II', b, p); p += 8
        idx = list(struct.unpack_from('<%dH' % c, b, p)); p += 2 * c
        ev[eid] = [banks[i] for i in idx if i < len(banks)]
    return banks, ev


def parse_bank(b, off, size):
    out = {'media': 0, 'media_bytes': 0, 'hirc': collections.Counter(), 'events': [], 'id': None, 'names': []}
    p, end = off, off + size
    while p + 8 <= end:
        tag = b[p:p + 4]; ln = struct.unpack_from('<I', b, p + 4)[0]; d = p + 8
        if tag == b'BKHD':
            out['version'], out['id'] = struct.unpack_from('<II', b, d)
        elif tag == b'DIDX':
            out['media'] = ln // 12
            out['media_bytes'] = sum(struct.unpack_from('<I', b, d + 12 * i + 8)[0] for i in range(ln // 12))
        elif tag == b'HIRC':
            cnt = struct.unpack_from('<I', b, d)[0]; q = d + 4
            for _ in range(cnt):
                t = b[q]; sz = struct.unpack_from('<I', b, q + 1)[0]; oid = struct.unpack_from('<I', b, q + 5)[0]
                out['hirc'][HIRC.get(t, t)] += 1
                if t == 4:
                    out['events'].append(oid)
                q += 5 + sz
        elif tag == b'STID':
            q = d + 8
            cnt = struct.unpack_from('<I', b, d + 4)[0]
            for _ in range(cnt):
                bid = struct.unpack_from('<I', b, q)[0]; l = b[q + 4]
                out['names'].append((bid, b[q + 5:q + 5 + l].decode('latin1'))); q += 5 + l
        p = d + ln
    out['hirc'] = dict(out['hirc'])
    return out


def parse_pck(path):
    b = open(path, 'rb').read()
    if b[:4] != b'AKPK':
        return None
    hsize, ver, lang_sz, bank_sz, stm_sz = struct.unpack_from('<IIIII', b, 4)
    p = 28 if ver == 1 else 24
    ext_sz = struct.unpack_from('<I', b, 24)[0] if ver == 1 else 0
    langs = {}
    lp = p; nl = struct.unpack_from('<I', b, lp)[0]
    for i in range(nl):
        o, lid = struct.unpack_from('<II', b, lp + 4 + 8 * i)
        s = b[lp + o:lp + o + 64]
        if b'\x00' in s:
            s = s[:s.index(b'\x00')]
        langs[lid] = s.decode('latin1')
    p += lang_sz
    banks = []
    nb = struct.unpack_from('<I', b, p)[0]
    for i in range(nb):
        bid, blk, fsz, start, lid = struct.unpack_from('<IIIII', b, p + 4 + 20 * i)
        info = parse_bank(b, start * blk, fsz)
        info.update({'lut_id': bid, 'bytes': fsz, 'lang': langs.get(lid, lid)})
        banks.append(info)
    p += bank_sz
    ns = struct.unpack_from('<I', b, p)[0] if stm_sz else 0
    stm_bytes = 0
    for i in range(ns):
        _, blk, fsz, start, lid = struct.unpack_from('<QIIII', b, p + 4 + 24 * i)
        stm_bytes += fsz
    return {'langs': list(langs.values()), 'banks': banks, 'streamed': ns, 'streamed_bytes': stm_bytes}


def candidates(ref):
    """Identifier-like strings from tables, code and UI prefabs."""
    c = set()
    rx = re.compile(r'^[A-Za-z][A-Za-z0-9_]{2,80}$')
    db = sqlite3.connect(os.path.join(ref, 'index/tables.db'))
    for (t,) in db.execute("select name from sqlite_master where type='table'"):
        if t in ('text_en', 'columns', '_tables', '_meta') or t.startswith('x_'):
            continue
        cols = [r[1] for r in db.execute('pragma table_info("%s")' % t)]
        sc = [x for x in cols if re.search(r'(?i)(sound|audio|bgm|event|voice|sfx|music|wwise|ak|me$|key)', x)]
        for col in sc:
            for (v,) in db.execute('select distinct "%s" from "%s"' % (col, t)):
                if isinstance(v, str):
                    for s in re.findall(r'[A-Za-z][A-Za-z0-9_]{2,80}', v):
                        c.add(s)
    lit = re.compile(r'"([A-Za-z][A-Za-z0-9_]{2,80})"')
    for root, _, files in os.walk(os.path.join(ref, 'raw/code')):
        for f in files:
            if f.endswith('.cs'):
                try:
                    c.update(lit.findall(open(os.path.join(root, f), encoding='utf-8', errors='ignore').read()))
                except Exception:
                    pass
    # strings inside UI prefab components (ButtonSound / UIClickSound / AnimationSoundPlayer hold event names)
    for s in glob.glob(os.path.join(ref, 'raw/unity/mono/*.json')):
        pass
    # templates: Map_<id>_Play etc. from bgm_event_key, and common verbs around every known stem
    stems = set()
    for x in list(c):
        m = re.match(r'^(?:Play|Stop|Pause|Resume)_(.+)$', x)
        if m:
            stems.add(m.group(1))
    for s in stems:
        for v in ('Play', 'Stop', 'Pause', 'Resume'):
            c.add('%s_%s' % (v, s))
    return {s for s in c if rx.match(s)}


def prefab_strings(ref):
    """Short ASCII strings found in UI/effect prefab MonoBehaviours (sound components), via raw bytes."""
    import UnityPy
    out = set()
    db = sqlite3.connect(os.path.join(ref, 'index/assets.db'))
    rows = db.execute("select hash from bundles where kind in ('prefabs_ui','prefabs_playables','animation_ui') "
                      "or bundle like '%wwise%'").fetchall()
    rx = re.compile(rb'[\x03-\x50]\x00\x00\x00([A-Za-z][A-Za-z0-9_]{2,80})')
    base = os.path.join(ref, 'raw/extracted/assets/yoo/DefaultPackage')
    for (h,) in rows:
        try:
            env = UnityPy.load(os.path.join(base, h + '.bundle'))
        except Exception:
            continue
        for o in env.objects:
            if o.type.name == 'MonoBehaviour':
                try:
                    raw = o.get_raw_data()
                except Exception:
                    continue
                for m in rx.finditer(raw):
                    out.add(m.group(1).decode())
    return out


GROUPS = [('music', r'(?i)bgm|music|_me_|^me_|stinger|theme'), ('voice', r'(?i)voice|vo_|dialog|chapter|prologue'),
          ('ui', r'(?i)^ui|_ui_|click|button|popup|panel|tab|reward|gacha|levelup|level_up|unlock|coin|purchase'),
          ('combat', r'(?i)skill|battle|fight|hit|attack|cast|monster|boss|dmg|damage|buff|crit|die'),
          ('ambience', r'(?i)bgs|amb|env|weather|wind|rain|water'),
          ('world', r'(?i)map|home|npc|footstep|step|pet|walk|jump|open|chest')]


def group_of(name, banks):
    s = name + ' ' + ' '.join(banks)
    for g, rx in GROUPS:
        if re.search(rx, name):
            return g
    for g, rx in GROUPS:
        if re.search(rx, ' '.join(banks)):
            return g
    return 'other'


def main():
    ref = os.path.abspath(sys.argv[1])
    wdir = os.path.join(ref, 'raw/extracted/assets/yoo/WwiseBnk')
    man = manifest(wdir)
    mp = man['wwisebnk_assets_wwisedata_android_eventbankmapping_bytes.rawfile']
    bank_names, ev2bank = event_bank_map(os.path.join(wdir, mp + '.rawfile'))
    bank_by_hash = {fnv(n): n for n in bank_names}
    pcks = {}
    for name, h in sorted(man.items()):
        if not name.endswith('_pck.rawfile'):
            continue
        path = os.path.join(wdir, h + '.rawfile')
        if not os.path.exists(path):
            continue
        info = parse_pck(path)
        if info:
            short = name.replace('wwisebnk_assets_wwisedata_android_', '').replace('_pck.rawfile', '')
            for bk in info['banks']:
                bk['name'] = bank_by_hash.get(bk['lut_id'], bank_by_hash.get(bk.get('id'), ''))
            pcks[short] = {'file': os.path.relpath(path, ref), 'bytes': os.path.getsize(path), **info}
    cand = candidates(ref)
    cand |= prefab_strings(ref)
    wo = os.path.join(ref, 'audio/wwise_objects.json')   # names from the Wwise ScriptableObjects, when a study made them
    if os.path.exists(wo):
        cand |= {r['name'] for r in json.load(open(wo)) if r.get('name')}
    by_hash = {}
    for s in cand:
        by_hash.setdefault(fnv(s), s)
    all_ids = set(ev2bank)
    for info in pcks.values():
        for bk in info['banks']:
            all_ids.update(bk['events'])
    # expansion: vary the numeric groups of names that matched; keep only exact hash hits (no guessing)
    for _ in range(4):
        hit = {by_hash[e] for e in all_ids if e in by_hash}
        new = 0
        for name in hit:
            parts = re.split(r'(\d+)', name)
            idx = [i for i in range(1, len(parts), 2)]
            for i in idx[-3:]:
                w = len(parts[i]) if parts[i].startswith('0') else 1
                for n in range(0, 121):
                    q = parts[:]; q[i] = str(n).zfill(w); c = ''.join(q); h = fnv(c)
                    if h in all_ids and h not in by_hash:
                        by_hash[h] = c; new += 1
        if not new:
            break
    events = {}
    for pk, info in pcks.items():
        for bk in info['banks']:
            for e in bk['events']:
                events.setdefault(e, {'id': e, 'banks': set(), 'pck': set()})
                events[e]['banks'].add(bk['name'] or str(bk['lut_id'])); events[e]['pck'].add(pk)
    for e, banks in ev2bank.items():
        events.setdefault(e, {'id': e, 'banks': set(), 'pck': set()})
        events[e]['banks'].update(banks)
    rows = []
    for e, v in events.items():
        name = by_hash.get(e, '')
        banks = sorted(v['banks'])
        rows.append({'id': e, 'name': name, 'banks': banks, 'pck': sorted(v['pck']), 'group': group_of(name, banks)})
    rows.sort(key=lambda r: (r['group'], r['name'] or '~', r['id']))
    od = os.path.join(ref, 'audio'); os.makedirs(od, exist_ok=True)
    with open(os.path.join(od, 'events.csv'), 'w') as f:
        f.write('id,name,group,banks,pck\n')
        for r in rows:
            f.write('%d,%s,%s,%s,%s\n' % (r['id'], r['name'], r['group'], ';'.join(r['banks']), ';'.join(r['pck'])))
    with open(os.path.join(od, 'banks.csv'), 'w') as f:
        f.write('pck,bank,bank_id,lang,bytes,media,media_bytes,events,sounds,music_tracks,music_segments,file\n')
        for pk, info in pcks.items():
            for bk in info['banks']:
                h = bk['hirc']
                f.write('%s,%s,%s,%s,%d,%d,%d,%d,%d,%d,%d,%s\n' % (pk, bk['name'], bk['lut_id'], bk['lang'], bk['bytes'],
                        bk['media'], bk['media_bytes'], len(bk['events']), h.get('Sound', 0), h.get('MusicTrack', 0),
                        h.get('MusicSegment', 0), info['file']))
    summary = {'banks_in_mapping': len(bank_names), 'events_in_mapping': len(ev2bank), 'events_total': len(rows),
               'events_named': sum(1 for r in rows if r['name']), 'candidates': len(cand),
               'pcks': {k: {kk: vv for kk, vv in v.items() if kk != 'banks'} | {'banks': [b['name'] or b['lut_id'] for b in v['banks']]}
                        for k, v in pcks.items()},
               'by_group': dict(collections.Counter(r['group'] for r in rows)),
               'named_by_group': dict(collections.Counter(r['group'] for r in rows if r['name']))}
    json.dump(summary, open(os.path.join(od, 'index.json'), 'w'), indent=1, default=list)
    print(json.dumps({k: v for k, v in summary.items() if k != 'pcks'}))


if __name__ == '__main__':
    main()
