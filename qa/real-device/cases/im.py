"""IM-03 (P1): the local webhook platform end to end: a signed message in, the agent (Strata) answers it, and it
still works after the App is quit and reopened."""
from __future__ import annotations

import re
import time

from cases import _h
from cases.gw import _gw
from lib import execs
from lib.core import Fail, case

ROUTE = "rdqa"
SECRET = "rdqa-local-secret"   # test secret, same as WEBHOOK_SECRET in the box .env
ROUTE_YAML = ("\nplatforms:\n  webhook:\n    extra:\n      routes:\n"
              f"        {ROUTE}:\n          secret: {SECRET}\n          prompt: \"{{text}}\"\n          deliver: log\n")


def _reply(t, mk: str):
    r = t.call("db", path=t.app.hh("state.db"),
               sql="SELECT s.source, m.role, substr(m.content, 1, 300) FROM messages m JOIN sessions s ON s.id = m.session_id "
                   "WHERE m.role = 'assistant' AND m.content LIKE ? ORDER BY m.id DESC LIMIT 3", args=[f"%{mk}%"])
    return (r.get("rows") or [None])[0]


def _round(t, mk: str, timeout=240):
    sent = t.call("webhook", port=execs.PORTS["webhook"], route=ROUTE, secret=SECRET,
                  body={"text": f"这是一条测试消息。不要使用任何工具，只回复这一行：{mk}-OK"})
    row, secs = _h.poll(lambda: _reply(t, f"{mk}-OK"), timeout, 2)
    return sent, row, secs


def _gw_ready(t, timeout=120):
    # the status can still show the previous gateway as connected for a moment after a restart (on Windows the App's
    # quit kills it without its exit path, so its state file is stale): also require the listener to take a connection
    def ready():
        x = _gw(t)
        return x if x["running"] and x["webhook"] == "connected" and t.call("port_open", port=execs.PORTS["webhook"]) else None
    g, secs = _h.poll(ready, timeout, 1)
    return g, secs


@case("IM-03", "P1", "本地 webhook 平台收发：带签名的消息进来，agent（Strata）处理并回复；退出 App 再打开仍能收发",
      phase="gateway", order=57, timeout=900)
def im03(t):
    app = t.app
    _h.ensure_main(t)
    if app.running:
        app.stop()
    cfg = t.call("read", path=app.hh("config.yaml")) or ""
    if re.search(r"^platforms:", cfg, re.M):
        raise Fail("config.yaml 里已经有 platforms 段，不能安全追加测试路由")
    t.call("write", path=app.hh("config.yaml"), text=cfg.rstrip("\n") + "\n" + ROUTE_YAML)
    t.call("write", path=app.hh(".env"), text=_h.env_webhook())
    log0 = len((t.call("read", path=app.hh("logs/gateway.log"), max=5_000_000) or "").splitlines())
    try:
        app.start(timeout=240)
        g1, _ = _gw_ready(t)
        if not g1:
            raise Fail(f"网关没有 running 或 webhook 没连上：{_gw(t)}")
        mk1 = t.marker("IM3A")
        s1, row1, secs1 = _round(t, mk1)
        app.stop()
        app.start(timeout=240)
        g2, _ = _gw_ready(t)
        mk2 = t.marker("IM3B")
        s2, row2, secs2 = (_round(t, mk2) if g2 else ({}, None, None))
        log = (t.call("read", path=app.hh("logs/gateway.log"), max=5_000_000) or "").splitlines()[log0:]
        delivered = [ln[-120:] for ln in log if "[webhook] Response for" in ln]
        rejected = [ln[-160:] for ln in log if "[webhook]" in ln and ("reject" in ln.lower() or "invalid" in ln.lower())]
    finally:
        t.call("write", path=app.hh("config.yaml"), text=cfg)
    t.save("api.json", _h.j({"send1": s1, "reply1": row1, "send2": s2, "reply2": row2, "delivered_log": delivered,
                             "rejected_log": rejected}))
    t.note(send1=s1.get("status"), reply1_s=secs1, source1=(row1 or [None])[0], send2=s2.get("status"), reply2_s=secs2,
           delivered_lines=len(delivered), rejected=rejected[:3])
    # ::1 is tried only after 127.0.0.1 was refused (on Windows a refused connect takes ~2 s): informational
    v6 = (s1.get("ipv6_loopback") or {}).get("status")
    t.check(s1.get("status") in (200, 202),
            f"第一条 webhook 被拒：{s1.get('status')} {str(s1.get('json') or s1.get('error'))[:200]}"
            + (f"（随后 ::1 上 {v6}）" if v6 else ""))
    t.check(row1 is not None, "第一条消息 4 分钟内没有回复")
    t.check(g2 is not None, "重开 App 后网关没有 running 或 webhook 没连上")
    t.check(s2.get("status") in (200, 202), f"重开后的 webhook 被拒：{s2.get('status')} {str(s2.get('json') or s2.get('error'))[:200]}")
    t.check(row2 is not None, "重开后的消息 4 分钟内没有回复")
    t.check(len(delivered) >= 2, f"网关日志里只有 {len(delivered)} 条回复送达记录")
    t.note(summary=f"签名消息进来后 {secs1}s 回复（来源 {(row1 or [None])[0]}）；重开 App 后 {secs2}s 回复；网关日志有 {len(delivered)} 条送达")


DOMESTIC = ("feishu", "weixin", "qqbot", "dingtalk", "wecom", "yuanbao")

# Wrap the desktop bridge's QR poll so the page can count calls (bridge calls are not fetches).
WRAP_POLL = (
    "const d = window.hermesDesktop; if (!d || !d.imOnboardingPoll) return false;"
    "if (!d.__rdqaPoll) { const f = d.imOnboardingPoll.bind(d); window.__rdqaPollN = 0;"
    "  d.imOnboardingPoll = (...a) => { window.__rdqaPollN++; return f(...a); }; d.__rdqaPoll = true; }"
    "return true;")


@case("IM-01", "P1", "消息接入：国内平台都在；飞书、微信页能生成二维码（不扫码）；离开页面后停止轮询",
      phase="main", order=64, timeout=300)
def im01(t):
    _h.ensure_running(t)
    plats = t.api("/api/messaging/platforms", timeout=20).get("json") or {}
    rows = plats.get("platforms") if isinstance(plats, dict) else plats
    ids = {str((p or {}).get("id") or (p or {}).get("name")) for p in rows or []}
    missing = [x for x in DOMESTIC if x not in ids]
    t.ui("go", "/im/feishu", timeout=15)
    time.sleep(1.5)
    nav = t.ui("text", timeout=10) or ""
    wrapped = t.js(WRAP_POLL, 10)
    qr = {}
    for plat in ("feishu", "weixin"):
        t.ui("go", f"/im/{plat}", timeout=15)
        time.sleep(1.5)
        started = t.ui("click", "^开始扫码|^生成二维码|^开始接入", timeout=10)
        img, secs = _h.poll(lambda: t.js("return !!document.querySelector('img[alt=\"扫码接入二维码\"]')", 10), 45, 1)
        qr[plat] = {"started": started, "qr": bool(img), "secs": secs}
    _h.dom(t)
    # the page polls every max(2, intervalSeconds or 5) s once a QR flow is open: stay long enough to see it
    n_on, on_s = _h.poll(lambda: (t.js("return window.__rdqaPollN || 0", 10) or 0) or None, 25, 1)
    n_on = n_on or 0
    t.ui("go", "/new", timeout=15)
    time.sleep(2)
    n0 = t.js("return window.__rdqaPollN || 0", 10) or 0
    time.sleep(15)
    n1 = t.js("return window.__rdqaPollN || 0", 10) or 0
    t.save("api.json", _h.j({"platform_ids": sorted(ids), "qr": qr, "polls": [n_on, n0, n1]}))
    t.note(missing=missing, qr=qr, polls_while_on=n_on, first_poll_s=on_s, polls_after_leave=n1 - n0, wrapped=wrapped)
    t.check(not missing, f"平台列表缺少：{missing}")
    t.check("飞书接入" in nav and "微信接入" in nav, "侧栏没有“飞书接入”“微信接入”")
    for plat, v in qr.items():
        t.check(v["qr"], f"{plat} 页没有生成二维码：{v}")
    if wrapped:
        t.check(n_on > 0, "在接入页停了 25 秒也没有轮询扫码状态（计数为 0，可能计数没挂上）")
        t.check(n1 == n0, f"离开接入页后还在轮询：15 秒内又调了 {n1 - n0} 次")
    t.note(summary=f"国内平台 {len(DOMESTIC)} 个都在；飞书、微信二维码 {qr['feishu']['secs']}s / {qr['weixin']['secs']}s 生成；"
                   f"离开后 15 秒内轮询 {n1 - n0} 次")


@case("IM-04", "P1", "网关停止时进飞书、微信页：显示“启动网关”；点了用已保存的配置启动，不用扫码",
      phase="gateway", order=56, timeout=300)
def im04(t):
    if not t.state.get("im02_saved"):
        t.skip("IM-02 没有保存飞书凭据（“启动网关”只在已保存凭据时出现）")
    log0 = len((t.call("read", path=t.app.hh("logs/gateway.log"), max=20_000_000) or "").splitlines())
    st = _h.gw_stop(t)
    down, down_s = _h.poll(lambda: (not _gw(t)["running"]
                                    and not any(p["role"] == "gateway" for p in t.call("procs"))) or None, 90, 1)
    forced = [ln[:160] for ln in (t.call("read", path=t.app.hh("logs/gateway.log"), max=20_000_000) or "").splitlines()[log0:]
              if "Shutdown watchdog fired" in ln]
    t.note(stop=st, stop_s=down_s, stop_forced=forced)
    if forced:
        t.note(observation=f"停网关用了 {down_s}s：网关停到一半卡住，靠它自己的关停看门狗 60 秒后强制退出")
    # the group itself, not page text: other copy on these pages also contains 启动网关 (重新启动网关, 保存并启动网关)
    group = "document.querySelector('[role=group][aria-label=\"启动网关\"]')"
    seen = {}
    for plat in ("weixin", "feishu"):           # feishu last: IM-02 saved Feishu credentials only
        t.ui("go", f"/im/{plat}", timeout=15)
        shown, _ = _h.poll(lambda: t.js(f"return !!{group}", 10) or None, 8, 1)
        seen[plat] = bool(shown)
    _h.dom(t)
    clicked = t.js(f"const g = {group}; const b = g && g.querySelector('button'); if (!b || b.disabled) return false;"
                   "b.click(); return true", 10)
    g, secs = _h.poll(lambda: (lambda x: x if x["running"] else None)(_gw(t)), 90, 1)
    qr_needed = t.js("return !!document.querySelector('img[alt=\"扫码接入二维码\"]')", 10)
    t.note(stopped=bool(down), start_prompt=seen, clicked=clicked, started_s=secs, qr_shown=qr_needed)
    t.check(down, "停不了网关")
    t.check(seen.get("feishu"), f"网关停止、飞书已保存凭据时，飞书页没有“启动网关”：{seen}")
    t.check(clicked, "点不到“启动网关”")
    t.check(g is not None, "点了“启动网关”后 90 秒内网关没起来")
    t.check(not qr_needed, "启动网关时要求重新扫码")
    t.note(summary=f"网关停止时飞书页显示“启动网关”（微信没存凭据：{'也显示' if seen.get('weixin') else '不显示'}）；点了 {secs}s 起来，没要求扫码")


FAKE_FEISHU = "FEISHU_APP_ID=cli_rdqa0000fake0001\nFEISHU_APP_SECRET=rdqaFakeFeishuSecret000000000001\n"


@case("IM-02", "P1", "飞书配上假凭据：网关自动重启、不提示“网关重启失败”；平台显示可读的连接失败；App 不崩",
      phase="gateway", order=55, timeout=420)
def im02(t):
    # 1.0's Feishu page only saves after a QR scan, so the fake credentials go into the box .env (what a save writes)
    from cases.life2 import _gateway_up
    _h.ensure_main(t)
    if not _gateway_up(t):
        raise Fail(f"网关起不来，没法测：{_gw(t)}")
    envp = t.app.hh(".env")
    cur = t.call("read", path=envp) or ""
    t.call("write", path=envp, text=cur.rstrip("\n") + "\n" + FAKE_FEISHU)
    r = t.ui("gwRestart", 90000, timeout=100)
    labels = [x.get("label") for x in r.get("seen") or []]
    time.sleep(8)
    st = _h.status(t)
    fe = (st.get("gateway_platforms") or {}).get("feishu") or {}
    t.ui("go", "/im/feishu", timeout=15)
    time.sleep(3)
    page = t.ui("text", timeout=10) or ""
    alive = t.call("page").get("alive")
    _h.dom(t)
    t.state["im02_saved"] = True
    t.save("api.json", _h.j({"labels": labels, "feishu": fe, "gateway_running": st.get("gateway_running")}))
    t.note(labels=labels, feishu_state=fe.get("state"), feishu_error=str(fe.get("error_message") or fe.get("error") or "")[:200],
           gateway_running=st.get("gateway_running"), page_alive=alive)
    t.check(not any("失败" in str(x) for x in labels), f"保存后提示了重启失败：{labels}")
    t.check(r.get("ok"), f"网关没有显示“网关已重启”：{labels[-2:]}")
    t.check(st.get("gateway_running"), "配了假凭据后网关不在运行")
    t.check(alive, "页面没有响应（App 可能崩了）")
    readable = any(w in page for w in ("连接失败", "未连接", "失败", "错误", "无效", "检查"))
    t.check(fe.get("state") != "connected", f"假凭据居然显示已连接：{fe}")
    t.check(readable, "飞书页没有可读的连接失败说明")
    t.note(summary=f"假凭据保存后网关重启正常（{labels[-1] if labels else '?'}）；飞书状态 {fe.get('state')}，页面有中文的失败说明；App 正常")
