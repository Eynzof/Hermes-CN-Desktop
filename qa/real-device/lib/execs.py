"""Executors: where a run happens, how its agent is reached, how files get there.

  a7   the controller itself (a mac VM). Agent = local subprocess.
  mb   a remote mac. Agent over `ssh <hub>` -> `ssh <mb.ssh>`, reverse-forwarding the gate port.
  win  a Windows machine. A daemon in an interactive scheduled task owns the GUI; a relay over
       `ssh <hub>` -> `ssh <win.ssh>` forwards our JSON lines to it.

Machine names and addresses come from lib/site.py (a JSON file outside the repo).
Every remote command is built with shlex so paths survive two shells.
"""
from __future__ import annotations

import shlex
import subprocess
import time
from pathlib import Path

from . import transport
from .site import SITE

CODE = Path(__file__).resolve().parents[1]          # qa/real-device
HOST = SITE["host"]
_OPTS = ["-o", "BatchMode=yes", "-o", "ServerAliveInterval=30", "-o", "ConnectTimeout=15"]
SSH = ["ssh"] + _OPTS
WIN_OPTS = " ".join(shlex.quote(x) for x in SITE["win"]["ssh_opts"])
WIN_SSH = " ".join(["ssh"] + _OPTS) + (" " + WIN_OPTS if WIN_OPTS else "")
WIN_ADDR = SITE["win"]["ssh"]
MB_SSH = " ".join(["ssh"] + _OPTS + [shlex.quote(x) for x in SITE["mb"]["ssh_opts"]])
MB_ADDR = SITE["mb"]["ssh"]
WIN_BASE = SITE["win_base"]
MAC_BASE = SITE["mac_base"]                        # relative to $HOME on mac executors
HOST_RDQA = "~/" + SITE["host_work"] + "/rdqa"

PORTS = {"api": 29120, "drv": 29545, "ctl": 29546, "fake": 29199, "webhook": 29644, "cdp": 29222}
GATE = {"a7": 28080, "win": 28081, "mb": 28082}
GATE_ADMIN = 28089


class Blocked(RuntimeError):
    """The machine cannot run the cases now (e.g. its screen is locked): not started, exit 2."""


class Busy(RuntimeError):
    """Someone is using the machine (recent input, or their own Hermes is open): try later."""


def check_idle(ex) -> dict:
    """Refuse to drive a machine someone is using (site: <executor>.min_idle_s, default 1800)."""
    need = float(SITE.get(ex.name, {}).get("min_idle_s", 1800))
    r = ex.call("idle", timeout=60)
    ex.info["idle"] = r
    if r.get("other_hermes"):
        raise Busy(f"{ex.name}: other Hermes running: {[o.get('path') or o.get('cmd') for o in r['other_hermes']][:3]}")
    if 0 <= r.get("idle_s", -1) < need:
        raise Busy(f"{ex.name}: last input {r['idle_s']:.0f}s ago (< {need:.0f}s)")
    if r.get("screen_locked"):
        if SITE.get(ex.name, {}).get("when_locked") == "no-page":
            # the runner runs only cases that never drive the page (pkg phase, no_page); the rest SKIP
            ex.page_skip = ("locked", f"{ex.name} 锁屏，WKWebView 被挂起")
            return r
        raise Blocked(f"{ex.name}: screen is locked; the App's page would be suspended (keep it unlocked with the display on)")
    return r


def sh(argv, timeout=600, check=True, input=None) -> str:
    r = subprocess.run(argv, capture_output=True, text=True, errors="replace", timeout=timeout, input=input)
    if check and r.returncode != 0:
        raise RuntimeError(f"{argv[:4]}... rc={r.returncode}: {(r.stderr or r.stdout)[-600:]}")
    return r.stdout


def host(cmd: str, timeout=600, check=True) -> str:
    return sh(SSH + [HOST, cmd], timeout=timeout, check=check)


def _port_open(port: int) -> bool:
    import socket
    s = socket.socket()
    s.settimeout(1)
    try:
        s.connect(("127.0.0.1", port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def tar_code() -> bytes:
    return subprocess.run(["tar", "-C", str(CODE), "--exclude", "__pycache__", "-cf", "-", "."],
                          capture_output=True, check=True).stdout


class Executor:
    name = "?"
    platform = "?"
    label = "?"

    def __init__(self, run_id: str, evidence: Path):
        self.run_id = run_id
        self.evidence = evidence
        self.agent: transport.Agent | None = None
        self.gate_port = GATE[self.name]
        self.info: dict = {}

    # transport
    def call(self, op, timeout=120.0, **a):
        return self.agent.call(op, timeout=timeout, **a)

    def close(self):
        if self.agent:
            self.agent.close()
            self.agent = None

    # to be provided
    def deploy(self, pkg, dist_dir_host: str, dist_sha: str):
        raise NotImplementedError

    def start(self):
        raise NotImplementedError

    def teardown(self):
        self.close()


# ----------------------------------------------------------------- A7
class A7(Executor):
    name, platform, label = "a7", "mac", SITE["a7"]["label"]

    def __init__(self, run_id, evidence):
        super().__init__(run_id, evidence)
        self.base = Path.home() / MAC_BASE
        self.run_dir = self.base / run_id / self.name
        self.tunnel = None

    def deploy(self, pkg, dist_dir_host, dist_sha, prev=None):
        self.zip = pkg.local_zip("mac")
        self.prev_zip = prev.local_zip("mac") if prev else None
        self.dist = self.base / "ui" / dist_sha[:12]
        if not (self.dist / "index.html").exists():
            self.dist.mkdir(parents=True, exist_ok=True)
            data = subprocess.run(SSH + [HOST, f"tar -C {dist_dir_host} -cf - ."], capture_output=True, check=True).stdout
            subprocess.run(["tar", "-C", str(self.dist), "-xf", "-"], input=data, check=True)
        self.run_dir.mkdir(parents=True, exist_ok=True)

    def start(self):
        # gate + admin through one local forward (reuse one that is already up)
        if _port_open(GATE["a7"]) and _port_open(GATE_ADMIN):
            self.tunnel = None
        else:
            self.tunnel = subprocess.Popen(SSH + ["-o", "ExitOnForwardFailure=yes", "-N",
                                                  "-L", f"{GATE['a7']}:127.0.0.1:{GATE['a7']}",
                                                  "-L", f"{GATE_ADMIN}:127.0.0.1:{GATE_ADMIN}", HOST],
                                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            time.sleep(1.5)
        # A fully covered WKWebView is suspended, so an unattended run lets the App keep the foreground
        # (site a7.guard_focus=false); with guard_focus the agent hands the focus back after each launch.
        argv = ["/usr/bin/python3", "-u", str(CODE / "mac" / "agent.py"), "--run", str(self.run_dir),
                "--api-port", str(PORTS["api"]), "--drv-port", str(PORTS["drv"])]
        if SITE["a7"].get("guard_focus", True):
            argv.append("--guard-focus")
        else:
            argv.append("--reveal")
        self.agent = transport.Agent(self.name, argv, self.evidence / "agent.log")
        self.info = self.call("hello")

    def paths(self):
        return {"zip": str(self.zip), "dist": str(self.dist), "prev_zip": str(self.prev_zip) if self.prev_zip else None}

    def teardown(self):
        self.close()
        if self.tunnel and self.tunnel.poll() is None:
            self.tunnel.terminate()


# ----------------------------------------------------------------- MacBook
class MacBook(Executor):
    name, platform, label = "mb", "mac", SITE["mb"]["label"]

    def remote(self, cmd: str, timeout=600, check=True, input=None) -> str:
        inner = f"{MB_SSH} {MB_ADDR} {shlex.quote(cmd)}"
        return sh(SSH + [HOST, inner], timeout=timeout, check=check, input=input)

    def deploy(self, pkg, dist_dir_host, dist_sha, prev=None):
        base = f"$HOME/{MAC_BASE}"
        self.run_rel = f"{MAC_BASE}/{self.run_id}/{self.name}"
        self.harness = f"{base}/harness/{self.run_id}"
        self.remote(f"mkdir -p {self.harness} {base}/{self.run_id}/{self.name} {base}/pkgs/{pkg.version} {base}/ui/{dist_sha[:12]}")
        # harness: A7 -> host -> MacBook
        data = tar_code()
        p = subprocess.run(SSH + [HOST, f"{MB_SSH} {MB_ADDR} {shlex.quote(f'tar -C {self.harness} -xf -')}"],
                           input=data, capture_output=True)
        if p.returncode:
            raise RuntimeError(p.stderr.decode()[-400:])
        zname = pkg.zip_name("mac")
        have = self.remote(f"test -f {base}/pkgs/{pkg.version}/{shlex.quote(zname)} && echo yes", check=False).strip()
        if have != "yes":
            host(f"scp -q -o BatchMode=yes {shlex.quote(pkg.host_zip('mac'))} {MB_ADDR}:{MAC_BASE}/pkgs/{pkg.version}/", timeout=1800)
        self.zip = f"{base}/pkgs/{pkg.version}/{zname}"
        self.prev_zip = None
        if prev:
            pz = prev.zip_name("mac")
            self.remote(f"mkdir -p {base}/pkgs/{prev.version}")
            if self.remote(f"test -f {base}/pkgs/{prev.version}/{shlex.quote(pz)} && echo yes", check=False).strip() != "yes":
                host(f"scp -q -o BatchMode=yes {shlex.quote(prev.host_zip('mac'))} {MB_ADDR}:{MAC_BASE}/pkgs/{prev.version}/", timeout=1800)
            self.prev_zip = f"{base}/pkgs/{prev.version}/{pz}"
        self.dist = f"{base}/ui/{dist_sha[:12]}"
        have = self.remote(f"test -f {self.dist}/index.html && echo yes", check=False).strip()
        if have != "yes":
            host(f"tar -C {dist_dir_host} -cf - . | {MB_SSH} {MB_ADDR} {shlex.quote(f'tar -C {self.dist} -xf -')}", timeout=600)

    def start(self):
        cmd = (f"/usr/bin/python3 -u {self.harness}/mac/agent.py --run $HOME/{self.run_rel} "
               f"--api-port {PORTS['api']} --drv-port {PORTS['drv']}"
               + (" --guard-focus" if SITE["mb"].get("guard_focus", True) else ""))
        inner = (f"{MB_SSH} -o ExitOnForwardFailure=yes -R {GATE['mb']}:127.0.0.1:{GATE['mb']} "
                 f"{MB_ADDR} {shlex.quote(cmd)}")
        self.agent = transport.Agent(self.name, SSH + [HOST, inner], self.evidence / "agent.log")
        self.info = self.call("hello")
        check_idle(self)
        self.run_abs = self.info["run"]
        home = self.run_abs.split("/" + MAC_BASE)[0]
        self.zip = self.zip.replace("$HOME", home)
        self.dist = self.dist.replace("$HOME", home)
        if self.prev_zip:
            self.prev_zip = self.prev_zip.replace("$HOME", home)

    def paths(self):
        return {"zip": self.zip, "dist": self.dist, "prev_zip": self.prev_zip}


# ----------------------------------------------------------------- Windows
class Win(Executor):
    name, platform, label = "win", "win", SITE["win"]["label"]

    def remote(self, cmd: str, timeout=600, check=True) -> str:
        return host(f"{WIN_SSH} {WIN_ADDR} {shlex.quote(cmd)}", timeout=timeout, check=check)

    def ps(self, script: str, timeout=600, check=True) -> str:
        import base64
        b64 = base64.b64encode(script.encode("utf-16-le")).decode()
        return self.remote(f"powershell -NoProfile -NonInteractive -EncodedCommand {b64}", timeout=timeout, check=check)

    def deploy(self, pkg, dist_dir_host, dist_sha, prev=None):
        self.run_dir = f"{WIN_BASE}/{self.run_id}"
        self.harness = f"{WIN_BASE}/harness/{self.run_id}"
        pk = f"{WIN_BASE}/pkgs/{pkg.version}"
        ui = f"{WIN_BASE}/ui/{dist_sha[:12]}"
        self.ps("$ErrorActionPreference='Stop'; foreach($d in '%s','%s','%s','%s'){ New-Item -ItemType Directory -Force $d | Out-Null }; 'ok'"
                % (self.run_dir, self.harness, pk, ui))
        data = tar_code()
        p = subprocess.run(SSH + [HOST, f"{WIN_SSH} {WIN_ADDR} {shlex.quote(f'tar -x -f - -C {self.harness}')}"],
                           input=data, capture_output=True)
        if p.returncode:
            raise RuntimeError(p.stderr.decode()[-400:])
        zname = pkg.zip_name("win")
        if "yes" not in self.ps(f"if(Test-Path '{pk}/{zname}'){{'yes'}}", check=False):
            host(f"scp -q -o BatchMode=yes {WIN_OPTS} {shlex.quote(pkg.host_zip('win'))} "
                 f"{WIN_ADDR}:{pk}/", timeout=1800)
        if "yes" not in self.ps(f"if(Test-Path '{ui}/index.html'){{'yes'}}", check=False):
            host(f"tar -C {dist_dir_host} -cf - . | {WIN_SSH} {WIN_ADDR} {shlex.quote(f'tar -x -f - -C {ui}')}", timeout=600)
        self.zip, self.dist = f"{pk}/{zname}", ui
        self.prev_zip = None
        if prev:
            ppk = f"{WIN_BASE}/pkgs/{prev.version}"
            pz = prev.zip_name("win")
            self.ps(f"New-Item -ItemType Directory -Force '{ppk}' | Out-Null; 'ok'")
            if "yes" not in self.ps(f"if(Test-Path '{ppk}/{pz}'){{'yes'}}", check=False):
                host(f"scp -q -o BatchMode=yes {WIN_OPTS} {shlex.quote(prev.host_zip('win'))} {WIN_ADDR}:{ppk}/", timeout=1800)
            self.prev_zip = f"{ppk}/{pz}"

    def start(self):
        out = self.ps((CODE / "win" / "task.ps1").read_text(encoding="utf-8")
                      .replace("__HARNESS__", self.harness.replace("/", "\\"))
                      .replace("__RUN__", self.run_dir.replace("/", "\\"))
                      .replace("__TASK__", f"rdqa-{self.run_id}")
                      .replace("__DO__", "start"))
        self.info["task"] = out.strip()[-300:]
        cmd = f"python -u -X utf8 -B {self.harness}/win/relay.py --port {PORTS['ctl']}"
        inner = (f"{WIN_SSH} -o ExitOnForwardFailure=yes -R {GATE['win']}:127.0.0.1:{GATE['win']} "
                 f"{WIN_ADDR} {shlex.quote(cmd)}")
        self.agent = transport.Agent(self.name, SSH + [HOST, inner], self.evidence / "agent.log")
        for _ in range(30):
            try:
                self.info.update(self.call("hello", timeout=10))
                break
            except transport.AgentError:
                time.sleep(1)
        else:
            raise RuntimeError("win agent did not answer hello")
        check_idle(self)

    def paths(self):
        return {"zip": self.zip, "dist": self.dist, "prev_zip": self.prev_zip}

    def teardown(self):
        try:
            if self.agent:
                self.call("cleanup", timeout=120)
        except transport.AgentError:
            pass
        self.close()
        try:
            out = self.ps((CODE / "win" / "task.ps1").read_text(encoding="utf-8")
                          .replace("__HARNESS__", self.harness.replace("/", "\\"))
                          .replace("__RUN__", self.run_dir.replace("/", "\\"))
                          .replace("__TASK__", f"rdqa-{self.run_id}")
                          .replace("__DO__", "stop"), check=False)
            self.info["task_removed"] = out.strip()[-200:]
        except Exception as e:  # noqa: BLE001
            self.info["task_removed"] = f"ERR {e}"


EXECUTORS = {"a7": A7, "mb": MacBook, "win": Win}
