#!/usr/bin/env python3
"""Pack public/assets/PNG into Phaser atlases in public/assets/SpriteSheets.

    klin art pack --only ui enemies   # rebuild just these sheets
    klin art pack --list              # sheets in the manifest

Sheets are defined in public/assets/PNG/sheets.json:
    {"padding": 2, "max": 2048, "sheets": [{"name": "ui", "dirs": ["ui"], "files": ["fx/spark.png"], "trim": true}]}
A frame is named by its path under PNG/ without the extension: PNG/ui/button.png -> "ui/button".
"trim" packs only visible pixels but keeps each frame's full canvas size (flipbooks stay aligned).
"grain" bakes the board grain into listed frames (backgrounds, never icons or characters):
    top level {"grain": {"tile": "../tiles/board_grain.webp", "strength": 0.35}}
    per sheet {"grain": {"scale": 2, "frames": ["kit/card"]}}  scale = grain px per texture px
"""
import argparse
import json
import os
import sys

from PIL import Image, ImageChops

ROOT = os.environ.get("KLIN_GAME") or os.getcwd()
PNG = os.environ.get("KLIN_PNG") or os.path.join(ROOT, "public", "assets", "PNG")
SHEETS = os.environ.get("KLIN_SHEETS") or os.path.join(ROOT, "public", "assets", "SpriteSheets")
MANIFEST = os.path.join(PNG, "sheets.json")
QUALITY = 80


def sources(spec):
    files = list(spec.get("files", []))
    for folder in spec.get("dirs", []):
        for d, _, names in os.walk(os.path.join(PNG, folder)):
            files += [os.path.relpath(os.path.join(d, n), PNG) for n in names if n.endswith(".png")]
    return sorted(set(files))


def place(sizes, width, pad):
    """Max-rects, best short side fit. Returns positions and the used height, or None if it won't fit."""
    free = [(0, 0, width, 1 << 30)]
    spots = {}
    order = sorted(sizes, key=lambda k: -max(sizes[k]))
    for key in order:
        w, h = sizes[key][0] + pad, sizes[key][1] + pad
        best = None
        for fx, fy, fw, fh in free:
            if w <= fw and h <= fh:
                score = (min(fw - w, fh - h), fy)
                if not best or score < best[0]:
                    best = (score, fx, fy)
        if not best:
            return None
        _, x, y = best
        spots[key] = (x, y)
        nxt = []
        for fx, fy, fw, fh in free:
            if x >= fx + fw or x + w <= fx or y >= fy + fh or y + h <= fy:
                nxt.append((fx, fy, fw, fh))
                continue
            if x > fx: nxt.append((fx, fy, x - fx, fh))
            if x + w < fx + fw: nxt.append((x + w, fy, fx + fw - x - w, fh))
            if y > fy: nxt.append((fx, fy, fw, y - fy))
            if y + h < fy + fh: nxt.append((fx, y + h, fw, fy + fh - y - h))
        free = [a for a in nxt if not any(a != b and b[0] <= a[0] and b[1] <= a[1]
                and a[0] + a[2] <= b[0] + b[2] and a[1] + a[3] <= b[1] + b[3] for b in nxt)]
    height = max(y + sizes[k][1] + pad for k, (_, y) in spots.items())
    return spots, height


def pow2(n):
    return 1 << (n - 1).bit_length()


def trimmed(img):
    """Crop to the visible pixels. Returns the crop and its box inside the full canvas."""
    box = img.getchannel("A").getbbox() or (0, 0, 1, 1)
    return img.crop(box), box


def grained(img, tile, strength, scale):
    """Multiply the grain tile into img's colour (alpha kept): 1 - strength * (1 - grain)."""
    g = tile.resize((max(1, round(tile.width * scale)), max(1, round(tile.height * scale))), Image.LANCZOS)
    sheet = Image.new("L", img.size)
    for y in range(0, img.height, g.height):
        for x in range(0, img.width, g.width):
            sheet.paste(g, (x, y))
    k = sheet.point(lambda v: round(255 - strength * (255 - v)))
    r, gr, b, a = img.split()
    mul = lambda c: ImageChops.multiply(c, k)
    return Image.merge("RGBA", (mul(r), mul(gr), mul(b), a))


def pack(spec, pad, limit, grain=None):
    files = sources(spec)
    if not files:
        sys.exit(f"{spec['name']}: no images")
    full = {f: Image.open(os.path.join(PNG, f)).convert("RGBA") for f in files}
    if spec.get("grain"):
        tile = Image.open(os.path.join(PNG, grain["tile"])).convert("L")
        names = set(spec["grain"]["frames"])
        missing = names - {os.path.splitext(f)[0] for f in files}
        if missing:
            sys.exit(f"{spec['name']}: grain frames not in sheet: {', '.join(sorted(missing))}")
        for f in files:
            if os.path.splitext(f)[0] in names:
                full[f] = grained(full[f], tile, grain["strength"], spec["grain"]["scale"])
    # Trimmed frames keep their full canvas as sourceSize, so anchors and flipbook alignment survive.
    boxes = {f: trimmed(img) if spec.get("trim") else (img, (0, 0) + img.size) for f, img in full.items()}
    images = {f: crop for f, (crop, _) in boxes.items()}
    sizes = {f: img.size for f, img in images.items()}
    widest = max(w for w, _ in sizes.values()) + pad * 2
    if widest > limit:
        sys.exit(f"{spec['name']}: an image is wider than {limit}; resize it first")
    # Smallest power-of-two page; on a tie, the squarer one.
    best = None
    width = pow2(widest)
    while width <= limit:
        done = place(sizes, width - pad, pad)
        if done and done[1] + pad <= limit:
            page_h = pow2(done[1] + pad)
            key = (width * page_h, abs(width - page_h))
            if not best or key < best[0]:
                best = (key, width, page_h, done[0])
        width *= 2
    if not best:
        sys.exit(f"{spec['name']}: does not fit {limit}x{limit}; split the sheet")
    _, width, page_h, spots = best
    page = Image.new("RGBA", (width, page_h))
    frames = {}
    for f, (x, y) in spots.items():
        page.paste(images[f], (x + pad, y + pad))
        w, h = sizes[f]
        bx, by = boxes[f][1][:2]
        sw, sh = full[f].size
        frames[os.path.splitext(f)[0]] = {
            "frame": {"x": x + pad, "y": y + pad, "w": w, "h": h},
            "rotated": False, "trimmed": (w, h) != (sw, sh),
            "spriteSourceSize": {"x": bx, "y": by, "w": w, "h": h},
            "sourceSize": {"w": sw, "h": sh},
        }
    name = spec["name"]
    page.save(os.path.join(SHEETS, name + ".webp"), quality=QUALITY, alpha_quality=QUALITY, method=6)
    meta = {"image": name + ".webp", "format": "RGBA8888", "size": {"w": page.width, "h": page.height}, "scale": 1}
    with open(os.path.join(SHEETS, name + ".json"), "w") as fh:
        json.dump({"frames": frames, "meta": meta}, fh, indent=1)
    kb = os.path.getsize(os.path.join(SHEETS, name + ".webp")) / 1024
    print(f"{name}: {len(frames)} frames, {page.width}x{page.height}, {kb:.0f} KB")


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--only", nargs="+", metavar="SHEET")
    p.add_argument("--list", action="store_true")
    args = p.parse_args()
    with open(MANIFEST) as fh:
        manifest = json.load(fh)
    specs = {s["name"]: s for s in manifest["sheets"]}
    if args.list or not args.only:
        for name, spec in specs.items():
            print(f"{name}: {len(sources(spec))} images")
        return
    missing = [n for n in args.only if n not in specs]
    if missing:
        sys.exit(f"no such sheet: {', '.join(missing)}")
    os.makedirs(SHEETS, exist_ok=True)
    for name in args.only:
        pack(specs[name], manifest.get("padding", 2), manifest.get("max", 2048), manifest.get("grain"))


if __name__ == "__main__":
    main()
