#!/usr/bin/env python3
"""macOS executor agent (A7 locally, MacBook over ssh). Speaks JSON lines on stdio.

    python3 agent.py --run <run dir> [--api-port 29120] [--drv-port 29545] [--guard-focus]

Never touches anything outside the run dir except: reading the guarded real
paths' metadata (ISO-04), `launchctl list`, `lsappinfo`, and `open -b` to give
focus back to whatever app was in front before Hermes took it.
"""
from __future__ import annotations

import argparse
import os
import re
import signal
import subprocess
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent))
sys.path.insert(0, str(HERE))
import agentcore  # noqa: E402
import macapp  # noqa: E402


def bundle_of(front: str) -> str:
    m = re.search(r'"CFBundleIdentifier"="([^"]*)"', front or "")
    return m.group(1) if m else ""


class MacCore(agentcore.Core):
    platform = "mac"

    def __init__(self, run, api_port, drv_port, guard_focus):
        super().__init__(run, api_port, drv_port)
        self.dirs = macapp.RunDirs(self.run / "main", self.run).make()
        self.guard_focus = guard_focus
        self.pid = None
        self.t_launch = None
        self.focus_events: list = []
        self.iso_base = None
        self.caff = None
        self._stop = threading.Event()
        threading.Thread(target=self._focus_loop, daemon=True).start()

    # ------------------------------------------------------------ focus guard
    def _focus_loop(self):
        last_other = ""
        while not self._stop.is_set():
            try:
                b = bundle_of(macapp.frontmost())
                if b and b != macapp.BUNDLE_ID:
                    last_other = b
                elif b == macapp.BUNDLE_ID and self.pid:
                    ev = {"t": time.time(), "since_launch": round(time.time() - (self.t_launch or time.time()), 1),
                          "restored_to": None}
                    if self.guard_focus and last_other:
                        subprocess.run(["open", "-b", last_other], capture_output=True)
                        ev["restored_to"] = last_other
                    self.focus_events.append(ev)
                    time.sleep(1.0)
            except Exception:
                pass
            time.sleep(0.25)

    # ------------------------------------------------------------ ops
    def op_inject(self, a):
        self.ensure_driver()
        rt = self.inside(a["rt"]) if a.get("rt") else self.dirs.rt
        return agentcore.inject.install(rt, Path(a["dist"]), self.drv_port)

    def op_box(self, a):
        """Switch to another box (sub-dir) of this run: main, upg, ... Only while no app is running."""
        if self.pid and self._alive(self.pid):
            raise RuntimeError("app still running in box " + self.dirs.run.name)
        self.dirs = macapp.RunDirs(self.run / a["name"], self.run).make()
        self.pid = None
        return {"box": a["name"], "path": str(self.dirs.run)}

    def op_prepare(self, a):
        d = self.dirs
        d.slot = a.get("slot") or "app"
        d.app_root.mkdir(parents=True, exist_ok=True)
        if a.get("fresh_rt"):
            import shutil
            shutil.rmtree(d.rt, ignore_errors=True)
            d.rt.mkdir(parents=True)
        try:
            app = d.app()
        except FileNotFoundError:
            app = macapp.unzip_portable(Path(a["zip"]), d)
        hh = d.rt / "hermes-home"
        hh.mkdir(parents=True, exist_ok=True)
        if a.get("config") is not None:
            (hh / "config.yaml").write_text(a["config"], encoding="utf-8")
        if a.get("env_file") is not None:
            (hh / ".env").write_text(a["env_file"], encoding="utf-8")
        if a.get("caffeinate") and self.caff is None:
            self.caff = subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())],
                                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        info = {"app": str(app), "version": subprocess.run(
            ["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleShortVersionString", str(app / "Contents/Info.plist")],
            capture_output=True, text=True).stdout.strip()}
        if self.iso_base is None:
            self.iso_base = macapp.snapshot(macapp.guarded_paths(macapp.real_home()))
        return info

    def op_launch(self, a):
        if self.pid and self._alive(self.pid):
            return {"pid": self.pid, "already": True}
        self.ensure_driver()
        self.token = a.get("token") or macapp.new_token()
        env = macapp.build_env(self.dirs, self.api_port, self.token, a.get("env"))
        self.t_launch = time.time()
        self.pid = macapp.launch(self.dirs, env, mode=a.get("mode", "open"), hidden=bool(a.get("hidden")))
        return {"pid": self.pid, "t": self.t_launch}

    def _alive(self, pid):
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False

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
            if self.pid and not self._alive(self.pid):
                return {"api_s": api, "page_s": page, "app_exited": True}
            time.sleep(0.3)
        return {"api_s": api, "page_s": page, "app_exited": False}

    def op_quit(self, a):
        if not self.pid:
            return {"exited": True, "note": "not running"}
        r = macapp.quit_app(self.pid, a.get("how", "nsapp"), float(a.get("t", 30)))
        if r.get("exited"):
            self.pid = None
        return r

    def op_procs(self, a):
        rows = macapp.mine(self.dirs)
        for r in rows:
            r["role"] = self._role(r["cmd"])
            r["cmd"] = r["cmd"].replace(str(self.run), "<run>")[:300]
        return rows

    def _role(self, cmd: str) -> str:
        if macapp.EXE_REL in cmd.split(" --")[0] and "/rt/" not in cmd.split(" ")[0]:
            return "app"
        if " gateway" in cmd:
            return "gateway"
        if "dashboard" in cmd or "hermes-agent-cn-runtime" in cmd.split(" ")[0]:
            return "kernel"
        return "other"

    def op_kill(self, a):
        """Kill our processes by pid or role (kernel|gateway|app). SIGKILL by default."""
        sig = getattr(signal, a.get("sig", "SIGKILL"))
        rows = macapp.mine(self.dirs)
        want = a.get("role")
        pids = [r for r in rows if (a.get("pid") and r["pid"] == a["pid"]) or (want and self._role(r["cmd"]) == want)]
        now = {r["pid"]: r["start"] for r in macapp.ps_all()}
        done = []
        for r in pids:
            if now.get(r["pid"]) != r["start"]:
                continue
            try:
                os.kill(r["pid"], sig)
                done.append({"pid": r["pid"], "role": self._role(r["cmd"])})
            except ProcessLookupError:
                pass
        return done

    def op_kill_all(self, a):
        return macapp.kill_mine(self.dirs)

    def op_front(self, a):
        return bundle_of(macapp.frontmost())

    def op_focus_events(self, a):
        ev = list(self.focus_events)
        if a.get("clear"):
            self.focus_events.clear()
        return ev

    def op_iso_check(self, a):
        now = macapp.snapshot(macapp.guarded_paths(macapp.real_home()))
        base = self.iso_base or now
        isolated = [str(p) for p in (self.dirs.home / "Library").glob("*/" + macapp.BUNDLE_ID + "*")]
        return {"changed": macapp.snapshot_diff(base, now), "isolated": isolated,
                "guarded": {k: (v or {}).get("files") for k, v in now.items()}}

    def op_launchd(self, a):
        """launchd jobs pointing into this run dir (residue check)."""
        return macapp.own_launchd_jobs(self.dirs)

    def op_cleanup(self, a):
        out = {"killed": macapp.kill_mine(self.dirs), "launchd_removed": []}
        for j in macapp.own_launchd_jobs(self.dirs):
            if macapp.remove_launchd(j["label"]):
                out["launchd_removed"].append(j["label"])
        if self.caff:
            self.caff.terminate()
            self.caff = None
        return out

    def op_idle(self, a):
        """Is someone using this machine? HID idle time, and Hermes processes that are not this run's."""
        out = subprocess.run(["ioreg", "-c", "IOHIDSystem"], capture_output=True, text=True).stdout
        m = re.search(r'"HIDIdleTime" = (\d+)', out)
        idle = int(m.group(1)) / 1e9 if m else -1.0
        base = str(self.run.parent)
        ps = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
        others = []
        for line in ps.splitlines():
            pid, _, cmd = line.strip().partition(" ")
            if ("Hermes Agent CN Desktop" in cmd or "hermes-agent-cn-runtime" in cmd) and base not in cmd:
                others.append({"pid": int(pid), "cmd": cmd[:200]})
        # a locked screen (or the lock screen of a sleeping display) suspends the App's WKWebView: nothing that
        # drives the page can run, so the controller refuses to start instead of failing every page case
        root = subprocess.run(["ioreg", "-n", "Root", "-d1"], capture_output=True, text=True).stdout
        locked = '"CGSSessionScreenIsLocked"=Yes' in root
        return {"idle_s": round(idle, 1), "other_hermes": others, "screen_locked": locked}

    def op_bye(self, a):
        self._stop.set()
        return self.op_cleanup(a)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--run", required=True)
    ap.add_argument("--api-port", type=int, default=29120)
    ap.add_argument("--drv-port", type=int, default=29545)
    ap.add_argument("--guard-focus", action="store_true")
    a = ap.parse_args()
    core = MacCore(a.run, a.api_port, a.drv_port, a.guard_focus)

    def on_exit():
        # controller gone (ssh dropped): never leave our processes behind
        try:
            if core.pid:
                macapp.quit_app(core.pid, "nsapp", 20)
        except Exception:
            pass
        try:
            core.op_cleanup({})
        except Exception:
            macapp.kill_mine(core.dirs)

    agentcore.stdio_loop(core, on_exit)


if __name__ == "__main__":
    main()
