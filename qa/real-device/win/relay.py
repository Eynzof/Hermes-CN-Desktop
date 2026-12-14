"""stdio <-> HTTP relay: lets the controller talk JSON lines to the agent living in the interactive
scheduled task. Runs in the ssh session on the Windows machine:  python -u relay.py --port 29546
"""
from __future__ import annotations

import argparse
import json
import sys
import urllib.request

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=29546)
    a = ap.parse_args()
    url = f"http://127.0.0.1:{a.port}/op"
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = None
        try:
            msg = json.loads(line)
            req = urllib.request.Request(url, data=line.encode(), method="POST", headers={"content-type": "application/json"})
            with OPENER.open(req, timeout=3600) as r:
                out = r.read().decode()
        except Exception as e:  # noqa: BLE001
            out = json.dumps({"id": (msg or {}).get("id") if isinstance(msg, dict) else None, "ok": False, "err": f"relay: {e}"})
        sys.stdout.write(out.strip() + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
