"""Windows executor agent. Runs inside an interactive scheduled task (console session) so the App
gets a real desktop; the controller reaches it through win/relay.py over ssh (JSON lines <-> HTTP).

  pythonw -X utf8 -B agent.py --run C:\\HermesAcceptance\\rdqa\\<run-id> --port 29546

Same operations as mac/agent.py where they make sense, plus console-window monitoring (WIN-01)
and Authenticode (PKG-03). Never moves the mouse or types: the page is driven by the injected driver.
"""
from __future__ import annotations

import argparse
import ctypes as C
import ctypes.wintypes as W
import json
import os
import shutil
import subprocess
import sys
import threading
import time
import traceback
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import agentcore  # noqa: E402
import winlib as wl  # noqa: E402

APP_EXE = "Hermes Agent CN Desktop.exe"
DROP_PREFIXES = ("HERMES_", "TAURI_", "CLAUDE", "ANTHROPIC", "OPENAI", "PYTHON", "WEBVIEW2_")
DROP_KEYS = {"HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY"}
IDLE_EXIT_S = 45 * 60
REAL = {k: os.environ.get(k, "") for k in ("USERPROFILE", "LOCALAPPDATA", "APPDATA")}


class Box:
    def __init__(self, run: Path, name: str):
        self.base = run
        self.run = run / name
        self.slot = "app"
        self.home = self.run / "home"
        self.rt = self.run / "rt"
        self.locks = self.run / "locks"
        self.logs = self.run / "logs"
        for p in (self.home / "AppData/Local/Temp", self.home / "AppData/Roaming", self.rt, self.locks, self.logs):
            p.mkdir(parents=True, exist_ok=True)

    @property
    def app_root(self) -> Path:
        return self.run / self.slot

    def exe(self) -> Path:
        hits = sorted(self.app_root.glob("*/" + APP_EXE)) or sorted(self.app_root.glob(APP_EXE))
        if not hits:
            raise FileNotFoundError(f"no {APP_EXE} under {self.app_root}")
        return hits[0]


class WinCore(agentcore.Core):
    platform = "win"

    def __init__(self, run, api_port, drv_port):
        super().__init__(run, api_port, drv_port)
        self.box = Box(self.run, "main")
        self.app = None          # Popen of the App
        self.job = None
        self.t_launch = None
        self.roots: set = set()
        self.lock = threading.Lock()
        self.events: list = []   # window events of interest
        self.fg: list = []       # foreground changes to our windows
        self.selftest = False
        self.last_op = time.time()
        self.iso_base = None
        threading.Thread(target=self._winwatch, daemon=True).start()
        threading.Thread(target=self._idle_guard, daemon=True).start()

    # ------------------------------------------------------------ window monitor (WIN-01)
    def _winwatch(self):
        PROC = C.WINFUNCTYPE(None, W.HANDLE, W.DWORD, W.HWND, W.LONG, W.LONG, W.DWORD, W.DWORD)

        def on(hk, ev, h, ido, idc, th, tm):
            try:
                if ido != 0 or not h:
                    return
                c = wl.cls(h)
                p = wl.wpid(h)
                if p == os.getpid():
                    if c == "ConsoleWindowClass":
                        self.selftest = True
                    return
                img = wl.image(p)
                mine = img.lower().startswith(str(self.run).lower()) or p in self._live_pids()
                if c in wl.CONSOLE_CLASSES:
                    # With Windows Terminal as the default console host, a console our App opens shows up
                    # in a WindowsTerminal.exe window that is not in our process tree: flag every terminal
                    # window that appears while our App runs.
                    during = bool(self.app and self.app.poll() is None)
                    rec = {"t": time.time(), "ev": {0x8002: "show", 0x8000: "create", 3: "fg"}.get(ev, ev), "cls": c, "pid": p,
                           "exe": os.path.basename(img), "mine": mine, "during_app": during,
                           "visible": bool(wl.u.IsWindowVisible(h))}
                    with self.lock:
                        self.events.append(rec)
                elif mine and ev == 3:
                    with self.lock:
                        self.fg.append({"t": time.time(), "cls": c, "pid": p, "exe": os.path.basename(img),
                                        "since_launch": round(time.time() - (self.t_launch or time.time()), 1)})
            except Exception:  # noqa: BLE001
                traceback.print_exc()

        self._cb = PROC(on)
        for a, b in ((0x8000, 0x8002), (3, 3)):
            wl.u.SetWinEventHook(a, b, None, self._cb, 0, 0, 0)
        try:
            wl.hidden_console_class_window()
        except Exception:  # noqa: BLE001
            traceback.print_exc()
        m = W.MSG()
        while wl.u.GetMessageW(C.byref(m), None, 0, 0) > 0:
            wl.u.TranslateMessage(C.byref(m))
            wl.u.DispatchMessageW(C.byref(m))

    def _idle_guard(self):
        while True:
            time.sleep(60)
            if time.time() - self.last_op > IDLE_EXIT_S:
                try:
                    self.op_cleanup({})
                finally:
                    os._exit(0)

    def _live_pids(self) -> set:
        try:
            return set(wl.tree(str(self.run), self.roots | wl.job_pids(self.job), os.getpid()))
        except Exception:  # noqa: BLE001
            return set()

    # ------------------------------------------------------------ ops
    def op_hello(self, a):
        r = super().op_hello(a)
        r.update(session=os.environ.get("SESSIONNAME"), user=os.environ.get("USERNAME"))
        return r

    def op_box(self, a):
        if self.app and self.app.poll() is None:
            raise RuntimeError("app still running")
        self.box = Box(self.run, a["name"])
        return {"box": a["name"], "path": str(self.box.run)}

    def op_prepare(self, a):
        b = self.box
        b.slot = a.get("slot") or "app"
        b.app_root.mkdir(parents=True, exist_ok=True)
        if a.get("fresh_rt"):
            shutil.rmtree(b.rt, ignore_errors=True)
            b.rt.mkdir(parents=True)
        try:
            exe = b.exe()
        except FileNotFoundError:
            with zipfile.ZipFile(a["zip"]) as z:
                z.extractall(b.app_root)
            exe = b.exe()
        hh = b.rt / "hermes-home"
        hh.mkdir(parents=True, exist_ok=True)
        if a.get("config") is not None:
            (hh / "config.yaml").write_text(a["config"], encoding="utf-8")
        if a.get("env_file") is not None:
            (hh / ".env").write_text(a["env_file"], encoding="utf-8")
        if self.iso_base is None:
            self.iso_base = self._real_snapshot()
        return {"app": str(exe), "version": self._file_version(exe), "hook_selftest": self.selftest}

    def _file_version(self, exe: Path) -> str:
        r = subprocess.run(["powershell", "-NoProfile", "-Command", f"(Get-Item -LiteralPath '{exe}').VersionInfo.ProductVersion"],
                           capture_output=True, text=True, creationflags=0x08000000)
        return r.stdout.strip()

    def _env(self, extra):
        b = self.box
        e = {k: v for k, v in os.environ.items() if not k.upper().startswith(DROP_PREFIXES) and k.upper() not in DROP_KEYS}
        home = str(b.home)
        e.update(USERPROFILE=home, HOME=home, LOCALAPPDATA=home + r"\AppData\Local", APPDATA=home + r"\AppData\Roaming",
                 TEMP=home + r"\AppData\Local\Temp", TMP=home + r"\AppData\Local\Temp",
                 HERMES_HOME=home + r"\.hermes", HERMES_DESKTOP_RUNTIME_ROOT=str(b.rt), HERMES_GATEWAY_LOCK_DIR=str(b.locks),
                 HERMES_DESKTOP_API_PORT=str(self.api_port), HERMES_DESKTOP_SESSION_TOKEN=self.token,
                 HERMES_NO_ANALYTICS="1", NO_PROXY="127.0.0.1,localhost",
                 HERMES_RUNTIME_UPDATE_MANIFEST_URL="http://127.0.0.1:9/off", HERMES_UI_UPDATE_MANIFEST_URL="http://127.0.0.1:9/off",
                 # nobody watches the window: keep the page running when it is covered or the screen is off
                 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=("--remote-debugging-port=29222 --disable-backgrounding-occluded-windows "
                                                        "--disable-renderer-backgrounding --disable-background-timer-throttling "
                                                        "--disable-features=CalculateNativeWinOcclusion,IntensiveWakeUpThrottling"))
        e.update(extra or {})
        return e

    def op_inject(self, a):
        self.ensure_driver()
        rt = self.inside(a["rt"]) if a.get("rt") else self.box.rt
        return agentcore.inject.install(rt, Path(a["dist"]), self.drv_port)

    def op_idle(self, a):
        """Is someone using this machine? Input idle time of this session, and Hermes processes not ours."""
        base = str(self.run.parent).lower()
        others = []
        for p, (pp, exe) in wl.snap().items():
            x = exe.lower()
            if x == APP_EXE.lower() or x.startswith("hermes-agent-cn-runtime") or x == "hermes.exe":
                img = wl.image(p)
                if not img.lower().startswith(base):
                    others.append({"pid": p, "exe": exe, "path": img})
        return {"idle_s": round(wl.idle_seconds(), 1), "other_hermes": others}

    def op_bye(self, a):
        return self.op_cleanup(a)

    def op_launch(self, a):
        if self.app and self.app.poll() is None:
            return {"pid": self.app.pid, "already": True}
        self.ensure_driver()
        self.token = a.get("token") or os.urandom(24).hex()
        exe = self.box.exe()
        self.job = self.job or wl.job(80, breakaway=True, kill_on_close=True)
        log = open(self.box.logs / time.strftime("app-%H%M%S.log"), "wb")
        self.t_launch = time.time()
        self.app = wl.spawn([str(exe)], self.job, self._env(a.get("env")), str(exe.parent), log, hidden=False, noactivate=True)
        self.roots = {self.app.pid}
        return {"pid": self.app.pid, "t": self.t_launch}

    def op_wait_ready(self, a):
        timeout = float(a.get("t", 120))
        need_page = a.get("page", True)
        t0 = self.t_launch or time.time()
        api = page = None
        end = time.time() + timeout
        while time.time() < end:
            if api is None:
                r = self.op_api({"path": "/api/status", "auth": False, "t": 3})
                if r.get("status") == 200:
                    api = round(time.time() - t0, 2)
            if page is None and self.driver and self.driver.alive(5) and self.driver.last_poll > t0:
                page = round(time.time() - t0, 2)
            if api is not None and (page is not None or not need_page):
                break
            if self.app and self.app.poll() is not None:
                return {"api_s": api, "page_s": page, "app_exited": True, "rc": self.app.poll()}
            time.sleep(0.3)
        return {"api_s": api, "page_s": page, "app_exited": False}

    def op_quit(self, a):
        """The App's own tray menu command (WM_COMMAND), like clicking 退出. No screen input."""
        if not self.app or self.app.poll() is not None:
            return {"exited": True, "note": "not running"}
        t = time.time()
        tray = [h for h, c, v, p in wl.windows({self.app.pid}) if c == "tray_icon_app"]
        for i in a.get("ids", [1002, 1003]):
            for h in tray:
                wl.u.PostMessageW(h, 0x111, i, 0)
            for _ in range(80):
                if self.app.poll() is not None:
                    return {"exited": True, "secs": round(time.time() - t, 2), "id": i, "rc": self.app.poll()}
                time.sleep(0.1)
        return {"exited": False, "tray_windows": len(tray), "secs": round(time.time() - t, 2)}

    def _role(self, exe: str, cmd: str = "") -> str:
        x = exe.lower()
        if x == APP_EXE.lower():
            return "app"
        if x.startswith("msedgewebview2"):
            return "webview"
        if "hermes-agent-cn-runtime" in x:
            return "gateway" if " gateway" in cmd else "kernel"
        if x in ("conhost.exe", "openconsole.exe"):
            return "console-host"
        return "other"

    def op_procs(self, a):
        rows = []
        for p, (pp, exe, b) in sorted(wl.tree(str(self.run), self.roots | wl.job_pids(self.job), os.getpid()).items()):
            cmd = wl.cmdline(p) if "hermes-agent-cn-runtime" in exe.lower() else ""
            rows.append({"pid": p, "ppid": pp, "born": b, "exe": exe, "role": self._role(exe, cmd),
                         "cmd": (cmd or wl.image(p)).replace(str(self.run), "<run>")[:300]})
        return rows

    def op_kill(self, a):
        rows = self.op_procs({})
        want = a.get("role")
        done = []
        for r in rows:
            if (a.get("pid") and r["pid"] == a["pid"]) or (want and r["role"] == want):
                if wl.terminate(r["pid"], r["born"]):
                    done.append({"pid": r["pid"], "role": r["role"]})
        return done

    def op_kill_all(self, a):
        killed = []
        for _ in range(3):
            t = wl.tree(str(self.run), self.roots | wl.job_pids(self.job), os.getpid())
            if not t:
                break
            for p, (pp, exe, b) in t.items():
                if wl.terminate(p, b):
                    killed.append(p)
            time.sleep(1)
        return killed

    def op_cleanup(self, a):
        out = {"killed": self.op_kill_all({}), "launchd_removed": []}
        return out

    def op_launchd(self, a):
        return []

    def op_front(self, a):
        return wl.foreground()

    def op_focus_events(self, a):
        with self.lock:
            ev = list(self.fg)
            if a.get("clear"):
                self.fg.clear()
        return ev

    def op_console_events(self, a):
        with self.lock:
            ev = list(self.events)
        consoles = [e for e in ev if e.get("mine") or (e.get("during_app") and e.get("exe", "").lower() in wl.TERMINAL_EXES)]
        return {"selftest": self.selftest, "events": ev[-200:], "consoles": consoles}

    def op_authenticode(self, a):
        try:
            exe = self.box.exe()
        except FileNotFoundError:
            dest = self.run / "pkgcheck"
            with zipfile.ZipFile(a["zip"]) as z:
                name = next(n for n in z.namelist() if n.endswith("/" + APP_EXE) or n == APP_EXE)
                z.extract(name, dest)
            exe = dest / name
        r = subprocess.run(["powershell", "-NoProfile", "-Command",
                            f"$s=Get-AuthenticodeSignature -LiteralPath '{exe}'; \"$($s.Status)|$($s.SignerCertificate.Subject)\""],
                           capture_output=True, text=True, creationflags=0x08000000)
        st, _, subj = r.stdout.strip().partition("|")
        return {"status": st, "subject": subj, "file": exe.name}

    # real-profile metadata (never content): the user's own Hermes locations must not change
    def _real_snapshot(self) -> dict:
        roots = [Path(REAL["LOCALAPPDATA"]) / n for n in ("hermes", "cn.org.hermesagent.desktop", "Hermes Agent CN Desktop")]
        roots += [Path(REAL["USERPROFILE"]) / ".hermes", Path(REAL["APPDATA"]) / "hermes", Path(REAL["APPDATA"]) / "cn.org.hermesagent.desktop"]
        out = {}
        for r in roots:
            if not r.exists():
                out[str(r)] = None
                continue
            n, newest, size = 0, 0.0, 0
            for dp, dns, fns in os.walk(r):
                for f in fns:
                    try:
                        st = os.stat(os.path.join(dp, f))
                    except OSError:
                        continue
                    n += 1
                    size += st.st_size
                    newest = max(newest, st.st_mtime)
            out[str(r)] = {"files": n, "bytes": size, "newest": round(newest, 3)}
        return out

    def op_iso_check(self, a):
        now = self._real_snapshot()
        base = self.iso_base or now
        changed = [k for k in set(base) | set(now) if base.get(k) != now.get(k)]
        isolated = [str(p) for p in (self.box.home / "AppData/Local").glob("cn.org.hermesagent.desktop*")]
        return {"changed": changed, "isolated": isolated, "guarded": {k: (v or {}).get("files") for k, v in now.items()}}

    def dispatch(self, msg):
        self.last_op = time.time()
        return super().dispatch(msg)


def serve(core: WinCore, port: int):
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):
            pass

        def do_POST(self):
            n = int(self.headers.get("content-length") or 0)
            msg = json.loads(self.rfile.read(n) or b"{}")
            out = core.dispatch(msg)
            body = json.dumps(out, ensure_ascii=False, default=str).encode()
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            if msg.get("op") == "bye":
                threading.Thread(target=lambda: (time.sleep(0.5), os._exit(0)), daemon=True).start()

    class S(ThreadingHTTPServer):
        daemon_threads = True

    S(("127.0.0.1", port), H).serve_forever()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--port", type=int, default=29546)
    ap.add_argument("--api-port", type=int, default=29120)
    ap.add_argument("--drv-port", type=int, default=29545)
    a = ap.parse_args()
    Path(a.run).mkdir(parents=True, exist_ok=True)
    sys.stdout = sys.stderr = open(Path(a.run) / "agent.log", "a", buffering=1, encoding="utf-8")
    core = WinCore(a.run, a.api_port, a.drv_port)
    serve(core, a.port)


if __name__ == "__main__":
    main()
