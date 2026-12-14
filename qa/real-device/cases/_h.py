"""Helpers shared by cases: app bring-up, chat through the page, status polling, residue checks."""
from __future__ import annotations

import json
import time

from lib.core import Fail
from lib.runctx import WEBHOOK_ENV, strata_config

# A v39-era official Hermes home, planted in the isolated user home before the first launch (ISO-01).
OFFICIAL_CONFIG = ("_config_version: 39\nmodel:\n  provider: custom\n  default: official-untouched\n"
                   "  base_url: http://127.0.0.1:9/v1\nagent:\n  max_turns: 33\n")


def base_config(t, extra: str = "") -> str:
    return strata_config(t.ex.gate_port, extra)


def plant_official_home(t):
    """Seed <box>/home/.hermes like a user who also has official Hermes installed. Snapshot it."""
    box = t.app.box
    t.call("write", path=f"{box}/home/.hermes/config.yaml", text=OFFICIAL_CONFIG)
    t.call("write", path=f"{box}/home/.hermes/.env", text="OFFICIAL_MARKER=keep-me\n")
    t.call("write", path=f"{box}/home/.hermes/memories/MEMORY.md", text="official memory, must not change\n")
    t.call("write", path=f"{box}/home/.hermes/sessions/README", text="official sessions dir\n")
    time.sleep(1.1)  # make any later rewrite visible in mtime
    t.state["official_snap"] = t.call("snap", path=f"{box}/home/.hermes")


def ensure_main(t, fresh=False):
    """Main box: fresh portable app, Strata config, official home planted, UI driver injected, app running."""
    st = t.state
    app = t.app
    if st.get("main_up") and not fresh:
        if app.box != "main":
            app.use_box("main")
        if not app.running:
            ready = app.start()
            if not app.running:
                raise Fail(f"app did not come back: {ready}")
        return st["main_ready"]
    if app.box != "main":
        app.use_box("main")
    st["prepare"] = app.prepare(fresh_rt=True, config=base_config(t))
    plant_official_home(t)
    app.inject()
    ready = app.start(timeout=240)
    st["main_ready"] = ready
    st["main_up"] = True
    if not app.running:
        raise Fail(f"app did not start: {ready}")
    return ready


def ensure_running(t):
    if not t.app.running:
        ensure_main(t)


def status(t) -> dict:
    r = t.api("/api/status", auth=False)
    if r.get("status") != 200:
        raise Fail(f"/api/status -> {r.get('status')}")
    return r.get("json") or {}


def poll(fn, timeout: float, step: float = 1.0):
    """Call fn until it returns truthy. Returns (value, seconds) or (last, None) on timeout."""
    t0 = time.time()
    last = None
    while time.time() - t0 < timeout:
        try:
            last = fn()
        except Exception as e:  # noqa: BLE001
            last = {"error": str(e)}
        else:
            if last:
                return last, round(time.time() - t0, 1)
        time.sleep(step)
    return last, None


def new_chat(t):
    t.ui("go", "/new")
    ok, _ = poll(lambda: t.ui("composerReady"), 20, 0.5)
    if not ok:
        raise Fail("composer not ready on /new")


def chat(t, text: str, marker: str, timeout: float = 180, new: bool = True) -> dict:
    """Send through the page and wait until an assistant bubble contains `marker` and the turn is idle."""
    if new:
        new_chat(t)
    s = t.ui("send", text)
    if not s.get("ok"):
        raise Fail(f"send failed: {s}")
    r = t.ui("waitReply", marker, int(timeout * 1000), timeout=timeout + 10)
    r["sent_via"] = s.get("via")
    return r


def dom(t, name="dom.txt"):
    try:
        t.save(name, t.ui("text", timeout=15))
    except Exception:  # noqa: BLE001
        pass


def env_webhook():
    return WEBHOOK_ENV


def procs_at(t, marks=(3, 60)) -> dict:
    """After the app was asked to quit: our processes and launchd jobs at each mark (seconds)."""
    t0 = time.time()
    out = {}
    for m in marks:
        time.sleep(max(0, m - (time.time() - t0)))
        out[str(m)] = {"procs": t.call("procs"), "launchd": t.call("launchd") if t.plat == "mac" else []}
    return out


def ports_free(t, ports) -> dict:
    return t.call("ports", ports=list(ports))


def gate_since(t, since: float) -> list:
    return t.gate(since)


def last_request(lines: list) -> dict:
    return lines[-1] if lines else {}


def j(o) -> str:
    return json.dumps(o, ensure_ascii=False, indent=1, default=str)
