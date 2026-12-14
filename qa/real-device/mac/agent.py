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
import shlex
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

    def __init__(self, run, api_port, drv_port, guard_focus, reveal=False):
        super().__init__(run, api_port, drv_port)
        self.dirs = macapp.RunDirs(self.run / "main", self.run).make()
        self.guard_focus = guard_focus
        self.reveal_ok = bool(reveal) and not guard_focus
        self.pid = None
        self.t_launch = None
        self.focus_events: list = []
        self.iso_base = None
        self.launchd_base = None
        self.iso_t0 = None
        self.top_base = None
        self.caff = None
        self._stop = threading.Event()
        self.foreign: dict = {}
        threading.Thread(target=self._focus_loop, daemon=True).start()
        threading.Thread(target=self._foreign_loop, daemon=True).start()

    # ------------------------------------------------------------ other copies of the App on this machine
    def _others(self) -> list:
        """Hermes App / kernel processes that are not this harness's (any run under the runs root)."""
        base = str(self.run.parent)
        ps = subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout
        out = []
        for line in ps.splitlines():
            pid, _, cmd = line.strip().partition(" ")
            hit = ("Hermes Agent CN Desktop" in cmd or "hermes-agent-cn-runtime" in cmd
                   or "hermes-agent-cn-desktop" in cmd.lower())
            if hit and base not in cmd:
                out.append({"pid": int(pid), "cmd": cmd[:200]})
        return out

    def _foreign_loop(self):
        # e.g. another session's local build of the same bundle id on a shared VM: it writes the real WebKit/Caches
        # entries ISO-04 watches, so ISO-04 needs to know it ran (sampled every 10 s)
        while not self._stop.is_set():
            try:
                now = time.time()
                for p in self._others():
                    k = f"{p['pid']}|{p['cmd'][:120]}"
                    self.foreign.setdefault(k, {"pid": p["pid"], "cmd": p["cmd"], "first": now})["last"] = now
            except Exception:
                pass
            self._stop.wait(10)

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
        if self.launchd_base is None:
            self.launchd_base = macapp.launchd_view([macapp.real_home(), self.dirs.home])
        if self.iso_t0 is None:
            self.iso_t0 = time.time() - 2
            self.top_base = macapp.top_names(macapp.real_home())
        return info

    def op_launch(self, a):
        if self.pid and self._alive(self.pid):
            return {"pid": self.pid, "already": True}
        self.ensure_driver()
        # One token for the agent's lifetime. The Desktop takes HERMES_DESKTOP_SESSION_TOKEN over the token it would
        # read from a dashboard it adopts (a kernel left by a crashed launch): a fresh token per launch would lock the
        # reopened App out of that kernel, which a real install (no such variable) never sees.
        self.token = a.get("token") or self.token or macapp.new_token()
        env = macapp.build_env(self.dirs, self.api_port, self.token, a.get("env"))
        self.t_launch = time.time()
        self.pid = macapp.launch(self.dirs, env, mode=a.get("mode", "open"), hidden=bool(a.get("hidden")),
                                 app_args=a.get("args"))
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

    def reveal(self) -> bool:
        """A fully covered WKWebView is suspended. Bring our own app (by pid, never by bundle id: the user may
        have the release installed) to the front. Only on executors that allow it (--reveal, no --guard-focus)."""
        if not self.reveal_ok or not self.pid or not self._alive(self.pid):
            return False
        js = ("ObjC.import('AppKit'); var a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(%d);"
              "a ? a.activateWithOptions($.NSApplicationActivateIgnoringOtherApps) : false" % int(self.pid))
        try:
            r = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", js], capture_output=True, text=True, timeout=15)
        except (OSError, subprocess.TimeoutExpired):
            return False
        self.reveals = getattr(self, "reveals", 0) + 1
        return r.returncode == 0

    def op_hide(self, a):
        """Hide our own app (by pid), like Cmd+H: its window goes away and the page turns hidden. Only where
        reveal is allowed, since showing it again takes focus."""
        if not self.reveal_ok or not self.pid or not self._alive(self.pid):
            return {"ok": False}
        js = ("ObjC.import('AppKit'); var a=$.NSRunningApplication.runningApplicationWithProcessIdentifier(%d);"
              "a ? a.hide : false" % int(self.pid))
        try:
            r = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", js], capture_output=True, text=True, timeout=15)
        except (OSError, subprocess.TimeoutExpired):
            return {"ok": False}
        return {"ok": r.returncode == 0}

    def op_screenshot(self, a):
        """PNG (base64) of our own App's largest on-screen window only, never the full screen. The controller asks
        only where the site config enables screenshots (that machine granted screen recording to the controller)."""
        if not self.pid or not self._alive(self.pid):
            return {"ok": False, "err": "app not running"}
        js = ("ObjC.import('CoreGraphics');"
              "var l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly,$.kCGNullWindowID)))||[];"
              "var w=l.filter(function(x){return x.kCGWindowOwnerPID==%d&&x.kCGWindowLayer==0&&x.kCGWindowBounds;});"
              "w.sort(function(a,b){return b.kCGWindowBounds.Width*b.kCGWindowBounds.Height-a.kCGWindowBounds.Width*a.kCGWindowBounds.Height;});"
              "w.length?String(w[0].kCGWindowNumber):''" % int(self.pid))
        try:
            r = subprocess.run(["/usr/bin/osascript", "-l", "JavaScript", "-e", js], capture_output=True, text=True, timeout=15)
        except (OSError, subprocess.TimeoutExpired) as e:
            return {"ok": False, "err": f"window lookup: {e}"}
        wid = r.stdout.strip()
        if not wid.isdigit():
            return {"ok": False, "err": "no on-screen window" + (f": {r.stderr.strip()[:200]}" if r.stderr.strip() else "")}
        out = self.dirs.tmp / f"shot-{int(time.time() * 1000)}.png"
        try:
            subprocess.run(["/usr/sbin/screencapture", "-x", "-o", "-l", wid, str(out)], capture_output=True, timeout=20)
        except (OSError, subprocess.TimeoutExpired) as e:
            return {"ok": False, "err": f"screencapture: {e}"}
        if not out.exists() or out.stat().st_size == 0:
            return {"ok": False, "err": "screencapture wrote nothing (screen recording not granted?)"}
        b = out.read_bytes()
        out.unlink()
        import base64
        return {"ok": True, "png": base64.b64encode(b).decode(), "window": int(wid), "bytes": len(b)}

    def op_reveal(self, a):
        return {"ok": self.reveal(), "count": getattr(self, "reveals", 0)}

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

    def op_foreign(self, a):
        """Other copies of the App seen since this agent started (pid, command, first/last seen)."""
        return sorted(self.foreign.values(), key=lambda x: x["first"])

    def op_launchd(self, a):
        """launchd jobs pointing into this run dir (residue check)."""
        return macapp.own_launchd_jobs(self.dirs)

    def op_launchd_diff(self, a):
        """Hermes launchd plists / labels now vs. before this agent's first prepare (names only)."""
        now = macapp.launchd_view([macapp.real_home(), self.dirs.home])
        base = self.launchd_base or now
        new_plists = {h: sorted(set(v) - set(base["plists"].get(h, []))) for h, v in now["plists"].items()}
        return {"base": base, "now": now, "new_plists": {h: v for h, v in new_plists.items() if v},
                "new_labels": sorted(set(now["labels"]) - set(base["labels"]))}

    def op_outside_writes(self, a):
        """Names (never content) of entries outside this run dir changed since the first prepare."""
        since = self.iso_t0 or (time.time() - 3600)
        return {"since": since, "entries": macapp.changed_outside(macapp.real_home(), self.dirs.run, since,
                                                                  a.get("exclude") or [])}

    def op_top_diff(self, a):
        """Top-level names of the real home and its Library now vs. the first prepare."""
        now = macapp.top_names(macapp.real_home())
        base = self.top_base or now
        return {k: {"added": sorted(set(now.get(k, [])) - set(base.get(k, []))),
                    "removed": sorted(set(base.get(k, [])) - set(now.get(k, [])))} for k in now}

    def op_rt_cli(self, a):
        """Run the box's own kernel CLI with the box environment. Only `plugins ...`; never anything else."""
        args = [str(x) for x in a.get("args") or []]
        if not args or args[0] != "plugins":
            raise PermissionError("rt_cli only runs `plugins ...`")
        exes = sorted(self.dirs.rt.glob("versions/*/hermes-agent-cn-runtime-*/hermes-agent-cn-runtime-*"))
        exes = [e for e in exes if e.is_file()]
        if not exes:
            return {"rc": None, "err": "no runtime"}
        env = macapp.build_env(self.dirs, self.api_port, "")
        env.pop("HERMES_DESKTOP_SESSION_TOKEN", None)
        # the Desktop's data home, not HERMES_HOME's planted "official" home (ISO-01 guards that one)
        env["HERMES_HOME"] = str(self.dirs.rt / "hermes-home")
        t0 = time.time()
        try:
            r = subprocess.run([str(exes[-1]), *args], env=env, cwd=str(self.dirs.tmp), capture_output=True,
                               text=True, timeout=float(a.get("t", 120)), stdin=subprocess.DEVNULL)
            return {"rc": r.returncode, "out": r.stdout[-6000:], "err": r.stderr[-4000:], "secs": round(time.time() - t0, 1)}
        except subprocess.TimeoutExpired:
            return {"rc": None, "err": "timeout", "secs": round(time.time() - t0, 1)}

    def op_rt_sessions_gateway(self, a):
        """Start, detached, the sessions-only gateway a CLI chat would leave behind (GW-07), or with mode=full the
        `gateway run --replace` an App's IM onboarding spawns (UPG-03, from the previous version's runtime). Nothing else."""
        exes = sorted(x for x in self.dirs.rt.glob("versions/*/hermes-agent-cn-runtime-*/hermes-agent-cn-runtime-*") if x.is_file())
        if not exes:
            return {"pid": None, "err": "no runtime"}
        env = macapp.build_env(self.dirs, self.api_port, "")
        env.pop("HERMES_DESKTOP_SESSION_TOKEN", None)
        env["HERMES_HOME"] = str(self.dirs.rt / "hermes-home")
        full = a.get("mode") == "full"
        logp = self.dirs.rt / "hermes-home" / "logs" / ("rdqa-full-gateway.log" if full else "rdqa-sessions-gateway.log")
        logp.parent.mkdir(parents=True, exist_ok=True)
        args = ["gateway", "run", "--replace"] if full else ["gateway", "run", "--quiet", "--idle-exit", "--sessions-only"]
        argv = " ".join(shlex.quote(x) for x in [str(exes[-1])] + args)
        # through `sh … &` so it is reparented to launchd like a CLI chat's leftover: a child of this agent would be
        # filtered out of `procs` as one of our own helpers
        r = subprocess.run(["/bin/sh", "-c", f"{argv} >> {shlex.quote(str(logp))} 2>&1 < /dev/null & echo $!"], env=env,
                           cwd=str(self.dirs.tmp), capture_output=True, text=True, start_new_session=True, timeout=20)
        try:
            return {"pid": int(r.stdout.strip().splitlines()[-1])}
        except (ValueError, IndexError):
            return {"pid": None, "err": (r.stdout + r.stderr)[-200:]}

    def op_cleanup(self, a):
        out = {"killed": macapp.kill_mine(self.dirs), "launchd_removed": []}
        for j in macapp.own_launchd_jobs(self.dirs):
            if macapp.remove_launchd(j["label"]):
                out["launchd_removed"].append(j["label"])
        if self.caff:
            self.caff.terminate()
            self.caff = None
        return out

    def op_prune(self, a):
        """Older run dirs on this machine: drop their App and kernel copies, keep the newest `keep` runs whole."""
        run_root = self.run.parent  # <mac base>/<run-id>/<executor>
        return macapp.prune_runs(run_root.parent, run_root.name, int(a.get("keep", 2)), dry=bool(a.get("dry")))

    def op_idle(self, a):
        """Is someone using this machine? HID idle time, and Hermes processes that are not this run's."""
        out = subprocess.run(["ioreg", "-c", "IOHIDSystem"], capture_output=True, text=True).stdout
        m = re.search(r'"HIDIdleTime" = (\d+)', out)
        idle = int(m.group(1)) / 1e9 if m else -1.0
        others = self._others()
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
    ap.add_argument("--reveal", action="store_true", help="bring our own app forward when its page is suspended")
    a = ap.parse_args()
    core = MacCore(a.run, a.api_port, a.drv_port, a.guard_focus, a.reveal)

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
