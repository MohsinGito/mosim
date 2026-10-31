#!/usr/bin/env python3
"""Trim, crop and resize art before it goes into public/assets/PNG.

    python3 .claude/skills/art/tools/trim.py IN [IN ...] --out DIR [--pad 2] [--max 512] [--size WxH] [--square 256] [--crop x,y,w,h]

IN can be files or folders (every .png/.webp inside). Output is PNG, same file name.
"""
import argparse
import os
import sys

from PIL import Image

# Pixels at or under this alpha count as empty: generators leave faint haze round the subject.
ALPHA_FLOOR = 8


def inputs(paths):
    for path in paths:
        if os.path.isdir(path):
            for name in sorted(os.listdir(path)):
                if name.lower().endswith((".png", ".webp")):
                    yield os.path.join(path, name)
        else:
            yield path


def trim(img, pad):
    alpha = img.getchannel("A").point(lambda a: 255 if a > ALPHA_FLOOR else 0)
    box = alpha.getbbox()
    if not box:
        return img
    img = img.crop(box)
    if not pad:
        return img
    out = Image.new("RGBA", (img.width + pad * 2, img.height + pad * 2))
    out.paste(img, (pad, pad))
    return out


def fit(img, max_side=None, size=None, square=None):
    if max_side and max(img.size) > max_side:
        scale = max_side / max(img.size)
        img = img.resize((round(img.width * scale), round(img.height * scale)), Image.LANCZOS)
    if size:
        img = img.resize(size, Image.LANCZOS)
    if square:
        scale = square / max(img.size)
        img = img.resize((max(1, round(img.width * scale)), max(1, round(img.height * scale))), Image.LANCZOS)
        out = Image.new("RGBA", (square, square))
        out.paste(img, ((square - img.width) // 2, (square - img.height) // 2))
        img = out
    return img


def main():
    p = argparse.ArgumentParser()
    p.add_argument("inputs", nargs="+")
    p.add_argument("--out", required=True)
    p.add_argument("--pad", type=int, default=2, help="transparent border kept after trim")
    p.add_argument("--no-trim", action="store_true", help="keep the canvas (art the code measures)")
    p.add_argument("--crop", help="x,y,w,h applied before trim")
    p.add_argument("--max", type=int, help="shrink so the longest side is at most this")
    p.add_argument("--size", help="exact WxH (may stretch)")
    p.add_argument("--square", type=int, help="fit into an NxN canvas, centred (icons)")
    args = p.parse_args()

    size = tuple(int(v) for v in args.size.split("x")) if args.size else None
    crop = tuple(int(v) for v in args.crop.split(",")) if args.crop else None
    os.makedirs(args.out, exist_ok=True)
    files = list(inputs(args.inputs))
    if not files:
        sys.exit("no images found")
    for path in files:
        img = Image.open(path).convert("RGBA")
        before = img.size
        if crop:
            x, y, w, h = crop
            img = img.crop((x, y, x + w, y + h))
        if not args.no_trim:
            img = trim(img, args.pad)
        img = fit(img, args.max, size, args.square)
        name = os.path.splitext(os.path.basename(path))[0] + ".png"
        img.save(os.path.join(args.out, name), optimize=True)
        print(f"{name}: {before[0]}x{before[1]} -> {img.width}x{img.height}")


if __name__ == "__main__":
    main()
