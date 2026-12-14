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


def gw_stop(t) -> dict:
    """Planned stop through the kernel API (what `hermes gateway stop` does; the page has no stop button).
    The kernel refuses (409) while a session is live unless asked to interrupt it: retry that way and say so."""
    r = t.api("/api/gateway/stop", "POST", {}, timeout=60)
    out = {"status": r.get("status")}
    if r.get("status") == 409:
        out["refused"] = str((r.get("json") or {}).get("detail") or r.get("text") or "")[:160]
        r = t.api("/api/gateway/stop?interrupt=true", "POST", {}, timeout=60)
        out["status_interrupt"] = r.get("status")
    out["ok"] = r.get("status") == 200
    return out


def ports_free(t, ports) -> dict:
    return t.call("ports", ports=list(ports))


def gate_since(t, since: float) -> list:
    return t.gate(since)


def last_request(lines: list) -> dict:
    return lines[-1] if lines else {}


def j(o) -> str:
    return json.dumps(o, ensure_ascii=False, indent=1, default=str)


def abs_path(t, rel: str) -> str:
    """Absolute path (as the app sees it) of a path relative to the run root."""
    base = t.call("hello")["run"].rstrip("/\\")
    p = base + "/" + rel
    return p.replace("/", "\\") if t.plat == "win" else p


def rel_path(t, absp: str) -> str:
    """Run-root-relative path of an absolute path the app reported; ValueError if it is outside the run root."""
    base = t.call("hello")["run"].rstrip("/\\").replace("\\", "/")
    p = str(absp).replace("\\", "/")
    if t.plat == "win":
        base, cmp = base.lower(), p.lower()
    else:
        cmp = p
    if not cmp.startswith(base + "/"):
        raise ValueError(f"outside run root: {absp}")
    return p[len(base) + 1:]


def drive(t, marker: str, timeout: float = 240, approve: bool = True) -> dict:
    """Wait for an assistant reply containing marker; approve approval cards and answer clarify cards
    (first choice) on the way. Returns waitReply's result plus what was clicked."""
    acted, idle_n = [], 0
    end = time.time() + timeout
    r: dict = {}
    while time.time() < end:
        r = t.ui("waitReply", marker, 4000, timeout=15) or {}
        if r.get("ok"):
            break
        if approve and t.ui("approval", timeout=10):
            t.ui("approve", timeout=10)
            acted.append("approve")
            idle_n = 0
            continue
        if t.ui("clarify", timeout=10):
            t.ui("clarifyAnswer", 0, timeout=20)
            acted.append("clarify")
            idle_n = 0
            continue
        idle_n = idle_n + 1 if not r.get("busy") else 0
        if idle_n >= 4:
            break
    r["acted"] = acted
    return r


def tool_calls(lines: list) -> list:
    """Tool names the model called, in order, from gate log lines."""
    return [n for x in lines for n in (x.get("tool_names") or [])]


def ui_kv(t, timeout: float = 45) -> dict:
    """The UI store's key/value map. Right after an App (re)start the native store bridge is not ready for a few
    seconds and the call throws, so retry until it answers."""
    end = time.time() + timeout
    while True:
        try:
            s = t.js("return await window.hermesDesktop.uiStoreSnapshot()", 15) or {}
            return dict(s.get("kv") or {})
        except Fail:
            if time.time() > end:
                raise
            time.sleep(1.5)


def ui_kv_save(t, prefix: str) -> dict:
    """UI-store entries whose key starts with prefix (e.g. the remembered model selection)."""
    return {k: v for k, v in ui_kv(t).items() if k.startswith(prefix)}


def ui_kv_restore(t, prefix: str, saved: dict) -> bool:
    """Put the prefix's UI-store entries back as saved (drop added ones), then reload the page so it reads them."""
    now = ui_kv_save(t, prefix)
    for k in now:
        if k not in saved:
            t.js("await window.hermesDesktop.uiStoreRemoveKv({key: %s}); return true" % json.dumps(k), 15)
    for k, v in saved.items():
        if now.get(k) != v:
            t.js("await window.hermesDesktop.uiStoreSetKv({key: %s, value: %s}); return true" % (json.dumps(k), json.dumps(v)), 15)
    t.js("setTimeout(() => location.reload(), 50); return true", 10)
    time.sleep(6)
    return ui_kv_save(t, prefix) == saved
