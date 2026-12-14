"""A run: package, executors, app lifecycle per executor, gate access, evidence."""
from __future__ import annotations

import json
import re
import time
from pathlib import Path

from . import core, execs

CODE = execs.CODE


def strata_config(gate_port: int, extra: str = "") -> str:
    return ("model:\n  provider: custom\n  default: rdqa-strata\n"
            f"  base_url: http://127.0.0.1:{gate_port}/v1\n  api_key: rdqa-dummy\n  context_length: 262144\n" + extra)


WEBHOOK_ENV = (f"WEBHOOK_ENABLED=true\nWEBHOOK_PORT={execs.PORTS['webhook']}\nWEBHOOK_SECRET=rdqa-local-secret\n")


class AppCtl:
    """Lifecycle of the app on one executor. One box (sub-dir of the run) at a time."""

    def __init__(self, run, ex):
        self.run = run
        self.ex = ex
        self.box = "main"
        self.running = False
        self.injected = False
        self.launches: list = []

    def use_box(self, name: str):
        if self.running:
            self.stop()
        self.ex.call("box", name=name)
        self.box = name
        self.injected = False

    def rel(self, path: str) -> str:
        """Path relative to the run root for a file in the current box."""
        return f"{self.box}/{path}"

    def hh(self, path: str = "") -> str:
        return self.rel("rt/hermes-home/" + path).rstrip("/")

    def prepare(self, zip_path=None, fresh_rt=False, config=None, env_file=None, slot="app"):
        args = {"zip": zip_path or self.ex.paths()["zip"], "fresh_rt": fresh_rt, "slot": slot,
                # off unless the site config asks: on someone else's Mac it changes power behaviour (and cannot help
                # with a locked screen anyway)
                "caffeinate": bool(execs.SITE.get(self.ex.name, {}).get("caffeinate"))}
        if config is not None:
            args["config"] = config
        if env_file is not None:
            args["env_file"] = env_file
        return self.ex.call("prepare", timeout=900, **args)

    def inject(self):
        r = self.ex.call("inject", timeout=120, dist=self.ex.paths()["dist"])
        self.run.dist_hash = r.get("dist_sha256")
        self.injected = True
        return r

    def start(self, wait_page=None, timeout=180, env=None):
        if wait_page is None:
            # a locked mac suspends the page: the no_page cases that run there only need the kernel
            wait_page = self.injected and not getattr(self.ex, "page_skip", None)
        t0 = time.time()
        self.ex.call("launch", timeout=120, env=env or {})
        w = self.ex.call("wait_ready", timeout=timeout + 30, t=timeout, page=wait_page)
        self.running = not w.get("app_exited") and w.get("api_s") is not None
        w["launch_t"] = t0
        self.launches.append({"box": self.box, "t": t0, "ready": w})
        return w

    def booted(self):
        """Has the App finished its own startup since its last launch (app.log: "bootstrapping in background", then
        "... ready")? None when the log cannot be read."""
        txt = self.ex.call("read", path=self.rel("logs/app.log"), max=400_000, tail=True)
        i = (txt or "").rfind("bootstrapping in background")
        if i < 0:
            return None
        return bool(re.search(r"bootstrap\][^\n]* ready\s*$", txt[i:], re.M))

    def wait_booted(self, timeout=30) -> float | None:
        """Wait for the App's own "ready" after a launch (the kernel API can answer first, at once for an adopted
        kernel). Returns the seconds waited, or None when it did not come or the log cannot be read."""
        t0 = time.time()
        while time.time() - t0 < timeout:
            b = self.booted()
            if b is None:
                return None
            if b:
                return round(time.time() - t0, 1)
            time.sleep(0.5)
        return None

    def stop(self, how="nsapp", wait_boot=True):
        # The page and the kernel API answer before the App has registered the kernel as its own; a quit in that
        # gap leaves the kernel behind (F-09). A case that means to quit a started App waits for the App's "ready".
        waited = None
        if how == "nsapp" and wait_boot and self.running:
            t0 = time.time()
            while time.time() - t0 < 30 and self.booted() is False:
                time.sleep(0.5)
            waited = round(time.time() - t0, 1)
        r = self.ex.call("quit", timeout=90, how=how)
        self.running = not r.get("exited")
        if waited:
            r["waited_boot_s"] = waited
        return r


class Run:
    def __init__(self, run_id, pkg, tier, evidence: Path, prev_pkg=None, baseline=None):
        self.id = run_id
        self.pkg = pkg
        self.prev_pkg = prev_pkg
        self.tier = tier
        self.evidence = evidence
        self.expect = json.loads((CODE / "expect" / "1.0.json").read_text(encoding="utf-8"))
        self.known = core.Known(CODE / "known-issues.json")
        self.ui_js = (CODE / "driver" / "ui.js").read_text(encoding="utf-8")
        self.state: dict = {}
        self.apps: dict = {}
        self.execs: dict = {}
        self.dist_hash = ""
        self.baseline = baseline
        self.started = time.time()
        self.abort: dict = {}

    def add_executor(self, ex):
        self.execs[ex.name] = ex
        self.state[ex.name] = {}
        self.apps[ex.name] = AppCtl(self, ex)

    def runtime_version(self):
        """The kernel version bundled in this package (for kernel-scoped known issues)."""
        for plat in ("mac", "win"):
            try:
                v = self.pkg.fragment(plat).get("bundledRuntimeVersion")
            except Exception:  # noqa: BLE001 - a package without this platform
                v = None
            if v:
                return v
        return None

    def secrets(self):
        return []  # session tokens stay inside the agents; the Strata key never leaves the host

    def gate_mark(self, case_id):
        try:
            core.gate_admin("/__mark", {"run": self.id, "case": case_id})
        except OSError:
            pass

    def gate_watch(self, executor, needles):
        try:
            core.gate_admin("/__watch", {"executor": executor, "needles": needles})
        except OSError:
            pass

    def gate_log(self, executor, since):
        try:
            return core.gate_admin(f"/__log?executor={executor}&since={since}", timeout=10).get("lines", [])
        except OSError:
            return []
