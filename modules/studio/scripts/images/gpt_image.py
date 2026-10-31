#!/usr/bin/env python3
"""OpenAI GPT Image client. Stdlib only (Python 3.9+). Guide: reference/static-ads.md.

Key: $OPENAI_API_KEY, else <skill>/.env, else <repo>/.env.

    gpt_image.py check                                   # key works + image models on it
    gpt_image.py gen --prompt "..." --size 1088x1360 --out /tmp/cs/ads/a.png
    gpt_image.py gen --prompt-file p.txt --ref frame.png --ref logo.png --out a.png   # refs -> /v1/images/edits
    gpt_image.py gen ... --count 3 --quality medium      # 3 takes: a-1.png a-2.png a-3.png
    gpt_image.py gen ... --dry-run                       # print the request, spend nothing

Refs are numbered in the order given: Image 1, Image 2, ... (max 16). Each take writes <out>.json with the
request and token usage, so any take can be re-rolled.
"""
import argparse
import base64
import json
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

BASE = "https://api.openai.com/v1"
HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(os.path.dirname(HERE))
NAME = "OPENAI_API_KEY"
DEFAULT_MODEL = "gpt-image-2.5-sunburst"
# $ per 1M tokens (standard tier, 2026-10), same for every live GPT Image model.
PRICE_IN, PRICE_OUT = 8.0, 30.0


sys.path.insert(0, os.path.normpath(os.path.join(HERE, '../../..')))
from klin_env import key as env_key  # noqa: E402


def find_key():
    return env_key(NAME)


def key_or_exit():
    key = find_key()
    if not key:
        sys.exit("No %s: set it in Klin Setup (Klin .env)." % NAME)
    return key


def multipart(fields, files):
    boundary = uuid.uuid4().hex
    out = []
    for k, v in fields.items():
        out.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n" % (boundary, k, v)).encode())
    for k, path in files:
        mime = mimetypes.guess_type(path)[0] or "image/png"
        head = "--%s\r\nContent-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\nContent-Type: %s\r\n\r\n" % (
            boundary, k, os.path.basename(path), mime)
        with open(path, "rb") as f:
            out.append(head.encode() + f.read() + b"\r\n")
    out.append(("--%s--\r\n" % boundary).encode())
    return b"".join(out), "multipart/form-data; boundary=" + boundary


def request(method, path, body=None, files=None, retries=4):
    """Returns parsed JSON. Retries 429 and 5xx; exits with the API's message on other errors."""
    headers = {"Authorization": "Bearer " + key_or_exit()}
    data = None
    if files:
        data, headers["Content-Type"] = multipart(body, files)
    elif body is not None:
        data, headers["Content-Type"] = json.dumps(body).encode(), "application/json"
    for attempt in range(retries + 1):
        req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            text = e.read().decode(errors="replace")
            if e.code in (429, 500, 502, 503, 504) and attempt < retries and "credits" not in text and "quota" not in text:
                time.sleep(2 ** attempt * 3)
                continue
            try:
                text = json.loads(text)["error"]["message"]
            except (ValueError, KeyError, TypeError):
                pass
            sys.exit("OpenAI %s %s: %s" % (e.code, path, text))


def cost(usage):
    if not usage:
        return None
    return round((usage.get("input_tokens", 0) * PRICE_IN + usage.get("output_tokens", 0) * PRICE_OUT) / 1e6, 4)


def generate(prompt, out, refs=(), size="1024x1024", quality="high", model=DEFAULT_MODEL, count=1, dry=False):
    """Writes out (or out-1.., out-2.. when count > 1); returns the paths."""
    if len(refs) > 16:
        sys.exit("At most 16 refs, got %d" % len(refs))
    fields = {"model": model, "prompt": prompt, "size": size, "quality": quality, "n": str(count),
              "output_format": "png"}
    req = dict(fields, refs=list(refs), endpoint="edits" if refs else "generations")
    if dry:
        print(json.dumps(req, indent=2))
        return []
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    t0 = time.time()
    if refs:
        res = request("POST", "/images/edits", fields, [("image[]", p) for p in refs])
    else:
        res = request("POST", "/images/generations", dict(fields, n=count, moderation="low"))
    stem, ext = os.path.splitext(out)
    paths = [out] if count == 1 else ["%s-%d%s" % (stem, i + 1, ext or ".png") for i in range(count)]
    for p, item in zip(paths, res["data"]):
        with open(p, "wb") as f:
            f.write(base64.b64decode(item["b64_json"]))
        meta = dict(req, seconds=round(time.time() - t0), usage=res.get("usage"), cost=cost(res.get("usage")))
        with open(os.path.splitext(p)[0] + ".json", "w") as f:
            json.dump(meta, f, indent=2)
        print(p)
    print("cost ~$%s, %ds" % (cost(res.get("usage")), time.time() - t0), file=sys.stderr)
    return paths


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("check")
    g = sub.add_parser("gen")
    g.add_argument("--prompt")
    g.add_argument("--prompt-file")
    g.add_argument("--ref", action="append", default=[])
    g.add_argument("--size", default="1024x1024", help="WxH, multiples of 16, max edge 3840, ratio <= 3:1")
    g.add_argument("--quality", default="high", help="low | medium | high | xhigh | max | auto")
    g.add_argument("--model", default=DEFAULT_MODEL)
    g.add_argument("--count", type=int, default=1)
    g.add_argument("--out", required=True)
    g.add_argument("--dry-run", action="store_true")
    a = ap.parse_args()
    if a.cmd == "check":
        ids = sorted(m["id"] for m in request("GET", "/models")["data"] if "image" in m["id"])
        print("key ok; image models:", ", ".join(ids))
        return
    prompt = open(a.prompt_file).read() if a.prompt_file else a.prompt
    if not prompt:
        sys.exit("--prompt or --prompt-file")
    generate(prompt, a.out, a.ref, a.size, a.quality, a.model, a.count, a.dry_run)


if __name__ == "__main__":
    main()
