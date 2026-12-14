"""Launch, observe, quit and clean up a portable Hermes Desktop on macOS.

Everything a run touches lives under one run directory:

  <run>/app/<portable dir>/Hermes Agent CN Desktop.app
  <run>/home/            HOME and CFFIXED_USER_HOME (CoreFoundation / WebKit paths)
  <run>/home/.hermes     HERMES_HOME (where an "official" Hermes would live)
  <run>/tmp/             TMPDIR
  <run>/rt/              HERMES_DESKTOP_RUNTIME_ROOT (desktop data, hermes-home, ui)
  <run>/locks/           HERMES_GATEWAY_LOCK_DIR
  <run>/logs/            app stdout/stderr

Only processes whose command line contains the run directory are ever
signalled, and each PID is re-checked against its start time before a kill.
"""
from __future__ import annotations

import json
import os
import secrets
import shutil
import signal
import subprocess
import time
from pathlib import Path

APP_NAME = "Hermes Agent CN Desktop.app"
EXE_REL = "Contents/MacOS/hermes-agent-cn-desktop"
BUNDLE_ID = "cn.org.hermesagent.desktop"

DROP_PREFIXES = ("HERMES_", "TAURI_", "CLAUDE", "ANTHROPIC", "OPENAI", "WEBVIEW2_")
DROP_KEYS = {"http_proxy", "https_proxy", "all_proxy", "no_proxy", "ftp_proxy"}


class RunDirs:
    """One "box" (main, upg, ...) inside a run dir. Process/launchd ownership is by `base` (the whole run)."""

    def __init__(self, run: Path, base: Path | None = None):
        self.run = Path(run).resolve()
        self.base = Path(base).resolve() if base else self.run
        self.slot = "app"            # "app" = package under test, "app-prev" = previous release
        self.home = self.run / "home"
        self.hermes_home = self.home / ".hermes"
        self.tmp = self.run / "tmp"
        self.rt = self.run / "rt"
        self.locks = self.run / "locks"
        self.logs = self.run / "logs"

    @property
    def app_root(self) -> Path:
        return self.run / self.slot

    def make(self) -> "RunDirs":
        for p in (self.app_root, self.home, self.tmp, self.rt, self.locks, self.logs):
            p.mkdir(parents=True, exist_ok=True)
        return self

    def app(self) -> Path:
        found = sorted(self.app_root.glob(f"*/{APP_NAME}")) or sorted(self.app_root.glob(APP_NAME))
        if not found:
            raise FileNotFoundError(f"no {APP_NAME} under {self.app_root}")
        return found[0]


def unzip_portable(zip_path: Path, dirs: RunDirs) -> Path:
    subprocess.run(["ditto", "-x", "-k", str(zip_path), str(dirs.app_root)], check=True)
    return dirs.app()


def build_env(dirs: RunDirs, api_port: int, token: str, extra: dict | None = None) -> dict:
    env = {k: v for k, v in os.environ.items()
           if not k.startswith(DROP_PREFIXES) and k.lower() not in DROP_KEYS}
    env.update(
        HOME=str(dirs.home),
        CFFIXED_USER_HOME=str(dirs.home),
        TMPDIR=str(dirs.tmp) + "/",
        HERMES_HOME=str(dirs.hermes_home),
        HERMES_DESKTOP_RUNTIME_ROOT=str(dirs.rt),
        HERMES_GATEWAY_LOCK_DIR=str(dirs.locks),
        HERMES_DESKTOP_API_PORT=str(api_port),
        HERMES_DESKTOP_SESSION_TOKEN=token,
        HERMES_NO_ANALYTICS="1",
        NO_PROXY="127.0.0.1,localhost",
        RUST_LOG=env.get("RUST_LOG", "info"),
    )
    if extra:
        env.update(extra)
    return env


def new_token() -> str:
    return secrets.token_urlsafe(32)


# ---------------------------------------------------------------- processes
def ps_all() -> list[dict]:
    out = subprocess.run(["ps", "-axwwo", "pid=,ppid=,lstart=,command="],
                         capture_output=True, text=True).stdout
    rows = []
    for line in out.splitlines():
        parts = line.split(None, 7)
        if len(parts) < 8:
            continue
        pid, ppid = int(parts[0]), int(parts[1])
        lstart = " ".join(parts[2:7])
        rows.append({"pid": pid, "ppid": ppid, "start": lstart, "cmd": parts[7]})
    return rows


def mine(dirs: RunDirs, extra_roots: tuple = ()) -> list:
    """Processes of this run: command line under the run dir (plus their descendants),
    never this agent or its own helpers."""
    rows = ps_all()
    key = str(dirs.base) + "/"
    ids = {r["pid"] for r in rows if key in r["cmd"]} | set(extra_roots)
    changed = True
    while changed:
        changed = False
        for r in rows:
            if r["pid"] not in ids and r["ppid"] in ids:
                ids.add(r["pid"])
                changed = True
    own = {os.getpid()}
    changed = True
    while changed:
        changed = False
        for r in rows:
            if r["pid"] not in own and r["ppid"] in own:
                own.add(r["pid"])
                changed = True
    return [r for r in rows if r["pid"] in ids and r["pid"] not in own]


def kill_mine(dirs: RunDirs, sig: int = signal.SIGKILL) -> list[int]:
    victims = mine(dirs)
    now = {r["pid"]: r["start"] for r in ps_all()}
    killed = []
    for r in sorted(victims, key=lambda r: -r["pid"]):
        if now.get(r["pid"]) != r["start"]:
            continue  # pid reused or gone
        try:
            os.kill(r["pid"], sig)
            killed.append(r["pid"])
        except ProcessLookupError:
            pass
    return killed


def main_pid(dirs: RunDirs) -> int | None:
    exe = str(dirs.app() / EXE_REL)
    for r in ps_all():
        if r["cmd"].startswith(exe):
            return r["pid"]
    return None


# ---------------------------------------------------------------- launch / quit
def launch(dirs: RunDirs, env: dict, mode: str = "open", hidden: bool = False, app_args=None) -> int | None:
    """mode=open: LaunchServices, in the background (-g), optionally hidden (-j).
    mode=exec: run the binary directly as our child."""
    app = dirs.app()
    log = dirs.logs / "app.log"
    if mode == "exec":
        f = open(log, "ab")
        p = subprocess.Popen([str(app / EXE_REL)] + list(app_args or []), cwd=str(dirs.run), env=env, stdout=f,
                             stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, start_new_session=True)
        return p.pid
    args = ["open", "-n", "-g"] + (["-j"] if hidden else [])
    base = {k: os.environ.get(k) for k in env}
    for k, v in env.items():
        if base.get(k) != v or k in ("HOME", "TMPDIR"):
            args += ["--env", f"{k}={v}"]
    # values set in the GUI session that we must neutralise
    for k in ("http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
        if k not in env:
            args += ["--env", f"{k}="]
    args += ["--stdout", str(log), "--stderr", str(log), str(app)]
    if app_args:
        args += ["--args"] + list(app_args)
    subprocess.run(args, check=True, env={"PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "HOME": os.environ.get("HOME", "")})
    for _ in range(100):
        pid = main_pid(dirs)
        if pid:
            return pid
        time.sleep(0.1)
    return None


def quit_app(pid: int, how: str = "nsapp", timeout: float = 30.0) -> dict:
    """how=nsapp: NSRunningApplication.terminate (same path as Cmd+Q); how=term: SIGTERM."""
    t = time.time()
    if how == "nsapp":
        js = ("ObjC.import('AppKit'); var a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(%d);"
              " a ? a.terminate : false" % pid)
        r = subprocess.run(["osascript", "-l", "JavaScript", "-e", js], capture_output=True, text=True, timeout=20)
        sent = r.stdout.strip()
    else:
        os.kill(pid, signal.SIGTERM)
        sent = "SIGTERM"
    while time.time() - t < timeout:
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            return {"exited": True, "secs": round(time.time() - t, 2), "sent": sent}
        time.sleep(0.2)
    return {"exited": False, "secs": round(time.time() - t, 2), "sent": sent}


def frontmost() -> str:
    r = subprocess.run("lsappinfo info -only bundleid $(lsappinfo front)", shell=True,
                       capture_output=True, text=True)
    return r.stdout.strip()


def launchd_labels(pattern: str = "hermes") -> list[str]:
    out = subprocess.run(["launchctl", "list"], capture_output=True, text=True).stdout
    return [l for l in out.splitlines() if pattern in l.lower()]


def own_launchd_jobs(dirs: "RunDirs") -> list[dict]:
    """launchd jobs (any label) whose program arguments point into this run dir."""
    out = []
    for line in launchd_labels("hermes"):
        parts = line.split("\t")
        if len(parts) < 3:
            continue
        label = parts[2].strip()
        if label.startswith("application."):
            continue  # the GUI app's own per-launch label, owned by launchd
        info = subprocess.run(["launchctl", "list", label], capture_output=True, text=True).stdout
        if str(dirs.base) + "/" in info:
            out.append({"label": label, "pid": parts[0].strip(), "status": parts[1].strip()})
    return out


def remove_launchd(label: str) -> bool:
    if not label.startswith("com.nousresearch.hermes.runtime."):
        return False
    return subprocess.run(["launchctl", "remove", label], capture_output=True).returncode == 0


# ---------------------------------------------------------------- real-home guard (ISO-04)
def real_home() -> Path:
    import pwd
    return Path(pwd.getpwuid(os.getuid()).pw_dir)


def launchd_view(homes) -> dict:
    """Names only: hermes-looking plists in each home's LaunchAgents, and hermes labels in `launchctl list`."""
    import re as _re
    pat = _re.compile(r"hermes|cn\.org\.hermesagent", _re.I)
    plists = {}
    for h in homes:
        d = Path(h) / "Library" / "LaunchAgents"
        plists[str(h)] = sorted(x.name for x in d.glob("*.plist") if pat.search(x.name)) if d.is_dir() else []
    out = subprocess.run(["launchctl", "list"], capture_output=True, text=True, timeout=30).stdout
    labels = sorted({ln.split("\t")[-1] for ln in out.splitlines()[1:] if pat.search(ln)})
    return {"plists": plists, "labels": labels}


def _confdir(name: str):
    try:
        out = subprocess.run(["getconf", name], capture_output=True, text=True, timeout=10).stdout.strip()
        return Path(out) if out else None
    except Exception:  # noqa: BLE001
        return None


def top_names(home: Path) -> dict:
    """Names only: entries directly under the real home, its Library, and Library/LaunchAgents."""
    out = {}
    for key, d in (("home", home), ("Library", home / "Library"), ("LaunchAgents", home / "Library" / "LaunchAgents")):
        try:
            out[key] = sorted(x.name for x in d.iterdir())
        except OSError:
            out[key] = []
    return out


def changed_outside(home: Path, run: Path, since: float, exclude) -> list:
    """Entries (depth 1 under each root) whose mtime is >= since, outside the run dir. Names and mtimes only."""
    lib = home / "Library"
    roots = [home, home / ".cache", home / ".config", home / ".local" / "share",
             lib / "Application Support", lib / "Caches", lib / "Preferences", lib / "Logs", lib / "WebKit",
             lib / "HTTPStorages", lib / "Saved Application State", lib / "LaunchAgents", lib / "Containers",
             Path("/private/tmp")]
    for name in ("DARWIN_USER_CACHE_DIR", "DARWIN_USER_TEMP_DIR"):
        d = _confdir(name)
        if d:
            roots.append(d)
    ex = [str(Path(e).expanduser()) for e in exclude] + [str(run)]
    out = []
    for r in roots:
        try:
            kids = list(r.iterdir())
        except OSError:
            continue
        for k in kids:
            ks = str(k)
            if any(ks == e or ks.startswith(e.rstrip("/") + "/") for e in ex):
                continue
            try:
                st = k.lstat()
            except OSError:
                continue
            if st.st_mtime >= since:
                out.append({"path": ks.replace(str(home), "~"), "mtime": round(st.st_mtime, 1), "dir": k.is_dir()})
    return out


def guarded_paths(home: Path) -> list[Path]:
    lib = home / "Library"
    return [
        lib / "WebKit" / BUNDLE_ID,
        lib / "Caches" / BUNDLE_ID,
        lib / "HTTPStorages" / BUNDLE_ID,
        lib / "HTTPStorages" / f"{BUNDLE_ID}.binarycookies",
        lib / "Preferences" / f"{BUNDLE_ID}.plist",
        lib / "Saved Application State" / f"{BUNDLE_ID}.savedState",
        lib / "Application Support" / BUNDLE_ID,
        lib / "Logs" / BUNDLE_ID,
        home / ".hermes",
    ]


def snapshot(paths: list[Path]) -> dict:
    """Metadata only: per guarded path, file count, total size, newest mtime, digest of (path,size,mtime)."""
    import hashlib
    out = {}
    for p in paths:
        if not p.exists() and not p.is_symlink():
            out[str(p)] = None
            continue
        h = hashlib.sha256()
        n = size = 0
        newest = 0
        items = [p] if not p.is_dir() else [p] + sorted(p.rglob("*"))
        for q in items:
            try:
                st = q.lstat()
            except OSError:
                continue
            n += 1
            size += st.st_size
            newest = max(newest, st.st_mtime_ns)
            h.update(f"{q}|{st.st_size}|{st.st_mtime_ns}".encode())
        out[str(p)] = {"files": n, "bytes": size, "newest_mtime_ns": newest, "digest": h.hexdigest()[:16]}
    return out


def snapshot_diff(a: dict, b: dict) -> list[str]:
    return [k for k in sorted(set(a) | set(b)) if a.get(k) != b.get(k)]


def save_json(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")


# ----------------------------------------------------------------- older runs
PRUNE_PARTS = ("app", "rt/versions")  # the unpacked App and kernel copies; logs/, the rest of rt/ and app-prev stay
NOT_RUNS = {"runs", "ui", "pkgs", "harness", "run", "tools"}  # siblings of the run dirs under the mac base


def _boxes(run_dir: Path) -> list:
    """The boxes of a run dir (a dir with logs/ and rt/): <run>/<executor>/<box>, or shallower in old layouts."""
    found = []
    for d in [run_dir, *run_dir.glob("*"), *run_dir.glob("*/*")]:
        if d.is_dir() and not d.is_symlink() and (d / "logs").is_dir() and (d / "rt").is_dir():
            found.append(d)
    return found


def _last_activity(boxes) -> float:
    t = 0.0
    for b in boxes:
        for f in [b / "logs", *(b / "logs").glob("*")]:
            try:
                t = max(t, f.stat().st_mtime)
            except OSError:
                pass
    return t


def _size(p: Path) -> int:
    n = 0
    for root, _dirs, files in os.walk(p):
        for f in files:
            try:
                n += os.lstat(os.path.join(root, f)).st_size
            except OSError:
                pass
    return n


def _pids_under(prefix: str) -> list:
    out = subprocess.run(["/bin/ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
    return [int(ln.split(None, 1)[0]) for ln in out.splitlines() if prefix in ln and ln.strip().split(None, 1)[0].isdigit()]


def _rmtree(p: Path):
    def fix(func, path, _exc):
        try:
            os.chmod(os.path.dirname(path), 0o700)
            if os.path.isdir(path) and not os.path.islink(path):
                os.chmod(path, 0o700)
            func(path)
        except OSError:
            pass
    shutil.rmtree(p, onerror=fix)


def prune_runs(base: Path, current: str = "", keep: int = 2, dry: bool = False, idle_s: int = 1800) -> dict:
    """Older run dirs under the mac base: delete their unpacked App and kernel copies (PRUNE_PARTS), which can be
    unpacked again from the package; logs/, hermes-home and the evidence under runs/ stay. The newest `keep` runs
    (the current one counts) stay whole, and so does a run that may be in use: a process runs from it, or its logs
    changed in the last idle_s seconds."""
    base = Path(base)
    runs = []
    for d in base.iterdir():
        if d.name in NOT_RUNS or d.name == current or d.is_symlink() or not d.is_dir():
            continue
        boxes = _boxes(d)
        if boxes:
            runs.append((_last_activity(boxes), d, boxes))
    runs.sort(key=lambda x: x[0], reverse=True)
    free0 = shutil.disk_usage(base).free
    out = {"keep": keep, "kept": [current] if current else [], "pruned": [], "busy": [], "dry": dry}
    slots = max(0, keep - (1 if current else 0))
    for i, (t, d, boxes) in enumerate(runs):
        if i < slots:
            out["kept"].append(d.name)
            continue
        parts = [b / x for b in boxes for x in PRUNE_PARTS if (b / x).is_dir() and not (b / x).is_symlink()]
        if not parts:
            continue
        pids = _pids_under(str(d) + "/")
        if pids or time.time() - t < idle_s:
            out["busy"].append({"run": d.name, "pids": pids, "idle_s": round(time.time() - t)})
            continue
        size = sum(_size(x) for x in parts)
        if not dry:
            for x in parts:
                _rmtree(x)
        left = [str(x) for x in parts if x.exists()]
        out["pruned"].append({"run": d.name, "parts": len(parts), "bytes": size, "left": left})
    out["freed_bytes"] = (sum(x["bytes"] for x in out["pruned"]) if dry
                          else max(0, shutil.disk_usage(base).free - free0))
    out["free_bytes"] = shutil.disk_usage(base).free
    return out
