#!/usr/bin/env python3
"""First-person weapon art: splits each `<w>.png` + `<w>_paws.png` (same canvas) into parts the game places from
`grips.json`: `<w>.png` (weapon, full canvas), `<w>_paw_l/_r.png`, `<w>_arm_l/_r.png` (cropped).

With `--layout`, adds a starting grip row for each weapon not in that file yet: paws grown about the wrist, each arm
moved so its cuff closes over its paw. Rows already there (tuned in the editor) are kept.

  python3 fp_layers.py <src_dir> --out <dir> [--layout src/balance/sheets/grips.json] [--paw-scale 1.35]
"""
import argparse
import json
import os

import numpy as np
from PIL import Image
from scipy import ndimage

OUTLINE_PX = 12
# Smaller bits are specks, not paws or arms.
MIN_BLOB_PX = 2000
END_PCT = 6
CUFF_OVER_PX = 22
# Takes the arm's soft edge pixels with it.
EDGE_PX = 3
# Arms are stretched this far past the canvas edge, so moving one never shows its cut end.
EXTEND_PX = 120
# Starting kick of a new weapon's view; tuned per weapon in grips.json.
RECOIL = {'px': 24, 'deg': 2, 'ms': 200}
# Aim point of every weapon, as a share of the canvas from the top (the art brief's 300 of 1024).
MUZZLE_AT = 300 / 1024


def sleeve_mask(rgba: np.ndarray) -> np.ndarray:
    rgb = rgba[..., :3].astype(int)
    alpha = rgba[..., 3] > 128
    hi, lo = rgb.max(-1), rgb.min(-1)
    grey = (hi - lo) < 25
    cloth = alpha & grey & (hi >= 15) & (hi <= 95)
    cream = alpha & (rgb[..., 0] > 200) & (rgb[..., 1] > 185) & (rgb[..., 2] > 150) & ((rgb[..., 0] - rgb[..., 2]) < 70)
    ink = alpha & (hi < 15)

    labels, _ = ndimage.label(cloth)
    mask = np.isin(labels, np.unique(labels[-1][labels[-1] > 0]))
    mask |= ink & ndimage.binary_dilation(mask, iterations=OUTLINE_PX)
    labels, _ = ndimage.label(cream)
    touching = ndimage.binary_dilation(mask, iterations=OUTLINE_PX // 2)
    mask |= np.isin(labels, np.unique(labels[touching & cream]))
    mask |= ink & ndimage.binary_dilation(mask, iterations=OUTLINE_PX)
    return ndimage.binary_dilation(ndimage.binary_fill_holes(mask), iterations=EDGE_PX)


def blobs(mask: np.ndarray, gap: int) -> list[np.ndarray]:
    labels, n = ndimage.label(ndimage.binary_dilation(mask, iterations=gap) if gap else mask)
    parts = [(labels == i) & mask for i in range(1, n + 1)]
    return sorted((p for p in parts if p.sum() >= MIN_BLOB_PX), key=lambda p: centroid(p)[0])


def centroid(mask: np.ndarray) -> np.ndarray:
    ys, xs = np.nonzero(mask)
    return np.array([xs.mean(), ys.mean()])


def extreme(xs: np.ndarray, ys: np.ndarray, along: np.ndarray, low: bool) -> np.ndarray:
    """Mean point of the last few percent of pixels along a direction."""
    end = along <= np.percentile(along, END_PCT) if low else along >= np.percentile(along, 100 - END_PCT)
    return np.array([xs[end].mean(), ys[end].mean()])


def tip(arm: np.ndarray) -> np.ndarray:
    """The cuff end of an arm: furthest from where it leaves the canvas."""
    ys, xs = np.nonzero(arm)
    h, w = arm.shape
    edge = (ys >= h - 2) | (xs <= 1) | (xs >= w - 2)
    base = np.array([xs[edge].mean(), ys[edge].mean()]) if edge.any() else np.array([xs.mean(), float(h)])
    u = centroid(arm) - base
    u /= np.linalg.norm(u)
    return extreme(xs, ys, (xs - base[0]) * u[0] + (ys - base[1]) * u[1], low=False)


def crop(layer: np.ndarray, part: np.ndarray, extend: int) -> tuple[Image.Image, np.ndarray]:
    """The part alone, cut to its box, and its centre in canvas px. `extend` repeats its edge pixels past the canvas."""
    piece = np.where(part[..., None], layer, 0).astype(np.uint8)
    if extend:
        piece = np.pad(piece, ((extend, extend), (extend, extend), (0, 0)), mode='edge')
    ys, xs = np.nonzero(piece[..., 3] > 0)
    x0, y0, x1, y1 = xs.min(), ys.min(), xs.max() + 1, ys.max() + 1
    centre = np.array([(x0 + x1) / 2 - extend, (y0 + y1) / 2 - extend])
    return Image.fromarray(piece[y0:y1, x0:x1]), centre


def place(centre: np.ndarray, scale: float = 1) -> dict:
    return {'x': round(float(centre[0]), 1), 'y': round(float(centre[1]), 1), 'scale': round(scale, 3), 'angle': 0}


def split(art: np.ndarray, paws: np.ndarray, scale: float) -> tuple[dict[str, Image.Image], dict]:
    """Parts by suffix, and a starting grip: each paw grown about its wrist, each arm's cuff closed over it."""
    mask = sleeve_mask(art)
    weapon = art.copy()
    weapon[..., 3] = np.where(mask, 0, weapon[..., 3])
    images = {'': Image.fromarray(weapon)}
    grip: dict = {}
    arms = blobs(mask, 0)
    tips = [tip(a) for a in arms]
    for side, paw in zip('lr', blobs(paws[..., 3] > 8, 2)):
        c = centroid(paw)
        i = min(range(len(arms)), key=lambda k: np.linalg.norm(tips[k] - c))
        u = (c - tips[i]) / np.linalg.norm(c - tips[i])
        ys, xs = np.nonzero(paw)
        wrist = extreme(xs, ys, (xs - c[0]) * u[0] + (ys - c[1]) * u[1], low=True)
        images[f'_paw_{side}'], centre = crop(paws, paw, 0)
        grip[f'paw{side.upper()}'] = place(wrist + (centre - wrist) * scale, scale)
        images[f'_arm_{side}'], centre = crop(art, arms[i], EXTEND_PX)
        grip[f'arm{side.upper()}'] = place(centre + wrist + u * CUFF_OVER_PX - tips[i])
    return images, grip


def write_layout(path: str, canvas: int, rows: dict[str, dict]) -> None:
    sheet = json.load(open(path)) if os.path.exists(path) else {'grips': []}
    have = {r['id'] for r in sheet['grips']}
    sheet['canvasPx'] = canvas
    sheet['muzzleY'] = round(canvas * MUZZLE_AT, 1)
    sheet['grips'] += [{'id': k, 'pawsOver': k != 'unarmed', **v, 'recoil': RECOIL} for k, v in rows.items() if k not in have]
    part = lambda p: json.dumps(p, separators=(', ', ': '))
    body = ',\n'.join(
        '    {\n' + ',\n'.join(f'      "{k}": {part(v)}' for k, v in r.items()) + '\n    }' for r in sheet['grips']
    )
    with open(path, 'w') as f:
        f.write(f'{{\n  "canvasPx": {sheet["canvasPx"]},\n  "muzzleY": {sheet["muzzleY"]},\n  "grips": [\n{body}\n  ]\n}}\n')


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument('src')
    ap.add_argument('--out', required=True)
    ap.add_argument('--layout')
    ap.add_argument('--paw-scale', type=float, default=1.35)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    rows: dict[str, dict] = {}
    canvas = 0
    for f in sorted(os.listdir(a.src)):
        name = f[:-4]
        if not f.endswith('.png') or name.endswith('_paws'):
            continue
        art = np.array(Image.open(os.path.join(a.src, f)).convert('RGBA'))
        paws = np.array(Image.open(os.path.join(a.src, f'{name}_paws.png')).convert('RGBA'))
        canvas = art.shape[1]
        images, rows[name] = split(art, paws, a.paw_scale)
        for suffix, img in images.items():
            img.save(os.path.join(a.out, f'{name}{suffix}.png'))
        print(f'{name}: {len(images)} parts')
    if a.layout:
        write_layout(a.layout, canvas, rows)


if __name__ == '__main__':
    main()
