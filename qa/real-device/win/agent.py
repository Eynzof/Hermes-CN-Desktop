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
import re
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
        self.app_slot = None     # slot of the App started last ("app-prev" = the previous release, see op_console_events)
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
                           "exe": os.path.basename(img), "mine": mine, "during_app": during, "slot": self.app_slot,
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
        if b.slot == "app-prev":
            # Belt and braces: the 0.9.x kernel's `gateway start` installs a logon Scheduled Task when it finds none
            # and has no console to ask (default yes). Under the Desktop its restart takes the desktop-managed path
            # and never gets there, but a test machine must not risk it. Only for the previous release: for the
            # package under test, not installing without an explicit answer is its own fix to verify.
            e["HERMES_GATEWAY_INSTALL_START_ON_LOGIN"] = "0"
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
        # one token for the agent's lifetime: see mac/agent.py op_launch (adopted dashboards after a crash)
        self.token = a.get("token") or self.token or os.urandom(24).hex()
        exe = self.box.exe()
        self.job = self.job or wl.job(80, breakaway=True, kill_on_close=True)
        log = open(self.box.logs / time.strftime("app-%H%M%S.log"), "wb")
        self.t_launch = time.time()
        self.app_slot = self.box.slot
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

    def op_rt_cli(self, a):
        """Run the box's own kernel CLI (no window) with the box environment. Only `plugins ...`."""
        args = [str(x) for x in a.get("args") or []]
        if not args or args[0] != "plugins":
            raise PermissionError("rt_cli only runs `plugins ...`")
        exes = self._runtime_exes()
        if not exes:
            return {"rc": None, "err": "no runtime"}
        env = self._env({})
        env.pop("HERMES_DESKTOP_SESSION_TOKEN", None)
        # the Desktop's data home, not HERMES_HOME's planted "official" home (ISO-01 guards that one)
        env["HERMES_HOME"] = str(self.box.rt / "hermes-home")
        t0 = time.time()
        try:
            r = subprocess.run([str(exes[-1]), *args], env=env, cwd=str(self.box.home), capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=float(a.get("t", 120)),
                               stdin=subprocess.DEVNULL, creationflags=0x08000000)
            return {"rc": r.returncode, "out": r.stdout[-6000:], "err": r.stderr[-4000:], "secs": round(time.time() - t0, 1)}
        except subprocess.TimeoutExpired:
            return {"rc": None, "err": "timeout", "secs": round(time.time() - t0, 1)}

    def op_rt_sessions_gateway(self, a):
        """Start, detached and windowless, the sessions-only gateway a CLI chat would leave behind (GW-07), or with
        mode=full the `gateway run --replace` an App's IM onboarding spawns (UPG-03)."""
        exes = self._runtime_exes()
        if not exes:
            return {"pid": None, "err": "no runtime"}
        env = self._env({})
        env.pop("HERMES_DESKTOP_SESSION_TOKEN", None)
        env["HERMES_HOME"] = str(self.box.rt / "hermes-home")
        logd = self.box.rt / "hermes-home" / "logs"
        logd.mkdir(parents=True, exist_ok=True)
        full = a.get("mode") == "full"
        log = open(logd / ("rdqa-full-gateway.log" if full else "rdqa-sessions-gateway.log"), "ab")
        args = ["gateway", "run", "--replace"] if full else ["gateway", "run", "--quiet", "--idle-exit", "--sessions-only"]
        p = subprocess.Popen([str(exes[-1])] + args, env=env,
                             cwd=str(self.box.home), stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                             creationflags=0x08000000 | 0x00000200)
        return {"pid": p.pid}

    def op_defender(self, a):
        """Read-only Defender check: detections since `since` (unix s) and the engine state; then an on-demand scan of
        our own paths with -DisableRemediation (reports, never quarantines or changes settings)."""
        ps = ("$t=[DateTimeOffset]::FromUnixTimeSeconds(%d).UtcDateTime;"
              "$d=@(Get-MpThreatDetection -ErrorAction SilentlyContinue | Where-Object { $_.InitialDetectionTime.ToUniversalTime() -ge $t } |"
              " Select-Object ThreatID,@{n='At';e={$_.InitialDetectionTime.ToString('o')}},Resources,ActionSuccess);"
              "$s=Get-MpComputerStatus | Select-Object AMRunningMode,RealTimeProtectionEnabled,AntivirusSignatureVersion;"
              "@{detections=$d; status=$s} | ConvertTo-Json -Depth 4 -Compress") % int(a["since"])
        r = subprocess.run(["powershell", "-NoProfile", "-Command", ps], capture_output=True, text=True, encoding="utf-8",
                           errors="replace", creationflags=0x08000000, timeout=120)
        try:
            out = json.loads(r.stdout or "{}")
        except ValueError:
            out = {"raw": (r.stdout + r.stderr)[-400:]}
        mp = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Windows Defender" / "MpCmdRun.exe"
        scans = []
        for rel in a.get("paths") or []:
            path = self.inside(rel) if not os.path.isabs(rel) else Path(rel).resolve()
            root = self.run.parent.resolve()          # C:\\HermesAcceptance\\rdqa: our runs and packages only
            if path != root and root not in path.parents:
                scans.append({"path": str(path), "rc": None, "err": "outside acceptance root"})
                continue
            if not mp.exists() or not path.exists():
                scans.append({"path": str(path), "rc": None, "err": "missing"})
                continue
            q = subprocess.run([str(mp), "-Scan", "-ScanType", "3", "-File", str(path), "-DisableRemediation"],
                               capture_output=True, text=True, encoding="utf-8", errors="replace",
                               creationflags=0x08000000, timeout=int(a.get("scan_timeout", 900)))
            scans.append({"path": str(path), "rc": q.returncode, "tail": (q.stdout + q.stderr).strip()[-300:]})
        out["scans"] = scans
        return out

    # ---- logon persistence: the 0.9.x kernel's `gateway start` installs a Scheduled Task
    # "Hermes_Gateway[_<profile>]" when it has no console to ask (default yes); 1.0 does not.
    # The task itself is the one thing that escapes the redirected dirs: its script and the Startup-folder
    # fallback live under our LOCALAPPDATA/APPDATA. A task is ours only if what it runs is under our base.
    def _gw_tasks(self) -> dict:
        r = subprocess.run(["schtasks", "/Query", "/FO", "CSV", "/NH"], capture_output=True, text=True,
                           errors="replace", creationflags=0x08000000, timeout=60)
        names = sorted({ln.split('","')[0].strip('"') for ln in r.stdout.splitlines()
                        if ln.split('","')[0].strip('"').rsplit("\\", 1)[-1].lower().startswith("hermes_gateway")})
        base = str(self.run.parent).lower()
        out = {}
        for n in names:
            x = subprocess.run(["schtasks", "/Query", "/TN", n, "/XML"], capture_output=True, text=True,
                               errors="replace", creationflags=0x08000000, timeout=60)
            act = " ".join(v.strip() for _, v in re.findall(r"<(Command|Arguments|WorkingDirectory)>(.*?)</\1>", x.stdout, re.S))
            out[n] = {"action": act[:400], "ours": base in act.lower()}
        return out

    def _runtime_exes(self) -> list:
        """The kernel executables in this box. The Windows runtime unpacks flat (versions/<v>/hermes-agent-cn-runtime-
        win32-x64.exe); the mac layout has one more folder level. Accept both."""
        pats = ("versions/*/hermes-agent-cn-runtime-*.exe", "versions/*/hermes-agent-cn-runtime-*/hermes-agent-cn-runtime-*.exe")
        return sorted(x for pat in pats for x in self.box.rt.glob(pat) if x.is_file())

    def op_autostart(self, a):
        """Hermes_Gateway* scheduled tasks (ours or not), and Startup-folder entries inside our run dirs."""
        startup = [str(q) for q in self.run.glob("*/home/AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup/*")
                   if q.is_file()]
        return {"tasks": self._gw_tasks(), "startup": startup}

    def op_autostart_remove(self, a):
        """Delete the named tasks if (re-checked now) what they run is under our base; refuse anything else."""
        now, removed, refused = self._gw_tasks(), [], []
        for n in a.get("names") or []:
            if now.get(n, {}).get("ours"):
                q = subprocess.run(["schtasks", "/Delete", "/TN", n, "/F"], capture_output=True, text=True,
                                   errors="replace", creationflags=0x08000000, timeout=60)
                (removed if q.returncode == 0 else refused).append(n)
            else:
                refused.append(n)
        return {"removed": removed, "refused": refused}

    def op_cleanup(self, a):
        out = {"killed": self.op_kill_all({}), "launchd_removed": []}
        try:
            ours = [n for n, v in self._gw_tasks().items() if v["ours"]]
            if ours:
                out["launchd_removed"] = self.op_autostart_remove({"names": ours})["removed"]
        except Exception as e:  # noqa: BLE001
            out["autostart_error"] = str(e)
        return out

    def op_launchd(self, a):
        """Windows counterpart of the mac launchd check: our Hermes_Gateway* scheduled tasks."""
        try:
            return [n for n, v in self._gw_tasks().items() if v["ours"]]
        except Exception:  # noqa: BLE001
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
        hit = [e for e in ev if e.get("mine") or (e.get("during_app") and e.get("exe", "").lower() in wl.TERMINAL_EXES)]
        # The UPG/APR cases first run the previous release (slot app-prev) to make its data. Windows that appear
        # while it is the App started last are its own, not the package under test's: list them apart.
        prev = [e for e in hit if e.get("slot") == "app-prev"]
        return {"selftest": self.selftest, "events": ev[-200:], "consoles": [e for e in hit if e not in prev],
                "prev_consoles": prev}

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
