"""Print the first link in the newest Mailpit message (local gateway test only)."""
import json
import re
import sys
import urllib.request

BASE = "http://127.0.0.1:18025/api/v1"  # Mailpit API, loopback only


def get(path: str) -> dict:
    with urllib.request.urlopen(f"{BASE}{path}") as resp:  # noqa: S310 - fixed loopback URL
        return json.load(resp)


newest = get("/messages?limit=1")["messages"][0]
text = get(f"/message/{newest['ID']}")["Text"]
sys.stdout.write(re.search(r"https://\S+", text).group(0))
