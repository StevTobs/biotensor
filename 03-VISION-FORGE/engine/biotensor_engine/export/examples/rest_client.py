"""BIOTENSOR model package: send pictures to Vision Runtime Pro's REST API (BT-05.01.16 example).

Start Vision Runtime Pro with this package loaded, then:

    python examples/rest_client.py picture.jpg [more pictures...] [--url http://127.0.0.1:8470] [--model MODEL_ID]

Uses only the Python standard library. The API listens on 127.0.0.1 by default; when it is opened to the
network an API key is required: pass --api-key or set BIOTENSOR_API_KEY (never hard-code keys in scripts).
Endpoints (RUNTIME_ARCHITECTURE §4): GET /v1/health, GET /v1/models, POST /v1/infer/{model_id} with the
picture bytes as the request body (Content-Type image/jpeg or image/png).
"""

from __future__ import annotations

import argparse
import json
import mimetypes
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path


def call(url: str, api_key: str | None, data: bytes | None = None, content_type: str | None = None) -> dict:
    req = urllib.request.Request(url, data=data, method="POST" if data is not None else "GET")  # noqa: S310 - user-given URL
    if content_type:
        req.add_header("Content-Type", content_type)
    if api_key:
        req.add_header("Authorization", f"Bearer {api_key}")
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:  # noqa: S310
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        body = e.read().decode("utf-8", "replace")
        sys.exit(f"HTTP {e.code}: {body}")
    except urllib.error.URLError as e:
        sys.exit(f"Cannot reach Vision Runtime at {url}: {e.reason}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("pictures", nargs="+", type=Path)
    ap.add_argument("--url", default="http://127.0.0.1:8470")
    ap.add_argument("--model", help="model id from GET /v1/models; default: the first loaded model")
    ap.add_argument("--api-key", default=os.environ.get("BIOTENSOR_API_KEY"))
    args = ap.parse_args()
    base = args.url.rstrip("/")
    health = call(f"{base}/v1/health", args.api_key)
    print(json.dumps({"health": health}, ensure_ascii=False))
    model_id = args.model or call(f"{base}/v1/models", args.api_key)["models"][0]["model_id"]
    for path in args.pictures:
        ctype = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        result = call(f"{base}/v1/infer/{model_id}", args.api_key, path.read_bytes(), ctype)
        print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
