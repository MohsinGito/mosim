"""Spine 3.8 binary skeletons (.skel) -> Spine 3.8 JSON, which Mosim's rig reads (0 tokens).

usage: ~/.mosim/research-venv/bin/python -I spine38_json.py <file or folder>...   (or `mosim ref spine <path>`)
Use it when a reference game ships Spine 3.8 binary skeletons (`.skel`, `.skel.bytes`, or a TextAsset whose first
string is a version `3.8.x`): Mosim, the Characters → Demos packer and Spine viewers read the JSON it writes. Writes `<name>.json` beside each file; a `.skel` that already holds JSON
is copied as is. Every file must be read to its last byte, else it is reported and nothing is written for it.
Checked against Spine's own 3.8 runtime (outside the repo, `~/.mosim/spine-oracle/v38/`) on 260 Arknights skeletons:
bones, colours, attachments and mesh vertices of every move at 6 times matched within 0.011 px.
For study only: the reference's rigs are learned from; nothing from here goes into our game.
"""
import os
import json
import struct
import sys

INHERIT = ["normal", "onlyTranslation", "noRotationOrReflection", "noScale", "noScaleOrReflection"]
BLEND = ["normal", "additive", "multiply", "screen"]
POSITION = ["fixed", "percent"]
SPACING = ["length", "fixed", "percent"]
ROTATE = ["tangent", "chain", "chainScale"]


class Err(Exception):
    pass


def f32s(x):
    """Shortest decimal that packs back to the same float32."""
    if x != x or x in (float("inf"), float("-inf")):
        return x
    b = struct.pack(">f", x)
    for p in range(1, 10):
        y = float("%.*g" % (p, x))
        if struct.pack(">f", y) == b:
            return int(y) if y == int(y) and abs(y) < 1e15 else y
    return x


class In:
    def __init__(self, b):
        self.b, self.p, self.strings = b, 0, []

    def need(self, n):
        if self.p + n > len(self.b):
            raise Err("past end at %d" % self.p)

    def u8(self):
        self.need(1)
        v = self.b[self.p]
        self.p += 1
        return v

    def s8(self):
        v = self.u8()
        return v - 256 if v > 127 else v

    def bool(self):
        return self.u8() != 0

    def f(self):
        self.need(4)
        v = struct.unpack_from(">f", self.b, self.p)[0]
        self.p += 4
        return f32s(v)

    def i32(self):
        self.need(4)
        v = struct.unpack_from(">i", self.b, self.p)[0]
        self.p += 4
        return v

    def short(self):
        self.need(2)
        v = struct.unpack_from(">h", self.b, self.p)[0]
        self.p += 2
        return v

    def vi(self, pos=True):
        r, shift = 0, 0
        for _ in range(5):
            c = self.u8()
            r |= (c & 0x7F) << shift
            shift += 7
            if not c & 0x80:
                break
        r &= 0xFFFFFFFF
        if not pos:
            return (r >> 1) ^ -(r & 1)
        return r - 0x100000000 if r & 0x80000000 else r

    def s(self):
        n = self.vi()
        if n == 0:
            return None
        if n == 1:
            return ""
        self.need(n - 1)
        v = self.b[self.p:self.p + n - 1].decode("utf-8")
        self.p += n - 1
        return v

    def sref(self):
        i = self.vi()
        if i == 0:
            return None
        if i - 1 >= len(self.strings):
            raise Err("string ref %d of %d" % (i, len(self.strings)))
        return self.strings[i - 1]


def rgba(v):
    return "%08x" % (v & 0xFFFFFFFF)


def rgb(v):
    return "%06x" % (v & 0xFFFFFF)


def floats(inp, n):
    return [inp.f() for _ in range(n)]


def shorts(inp):
    return [inp.short() & 0xFFFF for _ in range(inp.vi())]


def vertices(inp, count):
    if not inp.bool():
        return floats(inp, count * 2)
    out = []
    for _ in range(count):
        n = inp.vi()
        out.append(n)
        for _ in range(n):
            out += [inp.vi(), inp.f(), inp.f()]
            out.append(inp.f())
    return out


def attachment(inp, sk, key, ne):
    name = inp.sref() or key
    t = inp.u8()
    a = {}
    if name != key:
        a["name"] = name
    if t == 0:  # region
        path = inp.sref()
        a.update(rotation=inp.f(), x=inp.f(), y=inp.f(), scaleX=inp.f(), scaleY=inp.f(),
                 width=inp.f(), height=inp.f(), color=rgba(inp.i32()))
        if path and path != name:
            a["path"] = path
    elif t == 1:  # bounding box
        n = inp.vi()
        a.update(type="boundingbox", vertexCount=n, vertices=vertices(inp, n))
        if ne:
            a["color"] = rgba(inp.i32())
    elif t == 2:  # mesh
        path = inp.sref()
        a["type"] = "mesh"
        if path and path != name:
            a["path"] = path
        a["color"] = rgba(inp.i32())
        n = inp.vi()
        a["uvs"] = floats(inp, n * 2)
        a["triangles"] = shorts(inp)
        a["vertices"] = vertices(inp, n)
        a["hull"] = inp.vi()
        if ne:
            a["edges"] = shorts(inp)
            a["width"], a["height"] = inp.f(), inp.f()
    elif t == 3:  # linked mesh
        path = inp.sref()
        a["type"] = "linkedmesh"
        if path and path != name:
            a["path"] = path
        a["color"] = rgba(inp.i32())
        skin = inp.sref()
        a["parent"] = inp.sref()
        if skin is not None:
            a["skin"] = skin
        a["deform"] = inp.bool()
        if ne:
            a["width"], a["height"] = inp.f(), inp.f()
    elif t == 4:  # path
        a.update(type="path", closed=inp.bool(), constantSpeed=inp.bool())
        n = inp.vi()
        a["vertexCount"] = n
        a["vertices"] = vertices(inp, n)
        a["lengths"] = floats(inp, n // 3)
        if ne:
            a["color"] = rgba(inp.i32())
    elif t == 5:  # point
        a.update(type="point", rotation=inp.f(), x=inp.f(), y=inp.f())
        if ne:
            a["color"] = rgba(inp.i32())
    elif t == 6:  # clipping
        end = inp.vi()
        n = inp.vi()
        a.update(type="clipping", end=sk["slots"][end]["name"], vertexCount=n, vertices=vertices(inp, n))
        if ne:
            a["color"] = rgba(inp.i32())
    else:
        raise Err("attachment type %d at %d" % (t, inp.p))
    return a


def skin(inp, sk, default, ne):
    if default:
        slots = inp.vi()
        if slots == 0:
            return None
        s = {"name": "default"}
    else:
        s = {"name": inp.sref()}
        for key, src in (("bones", "bones"), ("ik", "ik"), ("transform", "transform"), ("path", "path")):
            ids = [inp.vi() for _ in range(inp.vi())]
            if ids:
                s[key] = [sk[src][i]["name"] for i in ids]
        slots = inp.vi()
    atts = {}
    for _ in range(slots):
        slot = sk["slots"][inp.vi()]["name"]
        for _ in range(inp.vi()):
            key = inp.sref()
            atts.setdefault(slot, {})[key] = attachment(inp, sk, key, ne)
    s["attachments"] = atts
    return s


def curve(inp, frame):
    t = inp.u8()
    if t == 1:
        frame["curve"] = "stepped"
    elif t == 2:
        frame["curve"] = inp.f()
        frame["c2"], frame["c3"], frame["c4"] = inp.f(), inp.f(), inp.f()
    elif t != 0:
        raise Err("curve type %d at %d" % (t, inp.p))


def frames(inp, read):
    n = inp.vi()
    out = []
    for i in range(n):
        fr = read()
        if i < n - 1:
            curve(inp, fr)
        out.append(fr)
    return out


def animation(inp, sk, skins):
    a = {}
    slots = {}
    for _ in range(inp.vi()):
        slot = sk["slots"][inp.vi()]["name"]
        tl = slots.setdefault(slot, {})
        for _ in range(inp.vi()):
            t = inp.u8()
            if t == 0:
                tl["attachment"] = [{"time": inp.f(), "name": inp.sref()} for _ in range(inp.vi())]
            elif t == 1:
                tl["color"] = frames(inp, lambda: {"time": inp.f(), "color": rgba(inp.i32())})
            elif t == 2:
                tl["twoColor"] = frames(inp, lambda: {"time": inp.f(), "light": rgba(inp.i32()),
                                                      "dark": rgb(inp.i32())})
            else:
                raise Err("slot timeline %d" % t)
    if slots:
        a["slots"] = slots
    bones = {}
    for _ in range(inp.vi()):
        bone = sk["bones"][inp.vi()]["name"]
        tl = bones.setdefault(bone, {})
        for _ in range(inp.vi()):
            t = inp.u8()
            if t == 0:
                tl["rotate"] = frames(inp, lambda: {"time": inp.f(), "angle": inp.f()})
            elif t in (1, 2, 3):
                tl[("translate", "scale", "shear")[t - 1]] = frames(
                    inp, lambda: {"time": inp.f(), "x": inp.f(), "y": inp.f()})
            else:
                raise Err("bone timeline %d" % t)
    if bones:
        a["bones"] = bones
    ik = {}
    for _ in range(inp.vi()):
        name = sk["ik"][inp.vi()]["name"]
        ik[name] = frames(inp, lambda: {"time": inp.f(), "mix": inp.f(), "softness": inp.f(),
                                        "bendPositive": inp.s8() == 1, "compress": inp.bool(),
                                        "stretch": inp.bool()})
    if ik:
        a["ik"] = ik
    tr = {}
    for _ in range(inp.vi()):
        name = sk["transform"][inp.vi()]["name"]
        tr[name] = frames(inp, lambda: {"time": inp.f(), "rotateMix": inp.f(), "translateMix": inp.f(),
                                        "scaleMix": inp.f(), "shearMix": inp.f()})
    if tr:
        a["transform"] = tr
    paths = {}
    for _ in range(inp.vi()):
        name = sk["path"][inp.vi()]["name"]
        tl = paths.setdefault(name, {})
        for _ in range(inp.vi()):
            t = inp.u8()
            if t == 0:
                tl["position"] = frames(inp, lambda: {"time": inp.f(), "position": inp.f()})
            elif t == 1:
                tl["spacing"] = frames(inp, lambda: {"time": inp.f(), "spacing": inp.f()})
            elif t == 2:
                tl["mix"] = frames(inp, lambda: {"time": inp.f(), "rotateMix": inp.f(), "translateMix": inp.f()})
            else:
                raise Err("path timeline %d" % t)
    if paths:
        a["path"] = paths
    deform = {}
    for _ in range(inp.vi()):
        sname = skins[inp.vi()]["name"]
        for _ in range(inp.vi()):
            slot = sk["slots"][inp.vi()]["name"]
            for _ in range(inp.vi()):
                att = inp.sref()

                def frame():
                    fr = {"time": inp.f()}
                    end = inp.vi()
                    if end:
                        start = inp.vi()
                        if start:
                            fr["offset"] = start
                        fr["vertices"] = floats(inp, end)
                    return fr
                deform.setdefault(sname, {}).setdefault(slot, {})[att] = frames(inp, frame)
    if deform:
        a["deform"] = deform
    n = inp.vi()
    if n:
        order = []
        for _ in range(n):
            fr = {"time": inp.f()}
            offs = [{"slot": sk["slots"][inp.vi()]["name"], "offset": inp.vi()} for _ in range(inp.vi())]
            if offs:
                fr["offsets"] = offs
            order.append(fr)
        a["drawOrder"] = order
    n = inp.vi()
    if n:
        evs = []
        names = list(sk["events"])
        for _ in range(n):
            ev = {"time": inp.f()}
            name = names[inp.vi()]
            data = sk["events"][name]
            ev["name"] = name
            ev["int"] = inp.vi(False)
            ev["float"] = inp.f()
            if inp.bool():
                ev["string"] = inp.s()
            if data.get("audio") is not None:
                ev["volume"], ev["balance"] = inp.f(), inp.f()
            evs.append(ev)
        a["events"] = evs
    return a


def read(b):
    inp = In(b)
    sk = {}
    head = {"hash": inp.s(), "spine": inp.s()}
    if not (head["spine"] or "").startswith("3.8"):
        raise Err("version %r" % head["spine"])
    head.update(x=inp.f(), y=inp.f(), width=inp.f(), height=inp.f())
    ne = inp.bool()
    if ne:
        head["fps"] = inp.f()
        head["images"] = inp.s()
        head["audio"] = inp.s()
    sk["skeleton"] = head
    inp.strings = [inp.s() for _ in range(inp.vi())]
    sk["bones"] = []
    for i in range(inp.vi()):
        bone = {"name": inp.s()}
        if i:
            bone["parent"] = sk["bones"][inp.vi()]["name"]
        bone.update(rotation=inp.f(), x=inp.f(), y=inp.f(), scaleX=inp.f(), scaleY=inp.f(),
                    shearX=inp.f(), shearY=inp.f(), length=inp.f())
        bone["transform"] = INHERIT[inp.vi()]
        bone["skin"] = inp.bool()
        if ne:
            bone["color"] = rgba(inp.i32())
        sk["bones"].append(bone)
    sk["slots"] = []
    for _ in range(inp.vi()):
        slot = {"name": inp.s(), "bone": sk["bones"][inp.vi()]["name"], "color": rgba(inp.i32())}
        dark = inp.i32()
        if dark != -1:
            slot["dark"] = rgb(dark)
        att = inp.sref()
        if att is not None:
            slot["attachment"] = att
        slot["blend"] = BLEND[inp.vi()]
        sk["slots"].append(slot)
    sk["ik"] = []
    for _ in range(inp.vi()):
        c = {"name": inp.s(), "order": inp.vi(), "skin": inp.bool()}
        c["bones"] = [sk["bones"][inp.vi()]["name"] for _ in range(inp.vi())]
        c["target"] = sk["bones"][inp.vi()]["name"]
        c.update(mix=inp.f(), softness=inp.f(), bendPositive=inp.s8() == 1, compress=inp.bool(),
                 stretch=inp.bool(), uniform=inp.bool())
        sk["ik"].append(c)
    sk["transform"] = []
    for _ in range(inp.vi()):
        c = {"name": inp.s(), "order": inp.vi(), "skin": inp.bool()}
        c["bones"] = [sk["bones"][inp.vi()]["name"] for _ in range(inp.vi())]
        c["target"] = sk["bones"][inp.vi()]["name"]
        c.update(local=inp.bool(), relative=inp.bool(), rotation=inp.f(), x=inp.f(), y=inp.f(),
                 scaleX=inp.f(), scaleY=inp.f(), shearY=inp.f(), rotateMix=inp.f(), translateMix=inp.f(),
                 scaleMix=inp.f(), shearMix=inp.f())
        sk["transform"].append(c)
    sk["path"] = []
    for _ in range(inp.vi()):
        c = {"name": inp.s(), "order": inp.vi(), "skin": inp.bool()}
        c["bones"] = [sk["bones"][inp.vi()]["name"] for _ in range(inp.vi())]
        c["target"] = sk["slots"][inp.vi()]["name"]
        c.update(positionMode=POSITION[inp.vi()], spacingMode=SPACING[inp.vi()], rotateMode=ROTATE[inp.vi()],
                 rotation=inp.f(), position=inp.f(), spacing=inp.f(), rotateMix=inp.f(), translateMix=inp.f())
        sk["path"].append(c)
    skins = []
    d = skin(inp, sk, True, ne)
    if d:
        skins.append(d)
    for _ in range(inp.vi()):
        skins.append(skin(inp, sk, False, ne))
    sk["skins"] = skins
    sk["events"] = {}
    for _ in range(inp.vi()):
        name = inp.sref()
        e = {"int": inp.vi(False), "float": inp.f()}
        s = inp.s()
        if s is not None:
            e["string"] = s
        audio = inp.s()
        if audio is not None:
            e["audio"] = audio
            e["volume"], e["balance"] = inp.f(), inp.f()
        sk["events"][name] = e
    sk["animations"] = {}
    for _ in range(inp.vi()):
        name = inp.s()
        sk["animations"][name] = animation(inp, sk, skins)
    if inp.p != len(b):
        raise Err("%d bytes left" % (len(b) - inp.p))
    for k in ("ik", "transform", "path", "events"):
        if not sk[k]:
            del sk[k]
    return sk


def convert(path):
    """`(json path, None)` when written, else `(None, why)`."""
    raw = open(path, "rb").read()
    base = path[:-len(".bytes")] if path.endswith(".bytes") else path
    out = os.path.splitext(base)[0] + ".json"
    if raw.lstrip()[:1] == b"{":
        open(out, "wb").write(raw)
        return out, None
    data = read(raw)
    with open(out, "w") as f:
        json.dump(data, f, separators=(",", ":"))
    return out, None


def skels(paths):
    for p in paths:
        if os.path.isdir(p):
            for root, _, files in os.walk(p):
                for f in sorted(files):
                    if f.endswith((".skel", ".skel.bytes")):
                        yield os.path.join(root, f)
        else:
            yield p


def main(paths):
    done, failed = 0, []
    for p in skels(paths):
        try:
            convert(p)
            done += 1
        except (Err, UnicodeDecodeError, IndexError, KeyError) as e:
            failed.append((p, str(e)[:80]))
    print("converted %d, failed %d" % (done, len(failed)))
    for p, why in failed[:20]:
        print("  %s: %s" % (p, why))
    return 1 if failed and not done else 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(sys.argv[1:]))
