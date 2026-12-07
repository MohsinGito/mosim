"""Unity 2D animated characters -> Spine 4.0 JSON, atlas and images (0 tokens).

usage: ~/.mosim/research-venv/bin/python -I unity2d_spine.py --out <dir> [--unity <version>] [--only <word>] <bundle or folder>...
       (or `mosim ref unity2d --out <dir> <path>...`)
Use it when a Unity game animates its characters with Unity's own tools instead of Spine: sprites on a Transform tree
moved by AnimationClips (bones), flipbooks that swap a SpriteRenderer's sprite frame by frame, parts switched on and
off, tints. Every GameObject with an Animator whose tree holds SpriteRenderers becomes `<out>/<name>/<name>.json` +
`<name>.atlas` + `images/`, the folder shape Mosim's rig and the Characters -> Demos packer read.
What it carries: each Transform under the Animator as a bone (2D: x, y, rotation about z, scale x, y), each
SpriteRenderer as a slot (draw order from sorting layer, sorting order, then the tree) with one region per sprite it
can show, and per clip of the Animator's controller: bone moves, sprite swaps and on/off (attachment keys) and colour.
Curves are sampled at 30 per second and kept as straight keys where they bend. What it leaves out, and says so:
particles, meshes, 3D turns, nested Animators (effects) and Spine skeletons inside the prefab.
All bundles given load together, so sprites and clips in other bundles of the game are found; pass the bundles a
character depends on with it. A bundle with its Unity version stripped needs `--unity` (the app's
globalgamemanagers names it).
For study only: the reference's rigs are learned from; nothing from here goes into our game.
"""
import collections
import json
import math
import os
import re
import sys
import zlib

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from anim_extract import decode_legacy, decode_mecanim  # noqa: E402

FPS = 30.0
PAGE = 4096
PAD = 2
SPRITE_RENDERER, GAME_OBJECT, TRANSFORM = 212, 1, 4


def crc(s):
    return zlib.crc32(s.encode("utf-8")) & 0xFFFFFFFF


# Mecanim binds a SpriteRenderer's sprite swap with attribute 0; legacy clips name it.
A_SPRITE, A_ACTIVE, A_ENABLED = crc("m_Sprite"), crc("m_IsActive"), crc("m_Enabled")
A_COLOR = {crc("m_Color." + c): c for c in "rgba"}


def num(x):
    return round(float(x), 3)


def safe(n):
    return re.sub(r'[\\/:*?"<>|]+', "_", n).strip() or "rig"


# ---------------------------------------------------------------- curves


def hermite(k0, k1, t):
    t0, v0, _, o0 = k0
    t1, v1, i1, _ = k1
    dt = t1 - t0
    if dt <= 0:
        return v1
    if o0 is None or i1 is None or math.isinf(o0) or math.isinf(i1):
        return v0  # stepped
    s = (t - t0) / dt
    s2, s3 = s * s, s * s * s
    return (2 * s3 - 3 * s2 + 1) * v0 + (s3 - 2 * s2 + s) * o0 * dt + (-2 * s3 + 3 * s2) * v1 + (s3 - s2) * i1 * dt


def at(keys, t):
    """A decoded curve's value at t (keys: [time, value, in slope, out slope])."""
    if not keys:
        return None
    if t <= keys[0][0]:
        return keys[0][1]
    for a, b in zip(keys, keys[1:]):
        if t <= b[0]:
            return hermite(a, b, t)
    return keys[-1][1]


def step_at(keys, t):
    """A held value at t; before the first key, the first key's (Unity samples it from the start)."""
    v = keys[0][1] if keys else None
    for k in keys:
        if k[0] <= t + 1e-6:
            v = k[1]
        else:
            break
    return v


def times(length):
    n = max(1, int(round(length * FPS)))
    return [min(length, i / FPS) for i in range(n + 1)]


def thin(keys, fields, tol):
    """Drop keys a straight line between their neighbours already gives."""
    if len(keys) <= 2:
        return keys
    out = [keys[0]]
    for i in range(1, len(keys) - 1):
        a, b, c = out[-1], keys[i], keys[i + 1]
        span = c["time"] - a["time"]
        f = (b["time"] - a["time"]) / span if span else 0
        if any(abs(a.get(k, 0) + (c.get(k, 0) - a.get(k, 0)) * f - b.get(k, 0)) > tol for k in fields):
            out.append(b)
    out.append(keys[-1])
    if all(all(abs(k.get(f, 0) - out[0].get(f, 0)) <= tol for f in fields) for k in out):
        return [dict(out[0], time=0)]
    return out


def quat_z(x, y, z, w):
    return math.degrees(math.atan2(2 * (w * z + x * y), 1 - 2 * (y * y + z * z)))


def unwrap(vals):
    out = []
    for v in vals:
        if out:
            while v - out[-1] > 180:
                v -= 360
            while v - out[-1] < -180:
                v += 360
        out.append(v)
    return out


# ---------------------------------------------------------------- the scene


class Scene:
    def __init__(self, env):
        self.obj = {}
        self.tf, self.go, self.comps, self.parent = {}, {}, collections.defaultdict(list), {}
        self.go_tf = {}
        self.renderers, self.animators, self.clips, self.ctrls, self.overrides = {}, [], {}, {}, {}
        self.sprites, self.skipped = {}, collections.Counter()
        for o in env.objects:
            key = (o.assets_file.name.lower(), o.path_id)
            self.obj[key] = o
            tn = o.type.name
            if tn not in ("Transform", "RectTransform", "GameObject", "SpriteRenderer", "Animator",
                          "AnimationClip", "AnimatorController", "AnimatorOverrideController", "ParticleSystem",
                          "MeshRenderer", "SkinnedMeshRenderer"):
                continue
            try:
                t = o.read_typetree()
            except Exception:
                self.skipped["unreadable " + tn] += 1
                continue
            if tn in ("Transform", "RectTransform"):
                self.tf[key] = t
                self.go_tf[self.ref(o, t["m_GameObject"])] = key
                for c in t["m_Children"]:
                    self.parent[self.ref(o, c)] = key
            elif tn == "GameObject":
                self.go[key] = t
            elif tn == "SpriteRenderer":
                self.renderers[self.ref(o, t["m_GameObject"])] = (key, t)
            elif tn == "Animator":
                self.animators.append((self.ref(o, t["m_GameObject"]), self.ref(o, t["m_Controller"])))
            elif tn == "AnimationClip":
                self.clips[key] = t
            elif tn == "AnimatorController":
                self.ctrls[key] = [self.ref(o, c) for c in t["m_AnimationClips"]]
            elif tn == "AnimatorOverrideController":
                self.overrides[key] = (self.ref(o, t["m_Controller"]),
                                       {self.ref(o, c["m_OriginalClip"]): self.ref(o, c["m_OverrideClip"]) for c in t["m_Clips"]})
            else:
                self.comps[self.ref(o, t["m_GameObject"])].append(tn)

    def ref(self, o, p):
        fid, pid = p["m_FileID"], p["m_PathID"]
        if pid == 0:
            return None
        if fid == 0:
            return (o.assets_file.name.lower(), pid)
        try:
            return (os.path.basename(o.assets_file.externals[fid - 1].path).lower(), pid)
        except Exception:
            return None

    def children(self, tkey):
        o = self.obj[tkey]
        return [k for k in (self.ref(o, c) for c in self.tf[tkey]["m_Children"]) if k in self.tf]

    def go_of(self, tkey):
        return self.ref(self.obj[tkey], self.tf[tkey]["m_GameObject"])

    def name(self, tkey):
        g = self.go.get(self.go_of(tkey))
        return g["m_Name"] if g else "?"

    def clips_of(self, ctrl):
        if ctrl in self.ctrls:
            return self.ctrls[ctrl]
        if ctrl in self.overrides:
            base, swap = self.overrides[ctrl]
            return [swap.get(c) or c for c in self.clips_of(base)]
        return []

    def sprite(self, key):
        """(name, PIL image, pivot x, pivot y, pixels per unit) of a Sprite, or None."""
        if key in self.sprites:
            return self.sprites[key]
        out = None
        o = self.obj.get(key)
        if o is not None and o.type.name == "Sprite":
            try:
                s = o.read()
                img = s.image
                if img is not None and img.width > 0 and img.height > 0:
                    out = (s.m_Name, img, s.m_Pivot.x, s.m_Pivot.y, s.m_PixelsToUnits or 100.0)
            except Exception:
                self.skipped["unreadable sprite"] += 1
        self.sprites[key] = out
        return out


# ---------------------------------------------------------------- one character


def rig(scene, root_go, ctrl):
    root = scene.go_tf.get(root_go)
    if root is None:
        return None
    nodes, order = [], 0  # (tkey, path, parent bone, depth-first index)
    nested = set(g for g, _ in scene.animators if g != root_go)
    left = collections.Counter()

    def walk(tkey, path, parent):
        nonlocal order
        g = scene.go_of(tkey)
        if path and g in nested:
            left["nested Animator (effects)"] += 1
            return
        for c in scene.comps.get(g, []):
            left[{"ParticleSystem": "particles", "MeshRenderer": "meshes (Spine skeletons inside)",
                  "SkinnedMeshRenderer": "skinned meshes"}[c]] += 1
        nodes.append((tkey, path, parent, order))
        order += 1
        for c in scene.children(tkey):
            nm = scene.name(c)
            walk(c, path + "/" + nm if path else nm, tkey)

    walk(root, "", None)
    by_path = {p: n for n in nodes for p in [n[1]]}
    hashes = {crc(p): p for p in by_path}
    rends = [(n, scene.renderers[scene.go_of(n[0])][1]) for n in nodes if scene.go_of(n[0]) in scene.renderers]
    if not rends:
        return None

    # clips, decoded
    clips = []
    for ck in scene.clips_of(ctrl):
        t = scene.clips.get(ck)
        if t is None or any(c[0] == t["m_Name"] for c in clips):
            continue
        o = scene.obj[ck]
        try:
            if t["m_Legacy"]:
                binds = decode_legacy(t)
                for b in binds:
                    b["path"], b["attribute"] = crc(b["path_name"]), b["attr_name"]
                length = max([k[0] for b in binds for c in b["curves"] for k in c] or [0])
            else:
                binds, _, _ = decode_mecanim(t)
                length = t["m_MuscleClip"]["m_StopTime"] - t["m_MuscleClip"]["m_StartTime"]
            pmap = [scene.ref(o, p) for p in t["m_ClipBindingConstant"]["pptrCurveMapping"]]
            clips.append((t["m_Name"], binds, max(length, 1 / FPS), pmap))
        except Exception as e:
            left["clip %s: %s" % (t["m_Name"], e)] += 1

    # sprites each renderer can show
    shows = collections.defaultdict(list)
    for n, r in rends:
        shows[n[1]].append(scene.ref(scene.obj[scene.renderers[scene.go_of(n[0])][0]], r["m_Sprite"]))
    for _, binds, _, pmap in clips:
        for b in binds:
            if b.get("pptr") and b["typeID"] == SPRITE_RENDERER and b["attribute"] in (0, A_SPRITE) and b["path"] in hashes:
                for k in b["curves"][0] if b["curves"] else []:
                    i = int(round(k[1])) if k[1] is not None else -1
                    if 0 <= i < len(pmap):
                        shows[hashes[b["path"]]].append(pmap[i])
    ppus = collections.Counter()
    regions = {}  # sprite key -> region name
    images = {}
    for p, keys in shows.items():
        for k in keys:
            s = scene.sprite(k) if k else None
            if s and k not in regions:
                nm, base, i = s[0], s[0], 1
                while nm in images:
                    i += 1
                    nm = "%s_%d" % (base, i)
                regions[k], images[nm] = nm, s
                ppus[s[4]] += 1
    if not images:
        return None
    ppu = ppus.most_common(1)[0][0]

    # bones
    bones, setup, names = [], {}, {}
    for tkey, path, parent, _ in nodes:
        t = scene.tf[tkey]
        nm = scene.name(tkey) if path else "root"
        base, i = nm, 1
        while nm in names.values():
            i += 1
            nm = "%s_%d" % (base, i)
        names[path] = nm
        q, p, s = t["m_LocalRotation"], t["m_LocalPosition"], t["m_LocalScale"]
        if abs(q["x"]) > 0.02 or abs(q["y"]) > 0.02:
            left["3D turns (kept about z)"] += 1
        b = {"name": nm}
        if parent is not None:
            b["parent"] = names[next(n[1] for n in nodes if n[0] == parent)]
            b.update(x=num(p["x"] * ppu), y=num(p["y"] * ppu), rotation=num(quat_z(q["x"], q["y"], q["z"], q["w"])),
                     scaleX=num(s["x"]), scaleY=num(s["y"]))
        for k in ("x", "y", "rotation"):
            if b.get(k) == 0:
                b.pop(k)
        for k in ("scaleX", "scaleY"):
            if b.get(k) == 1:
                b.pop(k)
        setup[path] = (b.get("x", 0), b.get("y", 0), b.get("rotation", 0), b.get("scaleX", 1), b.get("scaleY", 1))
        bones.append(b)

    # slots, in draw order
    rends.sort(key=lambda nr: (nr[1].get("m_SortingLayer", 0), nr[1].get("m_SortingOrder", 0), nr[0][3]))
    slots, skin, slot_of = [], {}, {}
    for n, r in rends:
        path = n[1]
        sk = scene.ref(scene.obj[scene.renderers[scene.go_of(n[0])][0]], r["m_Sprite"])
        start = regions.get(sk)
        go = scene.go.get(scene.go_of(n[0]))
        on = bool(r.get("m_Enabled", 1)) and bool(go.get("m_IsActive", 1) if go else 1)
        slot = {"name": names[path], "bone": names[path]}
        c = r.get("m_Color") or {}
        rgba = "".join("%02x" % max(0, min(255, round(c.get(k, 1) * 255))) for k in "rgba")
        if rgba != "ffffffff":
            slot["color"] = rgba
        if start and on:
            slot["attachment"] = start
        slots.append(slot)
        slot_of[path] = slot
        atts = {}
        flip = (-1 if r.get("m_FlipX") else 1, -1 if r.get("m_FlipY") else 1)
        for k in dict.fromkeys(shows[path]):
            if k not in regions:
                continue
            nm, img, px, py, sppu = images[regions[k]]
            f = ppu / sppu
            w, h = img.width * f, img.height * f
            a = {"x": num((0.5 - px) * w * flip[0]), "y": num((0.5 - py) * h * flip[1]), "width": img.width,
                 "height": img.height}
            if f != 1:
                a["scaleX"] = a["scaleY"] = num(f)
            if flip[0] < 0:
                a["scaleX"] = num(-a.get("scaleX", 1))
            if flip[1] < 0:
                a["scaleY"] = num(-a.get("scaleY", 1))
            atts[regions[k]] = a
        skin[names[path]] = atts
    # a GameObject switched off hides every slot under it
    under = collections.defaultdict(list)
    for p in slot_of:
        parts = p.split("/") if p else []
        for i in range(len(parts) + 1):
            under["/".join(parts[:i])].append(p)

    # moves
    anims = {}
    for cname, binds, length, pmap in clips:
        ts = times(length)
        tr = collections.defaultdict(dict)  # path -> {pos, rot, euler, scale}: curves
        sprite_keys, active, enabled, color = {}, {}, {}, collections.defaultdict(dict)
        for b in binds:
            path = hashes.get(b["path"])
            if path is None or not b["curves"]:
                continue
            if b["typeID"] == TRANSFORM and not b.get("pptr"):
                kind = {1: "pos", 2: "rot", 3: "scale", 4: "euler"}.get(b["attribute"]) or {
                    "m_LocalPosition": "pos", "m_LocalRotation": "rot", "m_LocalScale": "scale",
                    "localEulerAnglesRaw": "euler"}.get(b["attribute"])
                if kind:
                    tr[path][kind] = b["curves"]
            elif b["typeID"] == SPRITE_RENDERER and b.get("pptr") and b["attribute"] in (0, A_SPRITE):
                sprite_keys[path] = [(k[0], pmap[int(round(k[1]))] if k[1] is not None and 0 <= int(round(k[1])) < len(pmap) else None)
                                     for k in b["curves"][0]]
            elif b["typeID"] == SPRITE_RENDERER and b["attribute"] in A_COLOR:
                color[path][A_COLOR[b["attribute"]]] = b["curves"][0]
            elif b["typeID"] == SPRITE_RENDERER and b["attribute"] == A_ENABLED:
                enabled[path] = b["curves"][0]
            elif b["typeID"] == GAME_OBJECT and b["attribute"] == A_ACTIVE:
                active[path] = b["curves"][0]
        a = {}
        bt = {}
        for path, cv in tr.items():
            if path not in names:
                continue
            x0, y0, r0, sx0, sy0 = setup[path]
            tl = {}
            if "pos" in cv and len(cv["pos"]) >= 2:
                keys = [{"time": t, "x": (at(cv["pos"][0], t) or 0) * ppu - x0, "y": (at(cv["pos"][1], t) or 0) * ppu - y0} for t in ts]
                tl["translate"] = thin(keys, ("x", "y"), 0.05)
            rot = None
            if "rot" in cv and len(cv["rot"]) == 4:
                rot = unwrap([quat_z(*[at(cv["rot"][i], t) or (1 if i == 3 else 0) for i in range(4)]) for t in ts])
            elif "euler" in cv and len(cv["euler"]) == 3:
                rot = unwrap([at(cv["euler"][2], t) or 0 for t in ts])
            if rot:
                tl["rotate"] = thin([{"time": t, "value": v - r0} for t, v in zip(ts, rot)], ("value",), 0.05)
            if "scale" in cv and len(cv["scale"]) >= 2:
                keys = [{"time": t, "x": (at(cv["scale"][0], t) if cv["scale"][0] else sx0) / (sx0 or 1),
                         "y": (at(cv["scale"][1], t) if cv["scale"][1] else sy0) / (sy0 or 1)} for t in ts]
                tl["scale"] = thin(keys, ("x", "y"), 0.002)
            for k, keys in list(tl.items()):
                for key in keys:
                    for f in ("x", "y", "value"):
                        if f in key:
                            key[f] = num(key[f])
                    key["time"] = num(key["time"])
                    if key.get("x") == (1 if k == "scale" else 0) and k != "rotate":
                        key.pop("x")
                    if key.get("y") == (1 if k == "scale" else 0) and k != "rotate":
                        key.pop("y")
                    if key.get("value") == 0:
                        key.pop("value")
                    if key["time"] == 0:
                        key.pop("time")
                if len(keys) == 1 and len(keys[0]) == 0:
                    del tl[k]
            if tl:
                bt[names[path]] = tl
        if bt:
            a["bones"] = bt
        st = {}
        for path, slot in slot_of.items():
            ups = [p for p in active if path == p or path.startswith(p + "/") or p == ""]
            if not (path in sprite_keys or path in enabled or ups or path in color):
                continue
            entry = {}
            if path in sprite_keys or path in enabled or ups:
                cuts = sorted({0.0} | {k[0] for k in sprite_keys.get(path, [])} | {k[0] for k in enabled.get(path, [])}
                              | {k[0] for p in ups for k in active[p]})
                keys, last = [], object()
                for t in cuts:
                    if t > length + 1e-6:
                        continue
                    if path in sprite_keys:
                        sk = sprite_keys[path][0][1] if sprite_keys[path] else None
                        for kt, kk in sprite_keys[path]:
                            if kt <= t + 1e-6:
                                sk = kk
                        name = regions.get(sk)
                    else:
                        name = slot.get("attachment") or next(iter(skin[slot["name"]]), None)
                    on = all((step_at(active[p], t) or 0) > 0.5 for p in ups)
                    if path in enabled:
                        on = on and (step_at(enabled[path], t) or 0) > 0.5
                    v = name if on else None
                    if v != last:
                        k = {"name": v}
                        if t:
                            k["time"] = num(t)
                        keys.append(k)
                        last = v
                if keys and not (len(keys) == 1 and keys[0]["name"] == slot.get("attachment")):
                    entry["attachment"] = keys
            if path in color:
                c0 = slot.get("color", "ffffffff")
                base = [int(c0[i:i + 2], 16) / 255 for i in (0, 2, 4, 6)]
                keys, last = [], None
                for t in ts:
                    v = "".join("%02x" % max(0, min(255, round((at(color[path][ch], t) if ch in color[path] else base[i]) * 255)))
                                for i, ch in enumerate("rgba"))
                    if v != last:
                        k = {"color": v}
                        if t:
                            k["time"] = num(t)
                        keys.append(k)
                        last = v
                if len(keys) > 1 or keys[0]["color"] != c0:
                    entry["rgba"] = keys
            if entry:
                st[slot["name"]] = entry
        if st:
            a["slots"] = st
        anims[cname] = a

    return {"bones": bones, "slots": slots, "skin": skin, "anims": anims, "images": images, "ppu": ppu,
            "left": left}


# ---------------------------------------------------------------- atlas


def pack(images):
    """Shelf-packs region images into pages: [(size, [(name, x, y, img)])]."""
    items = sorted(images.items(), key=lambda kv: (-kv[1][1].height, kv[0]))
    pages, cur, x, y, row, w = [], [], 0, 0, 0, 0
    for nm, s in items:
        img = s[1]
        if img.width + PAD > PAGE or img.height + PAD > PAGE:
            img = img.resize((min(img.width, PAGE - PAD), min(img.height, PAGE - PAD)))
        if x + img.width + PAD > PAGE:
            x, y, row = 0, y + row, 0
        if y + img.height + PAD > PAGE:
            pages.append(((w, y + row), cur))
            cur, x, y, row, w = [], 0, 0, 0, 0
        cur.append((nm, x, y, img))
        x += img.width + PAD
        row = max(row, img.height + PAD)
        w = max(w, x)
    if cur:
        pages.append(((w, y + row), cur))
    return pages


def write(out, name, r):
    from PIL import Image
    d = os.path.join(out, name)
    os.makedirs(os.path.join(d, "images"), exist_ok=True)
    atlas = []
    for i, ((pw, ph), items) in enumerate(pack(r["images"])):
        page = "%s%s.png" % (name, "" if i == 0 else "_%d" % (i + 1))
        im = Image.new("RGBA", (pw, ph))
        atlas += [page, "size:%d,%d" % (pw, ph), "filter:Linear,Linear"]
        for nm, x, y, img in items:
            im.paste(img.convert("RGBA"), (x, y))
            atlas += [nm, "bounds:%d,%d,%d,%d" % (x, y, img.width, img.height)]
        im.save(os.path.join(d, "images", page))
        atlas.append("")
    with open(os.path.join(d, name + ".atlas"), "w", encoding="utf-8") as f:
        f.write("\n".join(atlas))
    xs = [b.get("x", 0) for b in r["bones"]] or [0]
    ys = [b.get("y", 0) for b in r["bones"]] or [0]
    doc = {
        "skeleton": {"hash": "%08x" % crc(name), "spine": "4.0.64", "x": num(min(xs)), "y": num(min(ys)),
                     "width": num(max(xs) - min(xs)), "height": num(max(ys) - min(ys)), "images": "./images/"},
        "bones": r["bones"],
        "slots": r["slots"],
        "skins": [{"name": "default", "attachments": {s: a for s, a in r["skin"].items() if a}}],
        "animations": r["anims"],
    }
    with open(os.path.join(d, name + ".json"), "w", encoding="utf-8") as f:
        json.dump(doc, f, ensure_ascii=False, separators=(",", ":"))


# ---------------------------------------------------------------- main


def main():
    args, out, unity, only = sys.argv[1:], None, None, None
    paths = []
    while args:
        a = args.pop(0)
        if a == "--out":
            out = args.pop(0)
        elif a == "--unity":
            unity = args.pop(0)
        elif a == "--only":
            only = args.pop(0).lower()
        else:
            paths.append(a)
    if not out or not paths:
        sys.exit(__doc__)
    import UnityPy
    if unity:
        UnityPy.config.FALLBACK_UNITY_VERSION = unity
    files = []
    for p in paths:
        if os.path.isdir(p):
            files += [os.path.join(dp, f) for dp, _, fs in os.walk(p) for f in sorted(fs) if not f.startswith(".")]
        else:
            files.append(p)
    try:
        env = UnityPy.load(*files)
    except Exception as e:
        if "version" in str(e).lower():
            sys.exit("These bundles have their Unity version stripped: pass --unity <version> (the app's "
                     "globalgamemanagers names it, e.g. 6000.3.12f1).")
        raise
    scene = Scene(env)
    animated = {scene.go_tf.get(g) for g, _ in scene.animators} - {None}

    def ancestors(tkey):
        while tkey in scene.parent:
            tkey = scene.parent[tkey]
            yield tkey

    # A character's Animator often sits inside a wrapper (`EnemyView_Bear/Bear`, `HeroView_Scout/View/
    # Animation`); only one inside another animated object is that character's effect.
    chars = []
    for go, ctrl in scene.animators:
        g, tkey = scene.go.get(go), scene.go_tf.get(go)
        if g is None or ctrl is None or tkey is None or any(a in animated for a in ancestors(tkey)):
            continue
        chars.append((go, ctrl, g["m_Name"], scene.name(([tkey] + list(ancestors(tkey)))[-1])))
    shared = collections.Counter(nm for _, _, nm, _ in chars)
    made, empty, seen = 0, 0, set()
    for go, ctrl, own, top in chars:
        # A name several characters share (`Animation`) gives way to its prefab's (`HeroView_Scout`).
        name = safe(top if shared[own] > 1 else own)
        if only and only not in name.lower():
            continue
        if name in seen:
            continue
        r = rig(scene, go, ctrl)
        if r is None:
            empty += 1
            continue
        seen.add(name)
        write(out, name, r)
        made += 1
        moves = len(r["anims"])
        left = ", ".join("%s %d" % kv for kv in sorted(r["left"].items())) or "nothing"
        print("%s: %d bones, %d slots, %d images, %d moves (%g px per unit); left out: %s"
              % (name, len(r["bones"]), len(r["slots"]), len(r["images"]), moves, r["ppu"], left))
    if scene.skipped:
        print("unreadable:", ", ".join("%s %d" % kv for kv in sorted(scene.skipped.items())))
    print("%d characters written to %s; %d animated objects had no sprites" % (made, out, empty))


if __name__ == "__main__":
    main()
