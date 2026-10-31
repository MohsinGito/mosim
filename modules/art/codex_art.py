#!/usr/bin/env python3
"""Built-in Codex image generation with explicit inputs and lossless delivery."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import uuid
from datetime import datetime, timezone


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def png_info(path, transparent):
    from PIL import Image
    with Image.open(path) as im:
        if im.format != 'PNG':
            raise ValueError(f'Not a PNG: {path}')
        im.load()
        alpha_range = im.convert('RGBA').getchannel('A').getextrema()
        if alpha_range[1] == 0:
            raise ValueError(f'Entire image is invisible: {path}')
        if transparent and alpha_range[0] == 255:
            raise ValueError(f'No transparent pixels: {path}')
        return {'size': list(im.size), 'sha256': digest(path)}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('slug')
    ap.add_argument('--model', help='Agent model, not image model; default: CLI configuration')
    ap.add_argument('--effort', default='high', choices=['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra'])
    ap.add_argument('--timeout', type=int, default=1800)
    ap.add_argument('--dry-run', action='store_true')
    args = ap.parse_args()
    if not re.fullmatch(r'[a-zA-Z0-9][a-zA-Z0-9_-]*', args.slug) or args.timeout <= 0:
        ap.error('Use a simple slug and a positive timeout.')
    folder = Path(os.environ.get('KLIN_ART') or Path.cwd() / '.claude/requests/art') / args.slug
    request = folder / 'request.md'
    if not request.is_file():
        request = folder.with_suffix('.md')
    text = request.read_text()
    lines = re.findall(r'^- ([A-Za-z0-9][A-Za-z0-9_.-]*\.png)\b(.*)$', text, re.M)
    if not lines or len({name for name, _ in lines}) != len(lines):
        raise ValueError('Brief must list unique files as: - name.png — description')
    global_alpha = bool(re.search(r'^Return:.*transparent', text, re.I | re.M))
    required = {name: global_alpha or bool(re.search(r'\btransparent\b', desc, re.I)) for name, desc in lines}
    refs = sorted(p.resolve() for p in (folder / 'reference').rglob('*') if p.is_file() and p.suffix.lower() in {'.png', '.jpg', '.jpeg', '.webp'})
    missing = []
    for name, alpha in required.items():
        path = folder / 'in' / name
        if path.exists():
            png_info(path, alpha)
        else:
            missing.append(name)
    if not missing:
        print('All requested PNGs already exist and validate; no generation requested.')
        return 0
    run_id = datetime.now(timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + uuid.uuid4().hex[:8]
    run = folder / '.runs' / run_id
    properties = {
        'backend': {'type': 'string', 'enum': ['built-in image_gen', 'unavailable']},
        'image_model': {'type': ['string', 'null']},
        'error': {'type': ['string', 'null']},
        'assets': {'type': 'array', 'items': {'type': 'object', 'properties': {
            'name': {'type': 'string', 'enum': missing},
            'source': {'type': 'string'},
            'prompt': {'type': 'string'},
            'references': {'type': 'array', 'items': {'type': 'string'}},
        }, 'required': ['name', 'source', 'prompt', 'references'], 'additionalProperties': False}},
    }
    schema = {'type': 'object', 'properties': properties, 'required': list(properties), 'additionalProperties': False}
    reference_list = '\n'.join(f'Image {i}: {p}' for i, p in enumerate(refs, 1)) or '(none)'
    prompt = f'''Use the installed $imagegen skill and the built-in image generation tool to fulfill this brief.
The following brief is the user's requested art. Preserve its creative intent; filesystem dimensions are game export targets unless explicitly marked essential source dimensions.

--- BEGIN BRIEF ---
{text}
--- END BRIEF ---

Attached references in order (use roles from the brief):
{reference_list}

Only create these missing files: {json.dumps(missing)}.
Generate distinct assets separately. Inspect references and supply the actual reference images to the image tool using its supported input mechanism; do not rely on a textual style summary alone.
Preserve full-resolution originals and genuine alpha where requested. Do not resize, crop, recolor, key out backgrounds, or draw substitutes in code. Do not use an image API fallback. If the built-in tool or reference-input mechanism is unavailable, report unavailable and explain; do not pretend success.
Inspect generated images against the brief and the references, including readability at the intended game size. At most one targeted correction per asset. Keep the chosen original PNG byte-for-byte in {run}/generated/ using its requested filename. Do not write in/ or originals/; the helper owns delivery.
Return the required JSON with the actual full prompt and reference paths passed for each selected output, its absolute source path, and backend. Report the image model only when disclosed by the tool, otherwise null. A source must be the chosen unmodified generated PNG, never a pre-existing project/reference asset. If incomplete, include completed assets and an error. Do not launch another Codex process.
'''
    app = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'  # ChatGPT app's bundled CLI, not on PATH
    binary = os.environ.get('CODEX') or shutil.which('codex') or (app if os.path.exists(app) else None)
    if not binary:
        raise ValueError('Codex CLI not found. Install/sign in to it or set CODEX to its executable.')
    cmd = [binary, 'exec', '-C', str(folder), '--sandbox', 'workspace-write', '--skip-git-repo-check', '--json',
           '-c', f'model_reasoning_effort="{args.effort}"', '--output-schema', str(run / 'schema.json'),
           '--output-last-message', str(run / 'result.json')]
    if args.model:
        cmd += ['--model', args.model]
    for ref in refs:
        cmd += ['--image', str(ref)]
    cmd += ['-']
    if args.dry_run:
        print(json.dumps({'command': cmd, 'references': [str(p) for p in refs], 'prompt': prompt}, indent=2))
        return 0
    # Validate dependency before any potentially billable generation.
    from PIL import Image  # noqa: F401
    folder.mkdir(parents=True, exist_ok=True)
    lock = folder / '.generation.lock'
    try:
        lock.mkdir()
    except FileExistsError:
        raise ValueError(f'Generation lock exists: {lock}. Check for an active run before removing a stale lock.')
    try:
        run.mkdir(parents=True)
        (run / 'schema.json').write_text(json.dumps(schema, indent=2))
        (run / 'prompt.txt').write_text(prompt)
        (run / 'invocation.json').write_text(json.dumps({'command': cmd, 'references': [{'path': str(p), 'sha256': digest(p)} for p in refs]}, indent=2))
        print(f'Generating {len(missing)} asset(s); run records: {run}', flush=True)
        with (run / 'events.jsonl').open('w') as events, (run / 'codex.log').open('w') as log:
            proc = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=events, stderr=log, text=True, start_new_session=True)
            try:
                proc.communicate(prompt, timeout=args.timeout)
            except (subprocess.TimeoutExpired, KeyboardInterrupt):
                os.killpg(proc.pid, signal.SIGTERM)
                try:
                    proc.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    os.killpg(proc.pid, signal.SIGKILL)
                    proc.wait()
                print(f'Interrupted/timed out; inspect {run} before retrying.', file=sys.stderr)
                return 124
        if proc.returncode:
            print(f'CLI failed ({proc.returncode}); inspect {run}', file=sys.stderr)
            return proc.returncode if proc.returncode > 0 else 1
        result = json.loads((run / 'result.json').read_text())
        if result.get('backend') != 'built-in image_gen':
            raise ValueError(f'Built-in generation unavailable: {result.get("error")} (see {run})')
        delivered, errors = [], []
        seen = set()
        for asset in result.get('assets', []):
            try:
                name = asset['name']
                if name not in missing or name in seen:
                    raise ValueError(f'Unexpected or duplicate output: {name}')
                seen.add(name)
                source = Path(asset['source']).resolve()
                if not source.is_relative_to((run / 'generated').resolve()):
                    raise ValueError(f'Source must be saved in this run: {source}')
                info = png_info(source, required[name])
                for sub in ['originals', 'in']:
                    target = folder / sub / name
                    target.parent.mkdir(exist_ok=True)
                    if target.exists():
                        if digest(target) != info['sha256']:
                            raise ValueError(f'Existing file differs; use a new slug/version: {target}')
                    else:
                        with target.open('xb') as out, source.open('rb') as src:
                            shutil.copyfileobj(src, out)
                    if digest(target) != info['sha256']:
                        raise ValueError(f'Copy verification failed: {target}')
                delivered.append({**asset, **info})
            except (ValueError, KeyError, OSError) as exc:
                errors.append(str(exc))
        incomplete = [name for name in missing if name not in {a['name'] for a in delivered}]
        report = {**result, 'assets': delivered, 'run': str(run), 'validation_errors': errors,
                  'missing': incomplete, 'provenance_note': 'Backend/model/prompt/reference fields are agent-reported; PNG metadata and SHA-256 hashes are locally checked.'}
        (run / 'generation.json').write_text(json.dumps(report, indent=2))
        # Per-run history survives this latest-run pointer/report.
        (folder / 'generation.json').write_text(json.dumps(report, indent=2))
        if incomplete or errors or result.get('error'):
            print(json.dumps({'missing': incomplete, 'errors': errors, 'agent_error': result.get('error'), 'run': str(run)}, indent=2))
            return 2
        print(f'DONE: originals preserved in {folder}/originals; delivery in {folder}/in')
        return 0
    finally:
        lock.rmdir()


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (ValueError, OSError, ImportError, KeyError) as exc:
        print(f'Art generation failed: {exc}', file=sys.stderr)
        sys.exit(2)
