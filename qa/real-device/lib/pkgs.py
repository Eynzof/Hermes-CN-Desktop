"""Find a test package by version or path, verify it, read its release fragments."""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

from . import execs
from .site import SITE

LOCAL_QA = Path(SITE["local_qa_dir"] or "/nonexistent")   # the hub's package root as mounted on the controller
HOST_QA_REL = SITE["host_qa_dir"]                          # the same root, relative to the hub's $HOME
PLAT_DIR = {"mac": "release-darwin-arm64", "win": "release-win32-x64"}
ZIP_GLOB = {"mac": "*aarch64-macos-portable.zip", "win": "*x64-windows-portable.zip"}
MAC_ARCH = "arm64"
# any release dir means the new layout (a package may arrive one platform at a time)
ALL_DIRS = ("release-darwin-arm64", "release-darwin-x64", "release-win32-x64")


def set_mac_arch(arch: str) -> None:
    """Test the mac x64 build (under Rosetta) instead of arm64. Results are reported under <executor>-x64."""
    global MAC_ARCH
    MAC_ARCH = arch
    PLAT_DIR["mac"] = "release-darwin-x64" if arch == "x64" else "release-darwin-arm64"
    ZIP_GLOB["mac"] = "*x64-macos-portable.zip" if arch == "x64" else "*aarch64-macos-portable.zip"


def sha256(p: Path) -> str:
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


class Package:
    def __init__(self, spec: str):
        p = Path(spec).expanduser()
        if p.is_dir():
            self.dir = p.resolve()
        else:
            self.dir = LOCAL_QA / spec
        if not self.dir.is_dir():
            raise SystemExit(f"package dir not found: {self.dir}")
        self.version = self.dir.name
        # old releases (0.9.7) keep zips at top level; a package may arrive one platform at a time
        self.flat = not any((self.dir / d).is_dir() for d in ALL_DIRS)

    def _pdir(self, plat: str) -> Path:
        return self.dir if self.flat else self.dir / PLAT_DIR[plat]

    def zip_name(self, plat: str) -> str:
        hits = sorted(self._pdir(plat).glob(ZIP_GLOB[plat]))
        if not hits:
            raise SystemExit(f"no {plat} portable zip in {self._pdir(plat)}")
        return hits[0].name

    def local_zip(self, plat: str) -> Path:
        return self._pdir(plat) / self.zip_name(plat)

    def host_zip(self, plat: str) -> str:
        rel = self._pdir(plat).relative_to(LOCAL_QA)
        return f"{HOST_QA_REL}/{rel}/{self.zip_name(plat)}"

    def fragment(self, plat: str) -> dict:
        hits = sorted(self._pdir(plat).glob("release-fragment-*.json"))
        return json.loads(hits[0].read_text(encoding="utf-8")) if hits else {}

    def sums(self) -> dict:
        """SHA256SUMS plus per-platform SHA256SUMS.<plat> files (a package may arrive one platform at a time)."""
        out = {}
        for f in sorted(self.dir.glob("SHA256SUMS*")):
            try:
                text = f.read_text(errors="replace")
            except OSError:
                continue
            for line in text.splitlines():
                m = re.match(r"([0-9a-f]{64})\s+\*?(.+)$", line.strip().strip("\0"))
                if m:
                    out.setdefault(m.group(2), m.group(1))
        return out

    def verify(self, plat: str) -> dict:
        z = self.local_zip(plat)
        rel = str(z.relative_to(self.dir))
        want = self.sums().get(rel)
        got = sha256(z)
        return {"file": rel, "sha256": got, "expected": want, "ok": bool(want) and want == got, "bytes": z.stat().st_size}

    @property
    def desktop_sha(self) -> str:
        for plat in ("mac", "win"):
            s = self.fragment(plat).get("desktopSha")
            if s:
                return s
        return ""


def ensure_dist(desktop_sha: str) -> str:
    """Build (once) the web UI of this desktop commit on the host; return its dist dir relative to host $HOME."""
    w = f"{SITE['host_work']}/worktrees/rdqa-ui-{desktop_sha[:8]}"
    out = execs.host(f"test -f {w}/web/dist/index.html && echo have || echo need", timeout=30).strip()
    if out == "have":
        return f"{w}/web/dist"
    path = f"export PATH={SITE['host_path_prefix']}:$PATH; " if SITE.get("host_path_prefix") else ""
    cmd = (f"cd ~/{SITE['host_desktop_repo']} && (git cat-file -e {desktop_sha}^{{commit}} || git fetch -q origin) && "
           f"(test -d ~/{w} || git worktree add --detach ~/{w} {desktop_sha}) && cd ~/{w} && "
           f"zsh -lic '{path}nice pnpm install --frozen-lockfile >/dev/null && "
           "nice pnpm --filter @hermes/web build:desktop >/dev/null' && test -f web/dist/index.html && echo built")
    r = execs.host(cmd, timeout=1800)
    if "built" not in r:
        raise SystemExit("web dist build failed on host: " + r[-500:])
    return f"{w}/web/dist"
