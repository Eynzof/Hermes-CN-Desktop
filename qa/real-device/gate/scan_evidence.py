"""Run on the host: does any evidence file contain the Strata key? Prints only counts, never the key.

  python3 scan_evidence.py --key-file ~/.cache/hermes-qa/strata.key ~/.cache/hermes-qa/rdqa/runs/<run-id>
"""
from __future__ import annotations

import argparse
import os
import sys


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--key-file", required=True)
    ap.add_argument("paths", nargs="+")
    a = ap.parse_args()
    key = open(os.path.expanduser(a.key_file), "rb").read().strip()
    if len(key) < 8:
        sys.exit("key file looks empty")
    needles = [key, key[:16], key[-16:]]
    files = hits = 0
    for root in a.paths:
        for dp, _dn, fns in os.walk(os.path.expanduser(root)):
            for n in fns:
                files += 1
                try:
                    b = open(os.path.join(dp, n), "rb").read()
                except OSError:
                    continue
                if any(x in b for x in needles):
                    hits += 1
                    print("HIT", os.path.relpath(os.path.join(dp, n), os.path.expanduser(root)))
    print(f"scanned {files} files, {hits} contain the key or a 16-char slice of it")
    sys.exit(1 if hits else 0)


if __name__ == "__main__":
    main()
