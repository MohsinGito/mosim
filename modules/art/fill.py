#!/usr/bin/env python3
"""Fill the see-through middle of a frame or panel with one flat colour, for 9-slice use.

    python3 .claude/skills/art/tools/fill.py IN --out FILE [--color r,g,b] [--edge 20] [--at x,y]

Floods from the centre (or --at) across pixels under --solid alpha; the opaque rim stops it.
Keeps the original's shading for --edge px inside the rim, flat colour beyond. Colour defaults to
the most common near-opaque colour just inside the rim. Prints the rim widths as 9-slice hints.
"""
import argparse
from collections import Counter

from PIL import Image, ImageDraw, ImageFilter


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("--out", required=True)
    ap.add_argument("--color", help="r,g,b; default: sampled inside the rim")
    ap.add_argument("--edge", type=int, default=20, help="px of original shading kept inside the rim")
    ap.add_argument("--solid", type=int, default=245, help="alpha at or above this is rim")
    ap.add_argument("--at", help="x,y to flood from; default: centre")
    a = ap.parse_args()

    img = Image.open(a.src).convert("RGBA")
    w, h = img.size
    seed = tuple(map(int, a.at.split(","))) if a.at else (w // 2, h // 2)
    open_px = img.getchannel("A").point(lambda v: 255 if v < a.solid else 0)
    if not open_px.getpixel(seed):
        raise SystemExit(f"{seed} is already opaque: pass --at inside the see-through area")
    ImageDraw.floodfill(open_px, seed, 128)
    mask = open_px.point(lambda v: 255 if v == 128 else 0)
    box = mask.getbbox()
    if box[0] == 0 or box[1] == 0 or box[2] == w or box[3] == h:
        raise SystemExit("the fill leaked to the edge: the rim has a gap; raise --solid or pick --at")

    if a.color:
        color = tuple(map(int, a.color.split(",")))
    else:
        # A thin ring just inside the rim holds the art's own panel colour.
        ring = mask.filter(ImageFilter.MaxFilter(9)).point(lambda v: 255 if v else 0)
        px, rp, mp = img.load(), ring.load(), mask.load()
        counts = Counter(px[x, y][:3] for y in range(0, h, 2) for x in range(0, w, 2) if rp[x, y] and not mp[x, y] and px[x, y][3] >= a.solid)
        if not counts:
            raise SystemExit("no opaque panel colour found inside the rim: pass --color")
        color = counts.most_common(1)[0][0]

    flat = Image.new("RGBA", img.size, (*color, 255))
    out = img.copy()
    out.paste(Image.alpha_composite(flat, img), (0, 0), mask)
    k = a.edge * 2 + 1
    core = mask.filter(ImageFilter.MinFilter(k)).filter(ImageFilter.GaussianBlur(a.edge * 0.7))
    out.paste(flat, (0, 0), core)
    out.save(a.out, optimize=True)

    l, t, r, b = box
    print(f"{a.out}: filled with {color}; rim l={l} r={w - r} t={t} b={h - b} px at {w}x{h}")
    print("9-slice insets must also cover corner decorations (snow, bolts) that reach past the rim.")


if __name__ == "__main__":
    main()
