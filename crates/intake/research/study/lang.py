"""English text for the decoded tables.

The game's text files (Config/Binary/Language/<lang>/text.g.bytes) are: u32 count, count x (u64 XXH64(utf8 key), i32 offset),
then the texts (u16 length + utf8) from 4 + count*12. Keys are built in code from templates like $"item_{id}_name".
This tries every template from the code against every id and enum name found in the tables, and every string cell
that might itself be a key, then adds <suffix>_en columns to the table each template belongs to.

usage: python -I lang.py <text.g.bytes> <code dir>... --tables <decoded json dir> --out <dir>
writes <out>/_text_en.json ([{key, text}]) and rewrites the decoded tables with *_en columns
"""
import json
import os
import re
import struct
import sys

import xxhash


def load_text(path):
    b = open(path, 'rb').read()
    n = struct.unpack_from('<I', b, 0)[0]
    start = 4 + n * 12
    out = {}
    for i in range(n):
        h, off = struct.unpack_from('<Qi', b, 4 + i * 12)
        p = start + off
        ln = struct.unpack_from('<H', b, p)[0]
        out[h] = b[p + 2:p + 2 + ln].decode('utf-8', 'replace')
    return out


def templates(code_dirs):
    seen = set()
    rx = re.compile(r'\$"([a-z][a-z0-9_]*)\{([A-Za-z0-9_.]+)\}([a-z0-9_]*)"')
    for d in code_dirs:
        for dp, _, fs in os.walk(d):
            for f in fs:
                if f.endswith('.cs'):
                    for m in rx.finditer(open(os.path.join(dp, f), encoding='utf-8', errors='replace').read()):
                        seen.add((m.group(1), m.group(3)))
    return sorted(seen)


def main():
    a = sys.argv[1:]
    tdir = a[a.index('--tables') + 1]
    out = a[a.index('--out') + 1]
    text_path, code_dirs = a[0], [x for x in a[1:a.index('--tables')]]
    text = load_text(text_path)
    tpls = templates(code_dirs)
    tables = {f[:-5]: json.load(open(os.path.join(tdir, f), encoding='utf-8')) for f in os.listdir(tdir) if f.endswith('.json') and not f.startswith('_')}

    ids, strings = set(range(0, 2001)), set()

    def walk(v):
        if isinstance(v, bool):
            return
        if isinstance(v, int):
            if 0 <= v < 10 ** 9:
                ids.add(v)
        elif isinstance(v, str):
            if len(v) < 80:
                strings.add(v)
        elif isinstance(v, dict):
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    for rows in tables.values():
        walk(rows)
    cands = [str(i) for i in ids] + sorted(strings)
    h = xxhash.xxh64_intdigest
    found = {}
    for s in strings:  # cells that are keys themselves (ui_*_text, ...)
        k = h(s.encode())
        if k in text:
            found[s] = text[k]
    hits = {}
    for pre, suf in tpls:
        n = 0
        for c in cands:
            key = pre + c + suf
            k = h(key.encode())
            if k in text:
                found[key] = text[k]
                n += 1
        hits[(pre, suf)] = n
    os.makedirs(out, exist_ok=True)
    json.dump([{'key': k, 'text': v} for k, v in sorted(found.items())], open(os.path.join(out, '_text_en.json'), 'w', encoding='utf-8'), ensure_ascii=False)

    # *_en columns: template prefix "<table>_" + row id (first int field) + suffix
    added = {}
    for name, rows in tables.items():
        if not isinstance(rows, list) or not rows or not isinstance(rows[0], dict):
            continue
        idf = next((k for k, v in rows[0].items() if k != '__type' and isinstance(v, int) and not isinstance(v, bool)), None)
        if idf is None:
            continue
        mine = [(p, s) for p, s in tpls if p.rstrip('_') == name or p == name + '_name_' or p == name + '_desc_']
        cols = set()
        for r in rows:
            for p, s in mine:
                key = '%s%s%s' % (p, r.get(idf), s)
                if key in found:
                    col = ((s.strip('_') or p[len(name):].strip('_') or 'text') + '_en')
                    r[col] = found[key]
                    cols.add(col)
            # cells holding keys (e.g. ScoreRuleText) get an _en twin
            for k2, v in list(r.items()):
                if isinstance(v, str) and v in found and not k2.endswith('_en'):
                    r[k2 + '_en'] = found[v]
                    cols.add(k2 + '_en')
        if cols:
            json.dump(rows, open(os.path.join(tdir, name + '.json'), 'w', encoding='utf-8'), ensure_ascii=False)
            added[name] = sorted(cols)
    print('text entries %d, keys resolved %d (%.0f%%), templates %d, tables given English %d' % (len(text), len(found), 100 * len(found) / len(text), len(tpls), len(added)))
    for k in ('item', 'equip', 'pet', 'npc', 'skill', 'monster', 'gacha', 'shop_goods'):
        print('  %-12s %s' % (k, added.get(k)))


if __name__ == '__main__':
    main()
