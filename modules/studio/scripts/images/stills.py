# Pulls store screenshots from a plan's `stills`: a clean PNG and a captioned one per pick, 1080x1920.
#   python3 <scripts>/images/stills.py <plan.json> <out-dir>
# A still: {name, shot, at, offset, title?}, anchored like a cut.
import json, os, shutil, sys
from PIL import Image
sys.path[:0] = [os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), d) for d in ('core', 'edit', 'film', 'images')]
import lib
from edit import titles_dir


def main():
    plan_path, out = sys.argv[1:3]
    plan = json.load(open(plan_path))
    titles, picks = titles_dir(plan), plan['stills']
    for sub in ('clean', 'captioned'):
        os.makedirs(f'{out}/{sub}', exist_ok=True)
    for pick in picks:
        i = lib.cut_start(pick)
        img = Image.open(lib.export_frames(pick['shot'], [i], f'{out}/.frames')[i]).convert('RGBA')
        img.convert('RGB').save(f"{out}/clean/{pick['name']}.png")
        if pick.get('title'):
            img = Image.alpha_composite(img, Image.open(f"{titles}/title-{pick['title']}.png"))
        img.convert('RGB').save(f"{out}/captioned/{pick['name']}.png")
    shutil.rmtree(f'{out}/.frames', ignore_errors=True)
    print(f'{len(picks)} screenshots in {out}')


if __name__ == '__main__':
    main()
