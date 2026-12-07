# The rig kit's entry: `python kit.py <command> <args…>`, run by `mosim rig …` in the character folder.
import importlib
import importlib.util
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

COMMANDS = ['regions', 'cut', 'spikes', 'ask', 'fit', 'compose', 'build', 'audit', 'inventory', 'compare']
NEEDS = {'numpy': 'numpy', 'scipy': 'scipy', 'PIL': 'pillow', 'cv2': 'opencv-python-headless', 'skimage': 'scikit-image'}


def main():
    if len(sys.argv) < 2 or sys.argv[1] not in COMMANDS:
        print('commands: ' + ', '.join(COMMANDS), file=sys.stderr)
        sys.exit(2)
    missing = [pkg for mod, pkg in NEEDS.items() if importlib.util.find_spec(mod) is None]
    if missing:
        print('the rig kit needs ' + ' '.join(missing) + ' in the research venv', file=sys.stderr)
        sys.exit(3)
    import warnings
    warnings.filterwarnings('ignore')
    importlib.import_module(sys.argv[1]).main(sys.argv[2:])


if __name__ == '__main__':
    main()
