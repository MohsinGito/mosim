"""Keys for every Klin module: the environment first (the app sets it), else Klin's .env."""
import os

KLIN = os.environ.get('KLIN_HOME') or os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def key(name):
    if os.environ.get(name):
        return os.environ[name]
    try:
        for line in open(os.path.join(KLIN, '.env')):
            if line.startswith(name + '='):
                return line.split('=', 1)[1].strip().strip('"').strip("'") or None
    except OSError:
        pass
    return None
