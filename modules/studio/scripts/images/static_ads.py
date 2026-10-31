# Static ads from a plan's `ads`: real game frames as references, GPT Image paints the ad. Guide: reference/static-ads.md.
#   python3 <scripts>/images/static_ads.py refs  <plan.json> [--ad a]               export + sheet the refs (free)
#   python3 <scripts>/images/static_ads.py draft <plan.json> [--ad a] [--takes 2]   master size takes
#   python3 <scripts>/images/static_ads.py sizes <plan.json> --ad a --pick 1        the other sizes from a take
#   python3 <scripts>/images/static_ads.py sheet <plan.json>                        every final ad on one sheet
import argparse, json, os, shutil, sys
from PIL import Image, ImageDraw, ImageFilter
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
import lib
from game import GAME, WORK as GAME_WORK
import gpt_image  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))
HOOKS_FILE = f"{GAME['dir']}/ad-hooks.json"
HOOKS = json.load(open(HOOKS_FILE)) if os.path.exists(HOOKS_FILE) else {}
LOGO = GAME['logo']
WORK = f'{GAME_WORK}/ads'
BRAND = {'text': '#ffffff', 'outline': '#111111', 'accent': '#ffc928', **GAME['brand']}

# name: (generate WxH, deliver WxH, where text goes). Generate sizes are multiples of 16, as the API needs.
SIZES = {
    '4x5': ((1088, 1360), (1080, 1350), 'the headline across the top 22%; the logo small in the bottom-left corner'),
    '1x1': ((1216, 1216), (1200, 1200), 'the headline across the top 22%; the logo small in the bottom-left corner'),
    '9x16': ((1152, 2048), (1080, 1920), 'the headline in the band from 12% to 28% down from the top; the logo small just under it; '
                                         'the top 12% and the bottom 25% hold only scenery, no text or faces (the app covers them)'),
    '1.91x1': ((1216, 640), (1200, 628), 'the headline on the left third, stacked on 2-3 lines; the logo small under it; the action on the right'),
    '16x9': ((1920, 1088), (1920, 1080), 'the headline on the left third, stacked on 2-3 lines; the logo small under it; the action on the right'),
}
STYLE = (f"A {{w}}x{{h}} paid social ad for the mobile game {GAME['name']}. Match the game's art from the references exactly: "
         f"{GAME['art']}.")
RULES = ('One clear focal point, high contrast, readable at thumbnail size. No other text. No buttons, no app UI, '
         'no notifications, no prices, no star ratings, no device frames unless asked.')


def ads(plan, name=None):
    out = [a for a in plan['ads'] if not name or a['name'] == name]
    if not out:
        sys.exit(f'no ad {name}')
    return out


def export_refs(ad):
    """Writes each ref to WORK/<ad>/refs/<n>-<name>.png; returns [(name, path, about)] with the logo last."""
    d = f"{WORK}/{ad['name']}/refs"
    os.makedirs(d, exist_ok=True)
    out = []
    for k, (name, src) in enumerate(ad['refs'].items(), 1):
        path = f'{d}/{k}-{name}.png'
        if 'file' in src:
            img = Image.open(src['file'])
        else:
            i = lib.cut_start(src)
            img = Image.open(lib.export_frames(src['shot'], [i], f'{d}/.frames')[i])
        if src.get('crop'):
            x, y, w, h = src['crop']
            img = img.crop((x, y, x + w, y + h))
        img.convert('RGBA' if 'file' in src else 'RGB').save(path)
        use = ('keep its exact design' if 'file' in src or src.get('crop')
               else 'a real game screenshot: use its characters, gear, colours and look; ignore its HUD, buttons and numbers')
        out.append((name, path, f"{src.get('about', name)}, {use}"))
    shutil.rmtree(f'{d}/.frames', ignore_errors=True)
    if LOGO:
        out.append(('logo', LOGO, 'the game logo'))
    return out


def prompt(ad, refs, size, master=None):
    (w, h), _, zone = SIZES[size]
    names = {name: f'Image {k}' for k, (name, _, _) in enumerate(refs, 1)}
    lines = [STYLE.format(w=w, h=h)]
    for k, (name, _, about) in enumerate(refs, 1):
        if name == 'logo':
            continue
        lines.append(f'Image {k} is {about}.')
    if not ad.get('scene') and ad.get('hook') not in HOOKS:
        sys.exit(f"ad {ad['name']}: give a `scene`, or add hook {ad.get('hook')} to {HOOKS_FILE}")
    scene = ad.get('scene') or HOOKS[ad['hook']]['prompt']
    lines.append(scene.format(**{**names, **ad.get('vars', {})}))
    if ad.get('headline'):
        gold = f', the word "{ad["gold"]}" in {BRAND["accent"]}' if ad.get('gold') else ''
        lines.append(f'Headline "{ad["headline"]}" in huge chunky rounded letters, {BRAND["text"]} with a thick '
                     f'{BRAND["outline"]} outline and a drop shadow{gold}. Spell it exactly.')
    if 'logo' in names:
        lines.append(f'{names["logo"]} is the game logo: place it unchanged.')
    lines.append(f'Layout: {zone}.')
    if ad.get('proof'):
        lines.append(proof_hint(size))
    lines.append(RULES)
    if master:
        lines.append(f'Image {len(refs) + 1} is the approved ad. Make the same ad: same characters, poses, colours, '
                     f'headline text and mood, re-laid out for this {w}x{h} canvas.')
    return '\n'.join(lines)


def proof_box(size):
    """A small real-gameplay card in the lower-right, clear of the headline and the 9:16 app zones."""
    w, h = SIZES[size][1]
    bh = int(h * (0.34 if size == '9x16' else 0.42 if w <= h else 0.62))
    bw = int(bh * 9 / 16)
    bottom = 0.25 if size == '9x16' else 0.05
    return w - bw - int(w * 0.05), h - bh - int(h * bottom), bw, bh


def proof_hint(size):
    x, y, bw, bh = proof_box(size)
    w, h = SIZES[size][1]
    return (f'Leave the rectangle from {x * 100 // w}% to {(x + bw) * 100 // w}% across and {y * 100 // h}% to '
            f'{(y + bh) * 100 // h}% down as calm scenery with no character in it: a real game screenshot is placed there later.')


def paste_proof(img, src, size):
    """The real frame, framed like polish.py, so no game pixel is AI-made."""
    x, y, bw, bh = proof_box(size)
    shot = Image.open(src).convert('RGB')
    sw, sh = shot.size
    if sw / sh > bw / bh:
        cw = int(sh * bw / bh)
        shot = shot.crop(((sw - cw) // 2, 0, (sw - cw) // 2 + cw, sh))
    else:
        ch = int(sw * bh / bw)
        shot = shot.crop((0, (sh - ch) // 2, sw, (sh - ch) // 2 + ch))
    out = img.convert('RGBA')
    glow = Image.new('RGBA', out.size, (0, 0, 0, 0))
    ImageDraw.Draw(glow).rounded_rectangle([x - 24, y - 24, x + bw + 24, y + bh + 24], 50, fill=(255, 214, 120, 150))
    out = Image.alpha_composite(out, glow.filter(ImageFilter.GaussianBlur(22)))
    ImageDraw.Draw(out).rounded_rectangle([x - 10, y - 10, x + bw + 10, y + bh + 10], 40, fill=(25, 17, 2, 255))
    mask = Image.new('L', (bw, bh), 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, bw - 1, bh - 1], 32, fill=255)
    out.paste(shot.resize((bw, bh), Image.LANCZOS), (x, y), mask)
    return out.convert('RGB')


def finish(ad, raw, size, refs):
    """Resize to the delivery size, add the proof frame, save into final/."""
    img = Image.open(raw).convert('RGB').resize(SIZES[size][1], Image.LANCZOS)
    if ad.get('proof'):
        img = paste_proof(img, refs[ad['proof'] - 1][1], size)
    d = f"{WORK}/{ad['name']}/final"
    os.makedirs(d, exist_ok=True)
    path = f"{d}/{ad['name']}-{size}.png"
    img.save(path)
    print(path)


def sizes_of(ad):
    return ad.get('sizes', ['4x5', '1x1', '9x16', '1.91x1'])


def draft(ad, takes, quality, model, dry):
    refs = export_refs(ad)
    size = sizes_of(ad)[0]
    (w, h), _, _ = SIZES[size]
    out = f"{WORK}/{ad['name']}/draft/{ad['name']}.png"
    paths = gpt_image.generate(prompt(ad, refs, size), out, [p for _, p, _ in refs], f'{w}x{h}', quality, model, takes, dry)
    for p in paths:
        img = Image.open(p).convert('RGB').resize(SIZES[size][1], Image.LANCZOS)
        if ad.get('proof'):
            img = paste_proof(img, refs[ad['proof'] - 1][1], size)
        img.save(p.replace('.png', '-view.png'))


def resize_all(ad, pick, quality, model, dry):
    refs = export_refs(ad)
    first, *rest = sizes_of(ad)
    master = f"{WORK}/{ad['name']}/draft/{ad['name']}" + (f'-{pick}' if pick else '') + '.png'
    if not os.path.exists(master) and not dry:
        sys.exit(f'no take {master}: run draft first')
    if not dry:
        finish(ad, master, first, refs)
    for size in rest:
        (w, h), _, _ = SIZES[size]
        raw = f"{WORK}/{ad['name']}/raw/{ad['name']}-{size}.png"
        done = gpt_image.generate(prompt(ad, refs, size, master), raw, [p for _, p, _ in refs] + [master],
                                  f'{w}x{h}', quality, model, 1, dry)
        if done:
            finish(ad, done[0], size, refs)


def strip(tiles, out, th=480):
    """Images side by side at one height, aspect kept."""
    imgs = [Image.open(t).convert('RGB') for t in tiles]
    imgs = [i.resize((int(i.width * th / i.height), th)) for i in imgs]
    img = Image.new('RGB', (sum(i.width for i in imgs) + 10 * len(imgs), th), (20, 20, 20))
    x = 0
    for i in imgs:
        img.paste(i, (x, 0))
        x += i.width + 10
    img.save(out, quality=88)
    print(f'{out}: {len(imgs)} images')


def sheet(plan, out):
    tiles = [f"{WORK}/{a['name']}/final/{a['name']}-{s}.png" for a in plan['ads'] for s in sizes_of(a)]
    tiles = [t for t in tiles if os.path.exists(t)]
    if not tiles:
        sys.exit('no final ads yet')
    strip(tiles, out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('cmd', choices=['refs', 'draft', 'sizes', 'sheet'])
    ap.add_argument('plan')
    ap.add_argument('--ad')
    ap.add_argument('--takes', type=int, default=2)
    ap.add_argument('--pick', type=int)
    ap.add_argument('--quality', default=None, help='draft: medium, sizes: high')
    ap.add_argument('--model', default=gpt_image.DEFAULT_MODEL)
    ap.add_argument('--out', default=f'{WORK}/ads.jpg')
    ap.add_argument('--dry-run', action='store_true')
    a = ap.parse_args()
    plan = json.load(open(a.plan))
    if a.cmd == 'sheet':
        return sheet(plan, a.out)
    for ad in ads(plan, a.ad):
        if a.cmd == 'refs':
            refs = export_refs(ad)
            strip([p for _, p, _ in refs], f"{WORK}/{ad['name']}/refs.jpg")
            if a.dry_run:
                print(prompt(ad, refs, sizes_of(ad)[0]))
        elif a.cmd == 'draft':
            draft(ad, a.takes, a.quality or 'medium', a.model, a.dry_run)
        else:
            resize_all(ad, a.pick, a.quality or 'high', a.model, a.dry_run)


if __name__ == '__main__':
    main()
