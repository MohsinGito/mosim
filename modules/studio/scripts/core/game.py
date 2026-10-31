# The game being worked on: its profile in <game>/tools/promotions/ (game.json, adapter.mjs, notes.md, plans/).
#   python3 <scripts>/core/game.py            prints the profile
#   python3 <scripts>/core/game.py init       starts a profile for a game that has none (once per game)
#   python3 <scripts>/core/game.py catalog    what the game has to film (its own catalog step)
#   python3 <scripts>/core/game.py prepare    the game's setup step before filming (e.g. pull real saves)
# The game is the folder you run from (games/<slug>/), or games/$CS_GAME.
import glob, json, os, re, shutil, subprocess, sys

SKILL = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))


def game_root():
    if os.environ.get('KLIN_GAME'):
        return os.environ['KLIN_GAME']
    if not os.environ.get('CS_GAME'):
        return os.getcwd()
    top = subprocess.run(['git', 'rev-parse', '--show-toplevel'], capture_output=True, text=True).stdout.strip()
    return f"{top}/games/{os.environ['CS_GAME']}"


ROOT = game_root()
SLUG = os.path.basename(ROOT)
DIR = os.environ.get('CS_PROFILE') or f'{ROOT}/tools/promotions'


def package():
    try:
        return json.load(open(f'{ROOT}/package.json'))
    except FileNotFoundError:
        return {}


def dev_port():
    m = re.search(r'--port[ =](\d+)', package().get('scripts', {}).get('dev', ''))
    return int(m.group(1)) if m else 5173


def in_root(path):
    return path if not path or os.path.isabs(path) else f'{ROOT}/{path}'


def load():
    path = f'{DIR}/game.json'
    conf = json.load(open(path)) if os.path.exists(path) else {}
    conf.setdefault('name', SLUG.replace('-', ' ').title())
    conf.setdefault('port', dev_port())
    conf.setdefault('library', f'~/Movies/content-studio/{SLUG}')
    conf.setdefault('brand', {})
    conf.setdefault('events', {})
    conf.setdefault('endButton', 'PLAY FREE')
    conf.setdefault('art', "the game's own art style")
    conf.setdefault('audio', 'public/assets/audio')
    conf.setdefault('endSfx', 'impact')
    conf['slug'], conf['root'], conf['dir'], conf['profile'] = SLUG, ROOT, DIR, os.path.exists(path)
    conf['audio'], conf['music'] = in_root(conf['audio']), in_root(conf.get('music'))
    if conf['brand'].get('font'):
        conf['brand']['font'] = in_root(conf['brand']['font'])
    conf['logo'] = f"{DIR}/{conf['logo']}" if conf.get('logo') else None
    return conf


GAME = load()
LIB = os.path.expanduser(os.environ.get('CS_LIB') or GAME['library'])
WORK = f'/tmp/cs/{SLUG}'
# The promo SFX kit (whoosh, impact...) is shared by every game.
KIT = os.path.expanduser(os.environ.get('CS_SFX') or '~/Movies/content-studio/sfx')

NOTES = """# {name} promotions

The content-studio profile for this game. Grows with every job: add what worked, so the next job starts from it.

## Rules

- (shot rules: which saves, levels, looks are fair to show)

## Who it's for

- Genre (`genres.md`), player motivation, first-minutes loop (what an honest ad shows)
- Distinctive assets: hero, colour, sound sting, end card

## Hooks

| Hook | In {name} | Shot |
|---|---|---|

## Film a shot

Shots live in `game.json` `shots` (`{{path, seconds, taps}}`), or in `adapter.mjs` once taps aren't enough.

## Sound

| Game sounds | Use |
|---|---|

## Ad traps

## Gotchas
"""


def find(patterns):
    for p in patterns:
        hits = sorted(glob.glob(f'{ROOT}/{p}', recursive=True), key=len)
        if hits:
            return hits[0]


def init():
    if GAME['profile']:
        return print(f'{SLUG}: profile already in {DIR}; reuse it')
    os.makedirs(f'{DIR}/plans', exist_ok=True)
    conf = {'name': GAME['name'], 'port': GAME['port'], 'brand': {}, 'events': {},
            'shots': {'home': {'path': '/', 'seconds': 10}}}
    font = find(['public/**/*.woff2', 'src/**/*.woff2', 'public/**/*.ttf'])
    if font:
        conf['brand']['font'] = os.path.relpath(font, ROOT)
    logo = find(['public/**/*logo*.png', 'store-listing/**/*logo*.png', 'store-assets/**/*logo*.png', 'src/**/*logo*.png'])
    if logo:
        shutil.copy(logo, f'{DIR}/logo.png')
        conf['logo'] = 'logo.png'
    audio = find(['public/assets/audio', 'public/audio', 'public/sounds', 'assets/audio', 'src/assets/audio'])
    if audio:
        conf['audio'] = os.path.relpath(audio, ROOT)
    json.dump(conf, open(f'{DIR}/game.json', 'w'), indent=2)
    open(f'{DIR}/notes.md', 'w').write(NOTES.format(name=GAME['name']))
    print(f'{SLUG}: started {DIR}')
    print(f"  port {conf['port']}, font {conf['brand'].get('font', 'none')}, logo {logo or 'none'}, audio {conf.get('audio', 'none')}")
    print('  next: check these, set brand colours and art, add shots; adapter.mjs only when taps are not enough')


def run_step(name):
    cmd = GAME.get(name)
    if not cmd:
        return print(f'{SLUG}: no "{name}" step in {DIR}/game.json')
    env = {**os.environ, 'CS_LIBRARY': LIB, 'CS_SCRIPTS': f'{SKILL}/scripts', 'CS_AUDIO': os.path.join(SKILL, '../audio/scripts')}
    subprocess.run(cmd, shell=True, check=True, cwd=ROOT, env=env)


if __name__ == '__main__':
    cmd = sys.argv[1] if len(sys.argv) > 1 else None
    if cmd == 'init':
        init()
    elif cmd:
        run_step(cmd)
    else:
        print(json.dumps({**GAME, 'libraryPath': LIB, 'work': WORK, 'kit': KIT}, indent=1))
