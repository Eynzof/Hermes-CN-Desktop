"""Site configuration: which machines, how to reach them, where packages live.

The repository is public, so host names, addresses, user names and local paths are not in the code.
They come from a JSON file outside the repo: $RDQA_SITE, else ~/.config/hermes-qa/rdqa-site.json.
See site.example.json for the fields.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

PATH = Path(os.environ.get("RDQA_SITE") or Path.home() / ".config/hermes-qa/rdqa-site.json")

DEFAULTS = {
    "host": "host",                              # ssh alias of the hub machine (packages, gate, git)
    "host_qa_dir": "qa-packages",                # package root, relative to the hub's $HOME
    "local_qa_dir": "",                          # the same package root as seen from the controller (optional mount)
    "host_desktop_repo": "Hermes-CN-Desktop",    # Desktop checkout on the hub, relative to its $HOME
    "host_work": ".cache/hermes-qa",             # hub work dir: rdqa/ (gate, evidence), worktrees/
    "host_path_prefix": "",                      # prepended to PATH on the hub for the web build (node/pnpm)
    "mac_base": ".cache/hermes-qa/real-device",  # run root on mac executors, relative to $HOME (runs/ = evidence on the controller)
    "win_base": "C:/HermesAcceptance/rdqa",      # run root on the Windows executor
    "notes_dir": "",                             # optional: also copy report.zh.md here
    "a7": {"label": "mac arm64 (local VM)", "keep_runs": 2},  # keep_runs: newest runs kept whole (see rdqa prune)
    "mb": {"ssh": "", "ssh_opts": [], "label": "mac arm64 (remote)", "min_idle_s": 1800, "keep_runs": 1},
    "win": {"ssh": "", "ssh_opts": [], "label": "Windows x64", "min_idle_s": 1800},
}


def load() -> dict:
    cfg = json.loads(json.dumps(DEFAULTS))
    if PATH.exists():
        user = json.loads(PATH.read_text(encoding="utf-8"))
        for k, v in user.items():
            if isinstance(v, dict) and isinstance(cfg.get(k), dict):
                cfg[k].update(v)
            else:
                cfg[k] = v
    return cfg


SITE = load()
