#!/usr/bin/env python3
"""Small OpenRouter client. Stdlib only (Python 3.9+).

Key: $OPENROUTER_API_KEY, else <skill>/.env, else <repo>/.env.

    openrouter.py credits                  # balance left, in dollars
    openrouter.py video-models [filter]    # video models and what each accepts
    openrouter.py get /api/v1/<path>       # any GET, prints JSON
"""
import base64
import json
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.request

BASE = "https://openrouter.ai"
HERE = os.path.dirname(os.path.abspath(__file__))
SKILL = os.path.dirname(os.path.dirname(HERE))
NAME = "OPENROUTER_API_KEY"


sys.path.insert(0, os.path.normpath(os.path.join(HERE, '../../..')))
from klin_env import key as env_key  # noqa: E402


def find_key():
    return env_key(NAME)


def key_or_exit():
    key = find_key()
    if not key:
        sys.exit("No %s: set it in Klin Setup (Klin .env)." % NAME)
    return key


def request(method, path, body=None, retries=4, raw=False):
    """Returns (status, parsed JSON or bytes). Retries 429 and 5xx."""
    url = path if path.startswith("http") else BASE + path
    data = json.dumps(body).encode() if body is not None else None
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, data=data, method=method)
        req.add_header("Authorization", "Bearer " + key_or_exit())
        req.add_header("X-Title", "content-studio")
        if data is not None:
            req.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(req, timeout=600) as r:
                payload = r.read()
                return r.status, payload if raw else json.loads(payload or b"null")
        except urllib.error.HTTPError as e:
            payload = e.read()
            if (e.code == 429 or e.code >= 500) and attempt < retries:
                wait = 5 * (attempt + 1)
                print("  %d, retrying in %ds" % (e.code, wait), file=sys.stderr)
                time.sleep(wait)
                continue
            try:
                return e.code, json.loads(payload)
            except ValueError:
                return e.code, payload.decode(errors="replace")
        except urllib.error.URLError as e:
            if attempt < retries:
                time.sleep(5)
                continue
            return 0, str(e)


def data_url(path):
    """A local file as a data: URL. http(s) and data: inputs pass through."""
    if path.startswith(("http://", "https://", "data:")):
        return path
    mime = mimetypes.guess_type(path)[0] or "application/octet-stream"
    with open(path, "rb") as f:
        return "data:%s;base64,%s" % (mime, base64.b64encode(f.read()).decode())


def credits():
    st, d = request("GET", "/api/v1/credits")
    if st != 200:
        sys.exit("credits: %s %s" % (st, d))
    return d["data"]["total_credits"] - d["data"]["total_usage"]


def video_models():
    st, d = request("GET", "/api/v1/videos/models")
    if st != 200:
        sys.exit("video models: %s %s" % (st, d))
    return d.get("data", d)


def main():
    args = sys.argv[1:]
    if not args or args[0] in ("-h", "--help"):
        print(__doc__)
        return
    if args[0] == "credits":
        print("$%.2f left" % credits())
    elif args[0] == "video-models":
        for m in video_models():
            if len(args) > 1 and args[1] not in m["id"]:
                continue
            print("%-36s %s  %s-%ss  %s" % (
                m["id"], ",".join(m.get("supported_resolutions") or []),
                min(m.get("supported_durations") or [0]), max(m.get("supported_durations") or [0]),
                ",".join(m.get("supported_frame_images") or [])))
    elif args[0] == "get" and len(args) > 1:
        st, d = request("GET", args[1])
        print(json.dumps(d, indent=1) if not isinstance(d, str) else d)
        sys.exit(0 if st == 200 else 1)
    else:
        sys.exit(__doc__)


if __name__ == "__main__":
    main()
