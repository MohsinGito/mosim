# Contact sheets, so an agent can see footage it can't play. Reads the library (`lib.py`).
#   python3 <scripts>/edit/review.py frames <shot> <from> <to> <step> <out.jpg>
#   python3 <scripts>/edit/review.py moments <shot> <out.jpg>          a frame at the action, each event, and after
#   python3 <scripts>/edit/review.py plan <plan.json> <out.jpg>        first and middle frame of every cut; JUMP = a recorder skip inside it
#   python3 <scripts>/edit/review.py video <video.mp4> <per-second> <out.jpg>
#   python3 <scripts>/edit/review.py safe <video.mp4> <per-second> <out.jpg>   Reels/TikTok UI zones shaded red
import bisect, json, os, subprocess, sys, tempfile
from PIL import Image, ImageDraw
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
import lib

W, H, COLS = 216, 384, 8


def sheet(tiles, out):
    """tiles: [(path, label)], at most 32."""
    tiles = tiles[:32]
    img = Image.new('RGB', (W * COLS, H * ((len(tiles) + COLS - 1) // COLS)))
    draw = ImageDraw.Draw(img)
    for k, (path, label) in enumerate(tiles):
        x, y = k % COLS * W, k // COLS * H
        img.paste(Image.open(path).convert('RGB').resize((W, H)), (x, y))
        draw.rectangle([x, y + H - 18, x + W, y + H], fill=(0, 0, 0))
        draw.text((x + 4, y + H - 15), label, fill=(255, 255, 0))
    img.save(out, quality=85)
    print(f'{out}: {len(tiles)} tiles')


def shot_tiles(shot, indices, label=str):
    files = lib.export_frames(shot, indices, tempfile.mkdtemp())
    return [(files[i], label(i)) for i in indices]


def frames(shot, a, b, step, out):
    last = len(lib.timeline(shot)['frames'])
    sheet(shot_tiles(shot, list(range(int(a), min(int(b), last), int(step)))), out)


def moments(shot, out):
    t = lib.timeline(shot)
    stamps = [f[1] for f in t['frames']]
    marks = [(bisect.bisect_left(stamps, t['startedAt']), 'start')]
    marks += [(bisect.bisect_left(stamps, e['t']), e['e'] + ('/' + e['detail'] if e.get('detail') else ''))
              for e in t['events']][:20]
    tiles = []
    for i, name in marks:
        for d in (0, 30):
            if i + d < len(stamps):
                tiles += shot_tiles(shot, [i + d], lambda f, n=name, dd=d: f'{f} {n}{" +30" if dd else ""}')
    sheet(tiles, out)


def plan(plan_path, out):
    tiles = []
    for n, cut in enumerate(lib.cuts(json.load(open(plan_path)))):
        s = lib.cut_start(cut)
        jump = ' JUMP' if lib.cut_hitches(cut) else ''
        tiles += shot_tiles(cut['shot'], [s, s + cut['frames'] // 2], lambda f, n=n, c=cut, j=jump: f"{n} {c['shot'][:14]} {f}{j}")
    sheet(tiles, out)


def video(path, rate, out, extra=''):
    tmp = tempfile.mkdtemp()
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-i', path, '-vf', f'fps={rate}{extra}', f'{tmp}/%03d.jpg'], check=True)
    files = sorted(os.listdir(tmp))
    sheet([(f'{tmp}/{f}', f'{i / float(rate):.1f}s') for i, f in enumerate(files)], out)


def safe(path, rate, out):
    """Top 270 px, bottom 670 px and the right 140 px button column of a 1080x1920 frame sit under the app's UI."""
    zones = ''.join(f',drawbox={b}:color=red@0.35:t=fill' for b in ('x=0:y=0:w=iw:h=270', 'x=0:y=ih-670:w=iw:h=670', 'x=iw-140:y=270:w=140:h=ih-940'))
    video(path, rate, out, ',scale=1080:1920' + zones)


if __name__ == '__main__':
    cmd, *args = sys.argv[1:]
    {'frames': frames, 'moments': moments, 'plan': plan, 'video': video, 'safe': safe}[cmd](*args)
