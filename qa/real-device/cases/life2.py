"""GW-05/06/08, LIFE-02/05, INS-04, UI-01/02 (P1): gateway control, app lifecycle, routes, persisted settings."""
from __future__ import annotations

import time

from cases import _h
from cases.gw import _gw
from lib import execs
from lib.core import Fail, case


def _clear_leftovers(t, tag: str) -> None:
    """Quit the app; if an earlier case left processes behind, note and clear them so this case starts clean."""
    if t.app.running:
        t.app.stop()
    time.sleep(3)
    left = t.call("procs")
    ld = t.call("launchd") if t.plat == "mac" else []
    if left or ld:
        t.note(leftover_before_start=[(p["pid"], p["role"], p.get("start", p.get("born"))) for p in left],
               launchd_before_start=[j["label"] for j in ld])
        t.state[f"residue_cleanup_{tag}"] = t.call("cleanup")


def _gateway_up(t) -> dict | None:
    """App running with the webhook platform configured and its gateway running, then one watchdog poll."""
    app = t.app
    cur = t.call("read", path=app.hh(".env")) or ""
    if "WEBHOOK_ENABLED=true" not in cur:
        if app.running:
            app.stop()
        t.call("write", path=app.hh(".env"), text=_h.env_webhook())
    if not app.running:
        app.start(timeout=240)

    # status alone is not enough: it still says running while a stopping gateway drains (up to 60 s)
    def live():
        x = _gw(t)
        return x if x["running"] and any(p["role"] == "gateway" for p in t.call("procs")) else None
    g, _ = _h.poll(live, 75, 1)
    if not g:
        t.ui("gwRestart", 90000, timeout=100)
        g, _ = _h.poll(live, 60, 1)
    time.sleep(15)
    return g if g and live() else None


@case("GW-05", "P1", "主动停止网关后 60 秒不被拉起；状态栏点一下能再起来；mac 上没有 hermes 的 launchd 服务",
      phase="gateway", order=52, timeout=420)
def gw05(t):
    if not t.app.running or not (_gw(t).get("running") or t.state.get("gw_pid")):
        t.skip("网关不在运行（GW-01 没有留下运行中的网关）")
    ld0 = t.call("launchd") if t.plat == "mac" else []
    st = _h.gw_stop(t)
    down, secs = _h.poll(lambda: not _gw(t)["running"], 30, 1)
    seen = []
    t0 = time.time()
    while time.time() - t0 < 60:
        g = _gw(t)
        if g["running"]:
            seen.append(round(time.time() - t0, 1))
        time.sleep(3)
    ld_all = t.call("launchd") if t.plat == "mac" else []
    old_labels = {j["label"] for j in ld0}
    # a label an earlier case left behind (e.g. the cron gateway's one-off launchd job) is reported there;
    # here only a new label, or one that is running, means launchd is managing the gateway
    ld = [j for j in ld_all if j["label"] not in old_labels or str(j.get("pid", "-")) != "-"]
    r = t.ui("gwRestart", 90000, timeout=100)
    up, up_s = _h.poll(lambda: (lambda x: x if x["running"] else None)(_gw(t)), 60, 1)
    t.save("api.json", _h.j({"stop": st, "restarted_while_stopped": seen, "launchd": ld, "ui": r, "after": up}))
    t.note(stop=st, stopped_after_s=secs, came_back_at=seen, launchd=ld, launchd_before=sorted(old_labels),
           ui_labels=[x.get("label") for x in r.get("seen") or []])
    t.check(down, "调用停止后网关没有停")
    t.check(not seen, f"停止后的 60 秒里网关被拉起过（第 {seen[:3]} 秒）")
    t.check(not ld, f"停止期间 launchd 里新增或在跑的 hermes 条目：{ld}")
    t.check(up is not None, f"点状态栏后网关没有起来：{r.get('seen', [])[-1:]}")
    t.state["gw_pid"] = (up or {}).get("pid")
    t.note(summary=f"停止后 60 秒保持停止，没有 launchd 条目；点状态栏后 {up_s}s 网关 running")


def _lines(t, rel: str) -> list:
    return (t.call("read", path=rel, max=20_000_000) or "").splitlines()


@case("GW-06", "P1", "强杀内核（dashboard）：Desktop 拉起内核，网关跟着回来；之后退出 App 不留网关", phase="gateway", order=58, timeout=420)
def gw06(t):
    _h.ensure_main(t)
    # start from a gateway the watchdog itself started on App launch (what a user with IM set up has); a gateway left
    # by an earlier case (cron's on-demand one, one started from the status bar) goes down other recovery paths
    _clear_leftovers(t, "gw06")
    wd_log, app_log = t.app.rel("rt/logs/gateway-watchdog.log"), t.app.rel("logs/app.log")
    wd0 = len(_lines(t, wd_log))
    if not _gateway_up(t):
        raise Fail(f"网关起不来，没法测：{_gw(t)}")
    from_wd = any("starting gateway" in ln for ln in _lines(t, wd_log)[wd0:])
    procs = t.call("procs")
    kern = [p for p in procs if p["role"] == "kernel"]
    if not kern:
        raise Fail(f"找不到内核进程：{[(p['pid'], p['role']) for p in procs]}")
    old_gw = [p["pid"] for p in procs if p["role"] == "gateway"]
    had_gw = bool(old_gw)
    wd1, al1 = len(_lines(t, wd_log)), len(_lines(t, app_log))
    t.call("kill", pid=kern[0]["pid"], sig="SIGKILL")
    t0 = time.time()
    api, api_s = _h.poll(lambda: t.api("/api/status", auth=False, timeout=5).get("status") == 200, 120, 1)

    def back():
        x = _gw(t)
        return x if x["running"] and any(p["role"] == "gateway" for p in t.call("procs")) else None
    g, g_s = _h.poll(back, 120, 2) if had_gw else (None, None)
    after = t.call("procs")
    kernels = [p for p in after if p["role"] == "kernel"]
    page = t.call("page")
    wd_after = [ln[:200] for ln in _lines(t, wd_log)[wd1:]]
    preflight = [ln[ln.find("Gateway preflight"):][:260] for ln in _lines(t, app_log)[al1:] if "Gateway preflight" in ln]
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"before": procs}, {"after": after}]))
    t.save("logs.json", _h.j({"watchdog_after_kill": wd_after, "preflight": preflight}))
    t.note(gateway_from_watchdog=from_wd, old_gateway=old_gw, old_kernel=kern[0]["pid"], api_back_s=api_s,
           gateway_back_s=g_s, kernels_after=[p["pid"] for p in kernels], page_alive=page.get("alive"),
           preflight=preflight[-1:] or None, watchdog_after_kill=wd_after[-4:])
    t.check(api, "120 秒内内核接口没有恢复")
    t.check(len(kernels) == 1 and kernels[0]["pid"] != kern[0]["pid"], f"内核进程不对：{[(p['pid']) for p in kernels]}")
    if had_gw:
        t.check(g is not None, "内核恢复后网关没有回来")
    t.check(page.get("alive"), "内核恢复后页面没有响应")
    gws = [p for p in after if p["role"] == "gateway"]
    q = t.app.stop()
    marks = _h.procs_at(t, (3, 20))
    t.save("quit.jsonl", "\n".join(_h.j(x) for x in [{"quit": q}, marks]))
    t.state["residue_cleanup_gw06"] = t.call("cleanup")
    left = [(p["pid"], p["role"], p["ppid"]) for p in marks["20"]["procs"]]
    t.note(gateways_after_recovery=[(p["pid"], p.get("ppid"), p.get("start", p.get("born"))) for p in gws], left_after_quit=left)
    t.check(len(gws) <= 1, f"内核恢复后有 {len(gws)} 个网关进程")
    t.check(q.get("exited"), f"App 没有退出：{q}")
    t.check(not left, f"内核恢复后退出 App，20 秒后还有进程：{left}")
    t.note(summary=f"杀内核后 {api_s}s 接口恢复，只有 1 个新内核" + (f"，{g_s}s 网关回来" if had_gw else "") + "；退出后零残留")


@case("GW-08", "P1", "不配 IM 启动 App，等 40 秒：网关保持停止", phase="life", order=58, timeout=420)
def gw08(t):
    app = t.app
    _h.ensure_main(t)
    _clear_leftovers(t, "gw08")
    t.call("write", path=app.hh(".env"), text="")
    ready = app.start(timeout=240)
    if not app.running:
        raise Fail(f"App 没起来：{ready}")
    seen = []
    t0 = time.time()
    while time.time() - t0 < 40:
        g = _gw(t)
        if g["running"]:
            seen.append({"t": round(time.time() - t0, 1), **g})
        time.sleep(2)
    gw_procs = [p for p in t.call("procs") if p["role"] == "gateway"]
    t.save("api.json", _h.j({"seen": seen, "gateway_procs": gw_procs}))
    t.note(running_seen=len(seen), gateway_procs=[p["pid"] for p in gw_procs])
    t.check(not seen and not gw_procs, f"没配 IM，网关却在跑：{seen[:2]} {[(p['pid'], p['cmd'][:80]) for p in gw_procs]}")
    t.note(summary="没配 IM，40 秒内网关一直停止，也没有网关进程")


@case("INS-04", "P1", "第二次启动到能输入 < 15 秒", phase="life", order=59, timeout=300)
def ins04(t):
    app = t.app
    _h.ensure_main(t)
    if app.running:
        app.stop()
        time.sleep(2)
    t0 = time.time()
    ready = app.start(timeout=120)
    ok, secs = _h.poll(lambda: t.ui("composerReady", timeout=5), 60, 0.3)
    total = round(time.time() - t0, 1)
    t.note(ready=ready, input_s=total)
    t.check(ok, "60 秒内输入框不可用")
    t.check(total < 15, f"热启动到能输入用了 {total}s（上限 15s）")
    t.note(summary=f"热启动 {total}s 到能输入（接口 {ready.get('api_s')}s）")


@case("LIFE-02", "P1", "连续打开、退出 5 次：每次正常，每次退出后零残留", phase="life", order=62, timeout=1200)
def life02(t):
    app = t.app
    _h.ensure_main(t)
    _clear_leftovers(t, "life02")
    rounds = []
    for i in range(5):
        if app.running:
            app.stop()
        ready = app.start(timeout=180)
        ok = app.running and t.api("/api/status", auth=False, timeout=10).get("status") == 200
        q = app.stop()
        left = _h.procs_at(t, (3,))["3"]
        rounds.append({"i": i + 1, "api_s": ready.get("api_s"), "ok": ok, "exited": q.get("exited"),
                       "left": [(p["pid"], p["role"]) for p in left["procs"]], "launchd": left["launchd"]})
    ports = t.call("ports", ports=[execs.PORTS["api"], execs.PORTS["webhook"]])
    t.save("proc.jsonl", "\n".join(_h.j(r) for r in rounds))
    t.state["residue_cleanup_life02"] = t.call("cleanup")
    t.note(rounds=rounds, ports=ports)
    for r in rounds:
        t.check(r["ok"] and r["exited"], f"第 {r['i']} 次没有正常打开或退出：{r}")
        t.check(not r["left"] and not r["launchd"], f"第 {r['i']} 次退出后有残留：{r['left']} {r['launchd']}")
    t.check(all(v == "closed" for v in ports.values()), f"端口没释放：{ports}")
    t.note(summary=f"5 次打开退出都正常，启动 {[r['api_s'] for r in rounds]}s，每次退出后 3 秒零残留")


@case("LIFE-05", "P1", "强杀 App 本体再打开：不出现两个内核，端口不冲突，数据完好", phase="life", order=63, timeout=600)
def life05(t):
    app = t.app
    _h.ensure_main(t)
    if not app.running:
        app.start(timeout=180)
    n0 = len((t.api("/api/sessions?limit=100", timeout=20).get("json") or {}).get("sessions") or [])
    procs = t.call("procs")
    main = [p for p in procs if p["role"] == "app"]
    t.check(bool(main), "找不到 App 进程")
    tok_before = t.call("token")
    t.call("kill", pid=main[0]["pid"], sig="SIGKILL")
    time.sleep(5)
    orphans = t.call("procs")
    app.running = False
    ready = app.start(timeout=240)
    time.sleep(5)
    after = t.call("procs")
    kernels = [p for p in after if p["role"] == "kernel"]
    # count again only from a 200 answer: right after the reopen the API may still be settling
    seen = []

    def count():
        r = t.api("/api/sessions?limit=100", timeout=20)
        rows = (r.get("json") or {}).get("sessions") if isinstance(r.get("json"), dict) else None
        seen.append({"status": r.get("status"), "rows": None if rows is None else len(rows),
                     "error": (r.get("error") or (str(r.get("json"))[:200] if rows is None else None))})
        return {"n": len(rows)} if r.get("status") == 200 and rows is not None and len(rows) >= n0 else None
    got, n1_s = _h.poll(count, 30, 2)
    n1 = got["n"] if n1_s is not None else (seen[-1]["rows"] if seen else None)
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"before": procs}, {"after_kill": orphans}, {"after_start": after},
                                                      {"sessions_polls": seen}]))
    t.note(orphans_after_kill=[(p["pid"], p["role"]) for p in orphans], kernels=[p["pid"] for p in kernels],
           sessions_before=n0, sessions_after=n1, sessions_after_s=n1_s, sessions_polls=seen[:3] + seen[-2:], ready=ready)
    # the reopened App may have adopted the orphan kernel: does that kernel still only take the killed launch's token?
    old_tok = t.api("/api/sessions?limit=1", timeout=20, token=tok_before).get("status")
    adopted = [ln[-200:] for ln in (t.call("read", path=app.rel("logs/app.log")) or "").splitlines()
               if "Adopting" in ln and "stale" in ln][-1:]
    ui_text = t.ui("text", timeout=15) or ""
    t.save("dom.txt", ui_text if isinstance(ui_text, str) else str(ui_text))
    ui_unavailable = isinstance(ui_text, str) and "不可用" in ui_text
    t.note(adopted_orphan=adopted, previous_token_status=old_tok, ui_shows_unavailable=ui_unavailable,
           orphan_kernel_reused=bool(kernels) and any(p["role"] == "kernel" and p["pid"] == kernels[0]["pid"] for p in orphans))
    t.check(app.running, f"强杀后再打开没起来：{ready}")
    t.check(len(kernels) == 1, f"再打开后有 {len(kernels)} 个内核：{[(p['pid'], p['cmd'][:80]) for p in kernels]}")
    stat = [x["status"] for x in seen]
    t.check(not (stat and all(x == 401 for x in stat) and old_tok == 200),
            f"再打开的 App 接管了强杀前留下的内核（{'；'.join(adopted) or '见 app.log'}），这个内核只认上次的会话令牌：本次令牌 30 秒内全是 401，"
            f"上次的令牌 200{'；界面显示“不可用”' if ui_unavailable else ''}")
    t.check(n1_s is not None, f"会话数从 {n0} 变成 {n1}（30 秒内的会话接口应答：{[(x['status'], x['rows']) for x in seen][-5:]}）")
    t.note(summary=f"强杀后留下 {len(orphans)} 个进程；再打开只有 1 个内核，会话 {n0}→{n1}")


@case("UI-01", "P1", "逐个打开一级路由：不白屏，没有未捕获的错误", phase="main", order=60, timeout=300)
def ui01(t):
    _h.ensure_running(t)
    routes = (t.expect.get("ui") or {}).get("routes") or []
    if not routes:
        t.skip("期望值文件里没有路由表")
    base_err = len(t.ui("errors", timeout=10) or [])
    bad = []
    for r in routes:
        t.ui("go", r, timeout=15)
        time.sleep(1.2)
        n = len((t.ui("text", timeout=10) or "").strip())
        errs = (t.ui("errors", timeout=10) or [])[base_err:]
        base_err += len(errs)
        if n < 80 or errs:
            bad.append({"route": r, "text_len": n, "errors": [str(e)[:200] for e in errs[:3]]})
    t.ui("go", "/new", timeout=15)
    t.save("routes.json", _h.j({"routes": routes, "bad": bad}))
    t.note(routes=len(routes), bad=bad)
    t.check(not bad, f"{len(bad)} 个路由有问题：{bad[:3]}")
    t.note(summary=f"{len(routes)} 个一级路由都能打开，没有未捕获的错误")


NAME_INPUT = "^Hermes\\|$"   # the name input: placeholder "Hermes", no aria-label


@case("UI-02", "P1", "改助手名、发送快捷键，重启 App：设置保持并生效", phase="main", order=61, timeout=420)
def ui02(t):
    _h.ensure_running(t)
    name = "RDQA助手" + t.marker("U").split("-")[1][:4]
    t.ui("go", "/common", timeout=15)
    t.check(t.ui("fillBy", NAME_INPUT, name, timeout=10), "找不到助手名称输入框")
    t.js("document.activeElement && document.activeElement.blur(); return true", 10)
    time.sleep(1)
    mod = "⌘/Ctrl+Enter 发送" if t.plat == "mac" else "Ctrl+Enter 发送"
    sc = t.ui("settingRadio", "发送快捷键", mod, timeout=10)
    t.check(sc.get("ok"), f"改不了发送快捷键：{sc}")
    t.app.stop()
    t.app.start(timeout=180)
    t.ui("go", "/common", timeout=15)
    time.sleep(1)
    txt = t.ui("text", timeout=10) or ""
    active = t.js("return [...document.querySelectorAll('main button')].filter(b => b.innerText.trim().endsWith('Enter 发送'))"
                  ".map(b => b.innerText.trim() + '=' + b.dataset.active)", 10)
    mk = t.marker("U2")
    _h.new_chat(t)
    t.ui("send", f"不要用工具，只回复 {mk}", "enter", timeout=10)
    time.sleep(2.5)
    held = t.js("const c = document.querySelector('textarea[aria-label=\"输入消息\"]'); return c ? c.value : null", 10) or ""
    enter_sent = bool(t.ui("userTexts", timeout=10))
    r = _h.chat(t, f"不要用工具，只回复 {mk}", mk, timeout=120, new=False)
    page = t.ui("text", timeout=10) or ""
    _h.dom(t)
    t.note(name=name, shortcut_buttons=active, enter_sent=enter_sent)
    try:
        t.check(f"{mod}=true" in (active or []), f"重启后发送快捷键没保持：{active}")
        t.check(not enter_sent and mk in held, f"改成 {mod} 后单按 Enter 还是发出去了（输入框剩 {held[:30]!r}）")
        t.check(r.get("ok"), "重启后聊不了")
        t.check(name in page, f"对话页上看不到新名字 {name}（回复上方应显示它）")
    finally:
        t.ui("go", "/common", timeout=15)
        t.ui("fillBy", NAME_INPUT, "", timeout=10)
        t.js("document.activeElement && document.activeElement.blur(); return true", 10)
        t.ui("settingRadio", "发送快捷键", "Enter 发送", timeout=10)
    t.note(summary=f"重启后助手名 {name} 显示在回复上方；发送快捷键保持为 {mod}，单按 Enter 不发送")


def _kill_kernel_mid_reply(t, mk):
    """Start a long reply, SIGKILL the kernel once text streams. Returns (old kernel pid, api back secs)."""
    from cases.chat2 import _start_long
    _start_long(t, "钱塘江", mk, 2500)
    kern = [p for p in t.call("procs") if p["role"] == "kernel"]
    if not kern:
        raise Fail("找不到内核进程")
    busy = t.ui("busy", timeout=10)
    t.call("kill", pid=kern[0]["pid"], sig="SIGKILL")
    ok, secs = _h.poll(lambda: t.api("/api/status", auth=False, timeout=5).get("status") == 200, 90, 0.5)
    return kern[0]["pid"], secs if ok else None, busy


def _wait_end(t, mk, timeout=300):
    """The kernel auto-continues an interrupted turn after it is restarted; the page may sit on the home page
    meanwhile, so watch the stored reply rather than the page. Returns (last assistant text, secs)."""
    from cases.chat2 import _sid, _stored
    sid = _sid(t, mk)
    if not sid:
        return "", None
    def done():
        rows = _stored(t, sid)
        last = next((c for r, c in reversed(rows) if r == "assistant"), "")
        return last if f"{mk}-END" in last else None
    last, secs = _h.poll(done, timeout, 3)
    if last is None:
        rows = _stored(t, sid)
        last = next((c for r, c in reversed(rows) if r == "assistant"), "")
    return last, secs


@case("LIFE-03", "P1", "回复过程中强杀内核：约 10 秒恢复，回复续完（页面跳回首页登记为 KNOWN）", phase="main", order=70, timeout=600)
def life03(t):
    _h.ensure_running(t)
    mk = t.marker("L3")
    old, back, busy = _kill_kernel_mid_reply(t, mk)
    if not busy:
        t.flake("杀内核前回复已经结束")
    href = t.call("page").get("href")
    last, end_s = _wait_end(t, mk)
    _h.dom(t)
    t.note(old_kernel=old, api_back_s=back, page_after=href, stored_len=len(last), finished_after_s=end_s)
    t.check(back is not None, "90 秒内内核接口没有恢复")
    t.check(back <= 30, f"内核 {back}s 才恢复（期望约 10s）")
    t.check(f"{mk}-END" in last, f"5 分钟内回复没有续完（落库的回复 {len(last)} 字，没有结尾标记）")
    t.note(summary=f"杀内核后 {back}s 接口恢复，内核自动续写，{end_s}s 后回复完整（{len(last)} 字）；恢复后页面在 {href.split('#')[-1] if href else '?'}（跳回首页为已知行为）")


@case("LIFE-04", "P1", "回复过程中强杀内核，恢复后退出 App：不留网关", phase="life", order=64, timeout=600,
      regress="0.9.8-qa.3 问题 3")
def life04(t):
    _h.ensure_main(t)
    if not _gateway_up(t):
        raise Fail(f"网关起不来，没法测：{_gw(t)}")
    gw0 = _gw(t)
    mk = t.marker("L4")
    old, back, busy = _kill_kernel_mid_reply(t, mk)
    _wait_end(t, mk)
    before = t.call("procs")
    q = t.app.stop()
    marks = _h.procs_at(t, t.expect["timing"]["residue_check_s"])
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"before": before}, {"quit": q}, marks]))
    t.state["residue_cleanup_life04"] = t.call("cleanup")
    last = marks[str(t.expect["timing"]["residue_check_s"][-1])]
    t.note(api_back_s=back, gateway_before=gw0.get("pid"), before=[(p["pid"], p["role"]) for p in before],
           left={k: [(p["pid"], p["role"]) for p in v["procs"]] for k, v in marks.items()})
    t.check(back is not None, "内核没有恢复")
    t.check(q.get("exited"), f"App 没有退出：{q}")
    t.check(not [p for p in last["procs"] if p["role"] == "gateway"], f"退出后留下网关：{[(p['pid'], p['cmd'][:80]) for p in last['procs']]}")
    t.check(not last["procs"] and not last["launchd"], f"退出后有残留：{[(p['pid'], p['role']) for p in last['procs']]} {last['launchd']}")
    t.note(summary=f"杀内核后 {back}s 恢复；退出 App 后 60 秒零残留，没有留下网关")


@case("LIFE-06", "P1", "启动没完成就退出不留内核；App 被强杀后再打开、接管留下的内核，之后内核崩溃仍会被自动拉起",
      phase="life", order=65, timeout=600, regress="F-09（qa.4 上发现）")
def life06(t):
    app = t.app
    _h.ensure_main(t)
    if app.running:
        app.stop()
    log = lambda: t.call("read", path=app.rel("logs/app.log"), max=5_000_000) or ""
    probs, note = [], {}
    # A. quit the moment the kernel API answers, before the App has registered the kernel as its own
    app.ex.call("launch", timeout=120, env={})
    app.running = True
    _, up_s = _h.poll(lambda: t.api("/api/status", auth=False, timeout=2).get("status") == 200, 120, 0.1)
    booted = app.booted()
    qa = app.stop(wait_boot=False)
    time.sleep(5)
    left_a = [p for p in t.call("procs") if p["role"] in ("kernel", "gateway")]
    note.update(a_api_up_s=up_s, a_booted_at_quit=booted, a_quit=qa, a_left=[(p["pid"], p["role"]) for p in left_a])
    if up_s is None:
        probs.append("A：启动后 120 秒内核接口没起来")
    elif booted is False and left_a:
        probs.append(f"A：启动没完成就退出，内核留了下来：{[(p['pid'], p['role']) for p in left_a]}")
    elif booted is not False:
        note["a_window"] = "退出时 App 已经启动完（或读不到日志），没卡到启动中的窗口"
    # B. a kernel the App adopted: A's leftover, else force-kill the App so its kernel is left behind
    if not [p for p in left_a if p["role"] == "kernel"]:
        if not app.running:
            app.start(timeout=180)
        main = [p for p in t.call("procs") if p["role"] == "app"]
        if not main:
            raise Fail("找不到 App 进程")
        t.call("kill", pid=main[0]["pid"], sig="SIGKILL")
        time.sleep(5)
        app.running = False
    n0 = len(log())
    ready = app.start(timeout=240)
    ready["booted_s"] = app.wait_booted(30)  # an adopted kernel answers at once; the App logs the adoption after
    adopted = [ln[-200:] for ln in log()[n0:].splitlines() if "Adopting" in ln]
    kern = [p for p in t.call("procs") if p["role"] == "kernel"]
    note.update(b_ready=ready, b_adopted=adopted, b_kernels=[p["pid"] for p in kern])
    if not app.running or not kern:
        raise Fail(f"B：再打开没起来或找不到内核：{ready}")
    if not adopted:
        note["b_window"] = "再打开时没有接管旧内核（起了新内核），B 没测到"
    else:
        t.call("kill", pid=kern[0]["pid"], sig="SIGKILL")
        time.sleep(1)
        _, back = _h.poll(lambda: t.api("/api/status", auth=False, timeout=5).get("status") == 200, 90, 0.5)
        sup = [ln[-160:] for ln in log()[n0:].splitlines() if "supervisor" in ln]
        note.update(b_back_s=back, b_supervisor=sup)
        if back is None:
            probs.append(f"B：接管留下的内核后，内核崩溃 90 秒内没有被拉起（app.log 里 supervisor 记录：{sup or '无'}）")
    q = app.stop()
    marks = _h.procs_at(t, t.expect["timing"]["residue_check_s"])
    last = marks[str(t.expect["timing"]["residue_check_s"][-1])]
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"a_left": left_a}, {"quit": q}, marks]))
    t.state["residue_cleanup_life06"] = t.call("cleanup")
    note["left_at_exit"] = {k: [(p["pid"], p["role"]) for p in v["procs"]] for k, v in marks.items()}
    t.note(**note)
    if last["procs"] or last["launchd"]:
        probs.append(f"退出后有残留：{[(p['pid'], p['role']) for p in last['procs']]} {last['launchd']}")
    if probs:
        raise Fail("；".join(probs))
    if note.get("a_window") and note.get("b_window"):
        t.skip("A、B 两种情形都没卡到")
    t.note(summary="；".join(x for x in [
        note.get("a_window") or "A：启动没完成就退出，没有留下内核",
        note.get("b_window") or f"B：接管旧内核后杀内核，{note.get('b_back_s')}s 拉起", "退出零残留"]))


@case("GW-04", "P1", "停止竞态：强杀网关、看门狗拉起后 4/8/12 秒发停止，再等 100 秒，三次都保持停止",
      phase="gateway", order=54, timeout=1500, regress="4cb6690、6ed5774")
def gw04(t):
    # The watchdog has 5 start attempts, cleared only after 10 min of stable running (gateway_watchdog.rs
    # STABLE_RESET); earlier gateway cases (GW-03's kill, GW-05) spend some, and this case needs three.
    # Reopen the App so the case starts with the full budget.
    if t.app.running:
        t.app.stop()
        ready = t.app.start()
        if not t.app.running:
            raise Fail(f"重开 App（给看门狗满额重试次数）没起来：{ready}")
        t.note(relaunched_for_fresh_watchdog=True)
    else:
        _h.ensure_running(t)
    if not _gw(t)["running"]:
        t.ui("gwRestart", 90000, timeout=100)
    # After a planned stop the watchdog only re-adopts a manually started gateway once its 10 s poll has seen it
    # running (gateway_watchdog.rs POLL_INTERVAL); kill earlier and it is, by design, not restarted.
    adopt_s = 15
    time.sleep(adopt_s)
    rounds = []
    for d in (4, 8, 12):
        g0, _ = _h.poll(lambda: (lambda x: x if x["running"] else None)(_gw(t)), 60, 1)
        if not g0:
            raise Fail(f"{d}s 这一轮开始时网关没在跑")
        t.call("kill", pid=g0["pid"], sig="SIGKILL")
        g1, back = _h.poll(lambda: (lambda x: x if x["running"] and x["pid"] != g0["pid"] else None)(_gw(t)), 60, 0.5)
        if not g1:
            raise Fail(f"{d}s 这一轮看门狗没有拉起网关")
        time.sleep(d)
        st = _h.gw_stop(t)
        down, _ = _h.poll(lambda: not _gw(t)["running"], 30, 1)
        seen = []
        t0 = time.time()
        while time.time() - t0 < 100:
            if _gw(t)["running"]:
                seen.append(round(time.time() - t0, 1))
            time.sleep(4)
        rounds.append({"delay": d, "watchdog_s": back, "stop": st, "down": bool(down), "came_back_at": seen[:5]})
        t.ui("gwRestart", 90000, timeout=100)   # next round starts from a running gateway
        time.sleep(adopt_s)
    t.save("api.json", _h.j(rounds))
    t.note(rounds=rounds)
    for r in rounds:
        t.check(r["down"], f"拉起后 {r['delay']}s 发停止，网关没有停：{r}")
        t.check(not r["came_back_at"], f"拉起后 {r['delay']}s 发停止，之后 100 秒内又被拉起：{r['came_back_at']}")
    t.note(summary="三轮（4/8/12 秒）停止后 100 秒都保持停止")


@case("ENV-01", "P1", "设置 → 环境检查：重新检查后每项和实际一致；1.0 起没有“浏览器能力”两项", phase="main", order=62, timeout=240)
def env01(t):
    _h.ensure_running(t)
    t.ui("go", "/env", timeout=15)
    time.sleep(2)
    t.ui("click", "^刷新检查", timeout=10)
    time.sleep(3)
    page = t.ui("text", timeout=10) or ""
    data = t.js("return await window.hermesDesktop.environmentCheck()", 60) or {}
    items = data.get("items") or []
    t.save("env.json", _h.j(data))
    _h.dom(t)
    bad = []
    for it in items:
        p = it.get("path")
        if p and it.get("status") == "ok":
            rel = None
            try:
                rel = _h.rel_path(t, p)
            except Exception:
                rel = None
            if rel is not None and not (t.call("stat", paths=[rel]) or {}).get(rel):
                bad.append({"id": it.get("id"), "why": "检查说正常，但路径不存在", "path": p})
    browser = [it.get("id") for it in items if "browser" in str(it.get("id", "")).lower() or "浏览器" in str(it.get("label", ""))]
    req_err = [it.get("id") for it in items if it.get("status") == "error" and it.get("required")]
    errs = [(it.get("id"), it.get("status")) for it in items if it.get("status") in ("error", "warning")]
    t.note(items=len(items), errors_warnings=errs, required_errors=req_err, browser_items=browser, mismatches=bad,
           page_summary="环境摘要" in page)
    t.check(items, "环境检查没有返回任何项")
    t.check("环境摘要" in page, "环境检查页没有显示“环境摘要”")
    t.check(not req_err, f"核心项报错：{req_err}")
    t.check(not browser, f"1.0 不该再有浏览器能力检查项：{browser}（由 ffaca22a 删除；qa.3 不含这个提交）")
    t.check(not bad, f"检查结果和实际不一致：{bad[:3]}")
    t.note(summary=f"{len(items)} 项检查，核心项无错误，没有浏览器能力项；提示 {len(errs)} 项（见 env.json，人工复核）")


FAKE_KEYS = ("sk-rdqaFAKE0123456789abcdefABCDEF", "rdqa-fake-feishu-secret-7f3c9a", "rdqa-dummy", "rdqa-local-secret")


@case("ENV-02", "P1", "导出诊断包：生成成功，含桌面日志和 gateway-watchdog.log；全文找不到任何 key、令牌（含测试用假 key）",
      plat="mac", phase="life", order=57, timeout=300)
def env02(t):
    # mac only: the export opens the folder in Finder; on Windows it writes into the real Downloads folder
    # (dirs::download_dir ignores USERPROFILE) and pops Explorer, so it stays off the Windows test machine.
    if t.ex.name != "a7":
        t.skip("导出后会弹出访达窗口，只在 A7 上跑")
    _h.ensure_running(t)
    envp = t.app.hh(".env")
    old = t.call("read", path=envp) or ""
    t.call("write", path=envp, text=old + f"\nOPENAI_API_KEY={FAKE_KEYS[0]}\nFEISHU_APP_SECRET={FAKE_KEYS[1]}\n")
    try:
        t.ui("go", "/debug", timeout=15)
        time.sleep(1.5)
        t.check(t.ui("click", "导出诊断包$", timeout=10), "调试页没有“导出诊断包”按钮")
        msg, secs = _h.poll(lambda: (lambda x: x if ("已导出诊断包" in x or "导出诊断包失败" in x) else None)(t.ui("text", timeout=10) or ""), 90, 1)
    finally:
        t.call("write", path=envp, text=old)
    msg = msg or ""
    import re
    m = re.search(r"已打开所在文件夹：(.+?\.zip)", msg)
    zipp = m.group(1).strip() if m else None
    rel = None
    if zipp:
        try:
            rel = _h.rel_path(t, zipp)
        except Exception:
            rel = None
    t.note(export_s=secs, zip=zipp, inside_run=rel is not None)
    t.check("已导出诊断包" in msg, f"导出失败：{msg[-200:]}")
    t.check(rel is not None, f"诊断包写到了便携目录以外：{zipp}")
    scan = t.call("zipscan", path=rel, needles=list(FAKE_KEYS),
                  regex=[r"sk-[A-Za-z0-9]{20,}", r"Bearer [A-Za-z0-9._-]{20,}", r"(?i)api[_-]?key\W{1,4}[A-Za-z0-9_-]{16,}"])
    names = [n for n, _ in scan.get("names") or []]
    t.save("bundle.json", _h.j({"names": scan.get("names"), "hits": scan.get("hits")}))
    t.call("rm", path=rel)
    # logs/desktop/ is <runtime root>/logs (watchdog log, shell panics); it only exists once something was written
    wd_on_disk = bool((t.call("stat", paths=[t.app.rel("rt/logs/gateway-watchdog.log")]) or {}).get(t.app.rel("rt/logs/gateway-watchdog.log")))
    has_profile = any(n.startswith("logs/active-profile/") and n.endswith(("gateway.log", "agent.log")) for n in names)
    has_wd = "logs/desktop/gateway-watchdog.log" in names
    hits = scan.get("hits") or []
    t.note(files=len(names), profile_logs=has_profile, watchdog_on_disk=wd_on_disk, watchdog_in_bundle=has_wd, hits=hits)
    t.check(has_profile, "诊断包里没有内核日志（logs/active-profile/）")
    t.check(wd_on_disk, "运行目录里还没有 gateway-watchdog.log，这条用例应排在网关用例之后")
    t.check(has_wd, "磁盘上有 gateway-watchdog.log，诊断包里没有（logs/desktop/）")
    t.check(not hits, f"诊断包里有 key 或令牌：{hits[:5]}")
    t.note(summary=f"诊断包 {len(names)} 个文件，含内核日志和 logs/desktop/gateway-watchdog.log；扫描不到任何 key、令牌（含测试用假 key）")



@case("GW-07", "P1", "先有一个手工起的 sessions-only 网关，再启动配了 IM 的 App：App 换成完整网关、消息能收发；退出后不留网关",
      phase="life", order=65, timeout=900, regress="qa.1 不清理")
def gw07(t):
    import re
    from cases import im
    app = t.app
    _h.ensure_main(t)
    _clear_leftovers(t, "gw07")
    cfg = t.call("read", path=app.hh("config.yaml")) or ""
    if re.search(r"^platforms:", cfg, re.M):
        raise Fail("config.yaml 里已经有 platforms 段，不能安全追加测试路由")
    t.call("write", path=app.hh("config.yaml"), text=cfg.rstrip("\n") + "\n" + im.ROUTE_YAML)
    t.call("write", path=app.hh(".env"), text=_h.env_webhook())
    gws = lambda: [p for p in t.call("procs") if p["role"] == "gateway"]
    try:
        so = t.call("rt_sessions_gateway")
        if not so.get("pid"):
            raise Fail(f"起不了 sessions-only 网关：{so}")
        up, _ = _h.poll(lambda: any(p["pid"] == so["pid"] for p in gws()) or None, 30, 1)
        time.sleep(8)
        app.start(timeout=240)
        status_at_start = _gw(t)
        new, secs = _h.poll(lambda: (lambda g: g if len(g) == 1 and g[0]["pid"] != so["pid"] else None)(gws()), 120, 2)
        # the new gateway's process shows up before its webhook listener binds: send only once it takes connections
        ready, ready_s = im._gw_ready(t, 120)
        mk = t.marker("GW7")
        sent, row, rsecs = im._round(t, mk, timeout=120) if ready else ({"status": None}, None, None)
        after = gws()
        status = _gw(t)
        q = app.stop()
        marks = _h.procs_at(t, (3, 60))
    finally:
        if app.running:
            app.stop()
        t.call("write", path=app.hh("config.yaml"), text=cfg)
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"sessions_only": so, "visible": bool(up)}, {"status_at_start": status_at_start},
                                                     {"after": after, "status": status}, {"quit": q}, marks]))
    t.state["residue_cleanup_gw07"] = t.call("cleanup")
    still_so = any(p["pid"] == so["pid"] for p in after)
    left = [(p["pid"], p["role"]) for p in marks["60"]["procs"]]
    t.note(sessions_only_pid=so["pid"], visible=bool(up), takeover_s=secs, gateways_after=[(p["pid"], p["cmd"][-70:]) for p in after],
           sessions_only_still_running=still_so, status_reported=status, webhook_reply=bool(row), reply_s=rsecs,
           sent=sent.get("status") if isinstance(sent, dict) else sent, listener_ready_s=ready_s, left_after_quit=left)
    t.check(up, "sessions-only 网关没起来（或进程列表里看不到）")
    t.check(new is not None and not still_so, f"App 启动后 120 秒内没有换成完整网关（sessions-only {so['pid']} 还在：{still_so}）")
    t.check(ready is not None, "完整网关起来后 120 秒内 webhook 没接上（状态不是 connected 或端口不通）")
    t.check(row is not None, "App 运行期间 webhook 消息 120 秒内没有回复（消息平台没接上）")
    t.check(len(after) == 1, f"App 运行期间有 {len(after)} 个网关进程")
    t.check(not left, f"退出 60 秒后还有进程：{left}")
    t.note(summary=f"App 启动 {secs}s 内换掉 sessions-only 网关，webhook 消息 {rsecs}s 回复；只有一个网关；退出后零残留")
