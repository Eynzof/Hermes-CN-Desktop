"""PLG-01/02 (P1): turning a bundled plugin off and on; installing a non-bundled one is refused up front."""
from __future__ import annotations

import re
import time

from cases import _h
from cases.gw import _gw
from lib.core import Fail, case


def _dicts(o, out=None) -> list:
    out = [] if out is None else out
    if isinstance(o, dict):
        if "name" in o or "key" in o:
            out.append(o)
        for v in o.values():
            _dicts(v, out)
    elif isinstance(o, list):
        for v in o:
            _dicts(v, out)
    return out


def _plugin(t, name: str):
    # /api/dashboard/plugins lists dashboard extensions only; agent plugins (platforms/feishu) are in the hub
    rows = []
    for path in ("/api/dashboard/plugins/hub", "/api/dashboard/plugins"):
        rows += _dicts(t.api(path, timeout=30).get("json"))

    def hit(p):
        return any(str(p.get(k) or "") in (name, f"platforms/{name}") or str(p.get(k) or "").endswith("/" + name)
                   for k in ("name", "key", "id"))
    return next((p for p in rows if hit(p)), None)


def _platform_ids(t) -> set:
    j = t.api("/api/messaging/platforms", timeout=20).get("json") or {}
    rows = j.get("platforms") if isinstance(j, dict) else j
    return {str((p or {}).get("id") or (p or {}).get("name")) for p in rows or []}


def _enabled(p) -> object:
    if not p:
        return None
    for k in ("runtime_status", "enabled", "active", "loaded", "state"):
        if k in p:
            return p[k]
    return p.get("status")


def _gw_pids(t) -> list:
    return sorted(p["pid"] for p in t.call("procs") if p["role"] == "gateway")


# The kernel folds a restart asked for within GATEWAY_RESTART_COOLDOWN_SECONDS (10 s) of the previous one into
# that one (#89034): by design nothing restarts. Clicks closer than that would not test a restart at all.
RESTART_COOLDOWN_S = 11


def _restart_gw(t):
    # a restart means a new gateway process; the status API still says running while the old one drains
    last = t.state.get("plg_last_restart_at")
    waited = max(0.0, RESTART_COOLDOWN_S - (time.time() - last)) if last else 0.0
    if waited:
        time.sleep(waited)
    old = _gw_pids(t)
    t.state["plg_last_restart_at"] = time.time()
    r = t.ui("gwRestart", 90000, timeout=100)

    def fresh():
        x, pids = _gw(t), _gw_pids(t)
        return x if x["running"] and pids and not set(pids) & set(old) else None
    g, secs = _h.poll(fresh, 90, 1)
    return {"ui_ok": r.get("ok"), "running": bool(g), "secs": secs, "old": old, "new": _gw_pids(t),
            "waited_cooldown_s": round(waited, 1)}


def _plugin_until(t, name: str, want):
    """The hub memoizes its answer for 5 s: poll until the state is the wanted one (or 20 s pass)."""
    p, _ = _h.poll(lambda: (lambda x: x if want(_enabled(x)) else None)(_plugin(t, name)), 20, 2)
    return p or _plugin(t, name)


@case("PLG-01", "P1", "停用再启用预装插件（飞书）：插件状态随之变化；每次重启网关后正常", phase="gateway", order=59, timeout=600)
def plg01(t):
    from cases.life2 import _gateway_up
    _h.ensure_main(t)
    if not _gateway_up(t):
        raise Fail(f"网关起不来，没法测：{_gw(t)}")
    p0, f0 = _plugin(t, "feishu"), "feishu" in _platform_ids(t)
    if p0 is None:
        raise Fail("插件列表（hub 和 dashboard）里都没有 feishu")
    t.note(plugin_entry={k: p0.get(k) for k in ("name", "key", "kind", "source", "runtime_status", "enabled", "state")
                         if k in p0})
    s0 = _enabled(p0)
    d = t.call("rt_cli", args=["plugins", "disable", "feishu"], timeout=150)
    g1 = _restart_gw(t)
    p1 = _plugin_until(t, "feishu", lambda v: v != s0)
    f1 = "feishu" in _platform_ids(t)
    e = t.call("rt_cli", args=["plugins", "enable", "feishu"], timeout=150)
    g2 = _restart_gw(t)
    p2 = _plugin_until(t, "feishu", lambda v: v == s0)
    f2 = "feishu" in _platform_ids(t)
    t.save("api.json", _h.j({"disable": d, "enable": e, "plugin": [p0, p1, p2], "platform_feishu": [f0, f1, f2],
                             "gateway": [g1, g2]}))
    t.note(plugin_enabled=[_enabled(p0), _enabled(p1), _enabled(p2)], platform_feishu=[f0, f1, f2],
           disable_rc=d.get("rc"), enable_rc=e.get("rc"), gateway=[g1, g2])
    t.check(d.get("rc") == 0, f"plugins disable feishu 失败：{(d.get('err') or d.get('out') or '')[-200:]}")
    t.check(e.get("rc") == 0, f"plugins enable feishu 失败：{(e.get('err') or e.get('out') or '')[-200:]}")
    t.check(_enabled(p1) != _enabled(p0), f"停用后插件状态没变：{_enabled(p0)} → {_enabled(p1)}")
    t.check(_enabled(p2) == _enabled(p0), f"重新启用后插件状态没恢复：{_enabled(p0)} → {_enabled(p2)}")
    t.check(g1["running"] and g2["running"], f"停用或启用后重启网关不正常：{g1} {g2}")
    note = "平台列表里飞书一直在（内核自带飞书适配器，插件不接管时不影响平台）" if f0 and f1 and f2 else f"平台列表飞书 {f0}→{f1}→{f2}"
    t.note(summary=f"停用、启用飞书插件都生效（{_enabled(p0)}→{_enabled(p1)}→{_enabled(p2)}）；两次重启网关都正常；{note}")


ZH = re.compile(r"[一-鿿]")


@case("PLG-02", "P1", "用命令行和接口安装一个非预装插件：立即给出中文说明，不下载，数据目录不多文件", phase="main", order=70, timeout=300)
def plg02(t):
    _h.ensure_running(t)
    hh = t.app.hh("plugins")
    before = sorted(n for n, _ in (t.call("ls", path=hh, depth=2) or []))
    url = "https://github.com/rdqa-example/hermes-plugin-rdqa-demo"
    cli = t.call("rt_cli", args=["plugins", "install", url], timeout=150)
    api = t.api("/api/dashboard/plugins/install", "POST", {"source": url}, timeout=30)
    after = sorted(n for n, _ in (t.call("ls", path=hh, depth=2) or []))
    msg = (cli.get("out") or "") + (cli.get("err") or "")
    t.save("api.json", _h.j({"cli": cli, "api": {"status": api.get("status"), "json": api.get("json")},
                             "plugins_before": before, "plugins_after": after}))
    t.note(cli_rc=cli.get("rc"), cli_secs=cli.get("secs"), cli_msg=msg.strip()[-300:], api_status=api.get("status"),
           new_files=sorted(set(after) - set(before)))
    t.check(cli.get("secs") is not None and cli["secs"] < 20, f"命令行安装用了 {cli.get('secs')}s，不像是直接拒绝")
    t.check(ZH.search(msg), f"命令行没有给出中文说明：{msg.strip()[-200:]!r}")
    t.check(not (set(after) - set(before)), f"数据目录多了文件：{sorted(set(after) - set(before))[:5]}")
    t.check(api.get("status") != 200 or "error" in str(api.get("json")).lower(), f"接口安装返回 200：{str(api.get('json'))[:200]}")
    t.note(summary=f"命令行 {cli.get('secs')}s 内用中文拒绝；接口返回 {api.get('status')}；plugins 目录没有新文件")
