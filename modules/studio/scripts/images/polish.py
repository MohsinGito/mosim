# A store screenshot polished by the image AI. The AI paints only a backdrop (the screenshot is its colour reference);
# the real screenshot is framed on it and the headline drawn in the brand font, so no game pixel or letter drifts.
#   python3 <scripts>/images/polish.py <screenshot.png> "<HEADLINE>" "<gold word>" "<backdrop: what to paint>" <out.png> [play|iphone|ipad]
import os, subprocess, sys, tempfile
from PIL import ImageFont
from PIL import Image, ImageColor, ImageDraw, ImageFilter, ImageOps
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
from game import GAME



def generator():
    """image-pro-max's generate_image.py, wherever the repo keeps its skills."""
    d = os.path.dirname(os.path.abspath(__file__))
    while d != os.path.dirname(d):
        for sub in ('.claude/skills', 'skills'):
            path = f'{d}/{sub}/image-pro-max/scripts/generate_image.py'
            if os.path.exists(path):
                return path
        d = os.path.dirname(d)
    raise SystemExit('polish.py needs the image-pro-max skill')
BRAND = {'text': '#ffffff', 'outline': '#111111', 'accent': '#ffc928', **GAME['brand']}
# size: canvas, AI aspect, AI resolution, screenshot height as a share of the canvas
SIZES = {'play': (1080, 1920, '9:16', '2K', 0.69), 'iphone': (1290, 2796, '9:16', '2K', 0.63), 'ipad': (2064, 2752, '3:4', '2K', 0.72)}
BAND = 0.2


def rounded_mask(size, r):
    mask = Image.new('L', size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, size[0] - 1, size[1] - 1], r, fill=255)
    return mask


def frame_box(W, H, shot, share):
    h = int(H * share)
    w = h * shot.width // shot.height
    return (W - w) // 2, int(H * BAND + (H * (1 - BAND) - h) / 2), w, h


def brand_font():
    """The brand font as a TTF PIL can read (woff2 is converted once)."""
    src = BRAND.get('font') or ''
    if not src.endswith('.woff2'):
        return src
    ttf = os.path.join(tempfile.gettempdir(), os.path.basename(src)[:-6] + '.ttf')
    if not os.path.exists(ttf):
        from fontTools.ttLib import TTFont
        f = TTFont(src)
        f.flavor = None
        f.save(ttf)
    return ttf


def layouts(words):
    """Every way to break the headline into 1-3 lines, keeping word order."""
    n = len(words)
    yield [words]
    for i in range(1, n):
        yield [words[:i], words[i:]]
        for j in range(i + 1, n):
            yield [words[:i], words[i:j], words[j:]]


def draw_headline(img, headline, gold, top, bottom):
    W = img.width
    path, words = brand_font(), headline.split()
    max_w, max_h, LEAD = W * 0.9, bottom - top, 0.84
    probe = ImageFont.truetype(path, 100)
    cap = probe.getbbox('H')[3] - probe.getbbox('H')[1]
    best = None
    for lines in layouts(words):
        widths = [sum(probe.getlength(w) for w in line) + probe.getlength(' ') * (len(line) - 1) for line in lines]
        size = min(100 * max_w / (max(widths) * 1.1), 100 * max_h / ((len(lines) - 1) * 100 * LEAD + cap * 1.25))
        if not best or size > best[0]:
            best = (size, lines)
    size, lines = int(best[0]), best[1]
    font = ImageFont.truetype(path, size)
    stroke, line_h = max(2, size // 11), size * LEAD
    box = font.getbbox('H')
    y = top + (max_h - (line_h * (len(lines) - 1) + box[3] - box[1])) / 2 - box[1]
    layer = Image.new('RGBA', img.size, (0, 0, 0, 0))
    shadow = Image.new('RGBA', img.size, (0, 0, 0, 0))
    for line in lines:
        x = (W - (sum(font.getlength(w) for w in line) + font.getlength(' ') * (len(line) - 1))) / 2
        for w in line:
            fill = BRAND['accent'] if w.strip('!?.,').upper() == gold.upper() else BRAND['text']
            off = size * 0.07
            ImageDraw.Draw(shadow).text((x, y + off), w, font=font, fill=(0, 0, 0, 170), stroke_width=stroke, stroke_fill=(0, 0, 0, 170))
            ImageDraw.Draw(layer).text((x, y), w, font=font, fill=fill, stroke_width=stroke, stroke_fill=BRAND['outline'])
            x += font.getlength(w + ' ')
        y += line_h
    out = Image.alpha_composite(img.convert('RGBA'), shadow.filter(ImageFilter.GaussianBlur(size * 0.04)))
    return Image.alpha_composite(out, layer)


def frame_on(backdrop, shot, share):
    W, H = backdrop.size
    k = W / 1080
    BORDER, RADIUS = int(12 * k), int(40 * k)
    x, y, w, h = frame_box(W, H, shot, share)
    out = backdrop.convert('RGBA')
    glow = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    g = int(30 * k)
    ImageDraw.Draw(glow).rounded_rectangle([x - g, y - g, x + w + g, y + h + g], RADIUS + g, fill=(255, 214, 120, 150))
    out = Image.alpha_composite(out, glow.filter(ImageFilter.GaussianBlur(28 * k)))
    ImageDraw.Draw(out).rounded_rectangle([x - BORDER, y - BORDER, x + w + BORDER, y + h + BORDER], RADIUS + BORDER, fill=ImageColor.getrgb(BRAND['outline']) + (255,))
    small = shot.resize((w, h), Image.LANCZOS)
    out.paste(small, (x, y), rounded_mask((w, h), RADIUS))
    return out.convert('RGB')


def main():
    src, headline, gold, backdrop, out = sys.argv[1:6]
    W, H, aspect, resolution, share = SIZES[sys.argv[6] if len(sys.argv) > 6 else 'play']
    # A 9:16 backdrop is cropped at the sides to fit a taller canvas, so the headline stays in the middle.
    shot = Image.open(src).convert('RGB')
    tmp = tempfile.mkdtemp()
    # A sharp reference gets its UI copied into the backdrop; a blur passes only the colours.
    shot.resize((36, 64)).resize((540, 960), Image.BILINEAR).filter(ImageFilter.GaussianBlur(20)).save(f'{tmp}/colours.png')
    prompt = (
        f'Vertical {aspect} mobile game store screenshot background, in this art style: {GAME["art"]}. '
        f'Scene: {backdrop}. The top quarter is calm open sky or shadow, simple enough for a title to sit on later. '
        f'The middle is open scenery with no characters and no objects. Absolutely no text, letters, logos, buttons, panels or UI anywhere.'
    )
    subprocess.run(['python3', generator(), '--prompt', prompt[:1000], '--aspect-ratio', aspect, '--model', 'gemini-3-pro-image',
                    '--resolution', resolution, '--reference-image', f'{tmp}/colours.png', '--reference-prompt', 'colours, lighting and art style only',
                    '--out', f'{tmp}/backdrop.png'], check=True)
    backdrop_img = ImageOps.fit(Image.open(f'{tmp}/backdrop.png').convert('RGB'), (W, H), Image.LANCZOS, centering=(0.5, 0))
    framed = frame_on(backdrop_img, shot, share)
    _, fy, _, _ = frame_box(W, H, shot, share)
    draw_headline(framed, headline, gold, int(H * 0.035), fy - int(W * 0.06)).convert('RGB').save(out)
    print(out)


if __name__ == '__main__':
    main()
