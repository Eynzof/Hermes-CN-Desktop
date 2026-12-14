"""GW / LIFE / CRON: gateway start/restart/watchdog, clean exit, cron-spawned gateway residue."""
from __future__ import annotations

import time

from cases import _h
from lib import execs
from lib.core import Fail, case


def _gw(t) -> dict:
    s = _h.status(t)
    w = (s.get("gateway_platforms") or {}).get("webhook") or {}
    return {"running": s.get("gateway_running"), "state": s.get("gateway_state"), "pid": s.get("gateway_pid"),
            "mode": s.get("gateway_mode"), "webhook": w.get("state")}


@case("GW-02", "P0", "全新目录点“重启网关”3 次", phase="main", order=40, timeout=420, regress="P-124")
def gw02(t):
    _h.ensure_running(t)
    rounds = []
    pids = []
    for i in range(3):
        if i:
            time.sleep(11)
        r = t.ui("gwRestart", 90000, timeout=100)
        time.sleep(3)
        g = _gw(t)
        rounds.append({"ui": r, "status": g})
        pids.append(g.get("pid"))
    t.save("api.json", rounds)
    _h.dom(t)
    t.note(pids=pids, labels=[[x.get("label") for x in (r["ui"].get("seen") or [])] for r in rounds])
    for i, r in enumerate(rounds, 1):
        t.check(r["ui"].get("ok"), f"第 {i} 次重启没有显示“网关已重启”：{(r['ui'].get('seen') or [])[-1:]}")
        t.check(r["status"].get("running"), f"第 {i} 次重启后网关不是 running：{r['status']}")
    t.check(len(set(pids)) == 3 and None not in pids, f"三次重启的 PID 不是三个不同的值：{pids}")
    t.note(summary=f"三次都显示“网关已重启”，PID {pids}，均 running")


@case("GW-01", "P0", "配了 IM 启动 App，60 秒内网关自动 running", phase="gateway", order=50, timeout=420)
def gw01(t):
    _h.ensure_main(t)
    app = t.app
    if app.running:
        app.stop()
    t.call("write", path=app.hh(".env"), text=_h.env_webhook())
    ready = app.start(timeout=240)
    t0 = ready["launch_t"]
    g, secs = _h.poll(lambda: (lambda x: x if x["running"] and x["webhook"] == "connected" else None)(_gw(t)), 75, 1)
    since_launch = round(time.time() - t0, 1) if secs is not None else None
    t.save("api.json", {"ready": ready, "gateway": g})
    t.note(gateway=g, since_launch_s=since_launch)
    limit = t.expect["timing"]["gateway_auto_s"]
    t.check(since_launch is not None, f"网关没有自动 running 或 webhook 没连上：{g}")
    t.check(since_launch <= limit + 15, f"启动后 {since_launch}s 才 running，上限 {limit}s（含 App 启动）")
    t.state["gw_pid"] = g["pid"]
    t.note(summary=f"启动后 {since_launch}s 网关 running，webhook connected")


@case("GW-03", "P0", "强杀网关后看门狗拉起，webhook 重新连上", phase="gateway", order=51, timeout=300)
def gw03(t):
    if not t.app.running or not t.state.get("gw_pid"):
        t.skip("GW-01 没有留下运行中的网关")
    g0 = _gw(t)
    killed = t.call("kill", pid=g0["pid"], sig="SIGKILL")
    t0 = time.time()
    g, secs = _h.poll(lambda: (lambda x: x if x["running"] and x["pid"] not in (None, g0["pid"]) and x["webhook"] == "connected" else None)(_gw(t)),
                      t.expect["timing"]["watchdog_max_s"] + 20, 1)
    t.save("api.json", {"before": g0, "killed": killed, "after": g, "secs": secs})
    t.note(before_pid=g0["pid"], killed=killed, after=g, secs=secs)
    t.check(killed, f"没杀到网关进程 {g0['pid']}")
    t.check(secs is not None, f"{t.expect['timing']['watchdog_max_s'] + 20}s 内网关没有被拉起：{g}")
    t.check(secs <= t.expect["timing"]["watchdog_max_s"], f"看门狗 {secs}s 才拉起，上限 {t.expect['timing']['watchdog_max_s']}s")
    t.note(summary=f"kill -9 后 {secs}s 新网关 PID {g['pid']} running，webhook 重新连上")


@case("LIFE-01", "P0", "正常退出：3 秒和 60 秒时本轮进程为 0，端口释放", phase="life", order=60, timeout=300)
def life01(t):
    _h.ensure_running(t)
    before = t.call("procs")
    q = t.app.stop()
    marks = _h.procs_at(t, t.expect["timing"]["residue_check_s"])
    ports = t.call("ports", ports=[execs.PORTS["api"], execs.PORTS["webhook"]])
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"before": before}, {"quit": q}, marks, {"ports": ports}]))
    roles = [p["role"] for p in before]
    t.note(before_roles=roles, quit=q, left={k: [(p["pid"], p["role"]) for p in v["procs"]] for k, v in marks.items()},
           launchd={k: v["launchd"] for k, v in marks.items()}, ports=ports)
    t.state["residue_cleanup_life01"] = t.call("cleanup")
    t.check(q.get("exited"), f"App 没有退出：{q}")
    for k, v in marks.items():
        t.check(not v["procs"], f"退出 {k}s 后还有进程：{[(p['pid'], p['role'], p['cmd'][:80]) for p in v['procs']]}")
        t.check(not v["launchd"], f"退出 {k}s 后还有 launchd 条目：{v['launchd']}")
    t.check(all(x == "closed" for x in ports.values()), f"端口没释放：{ports}")
    t.note(summary=f"退出前 {len(before)} 个进程（{', '.join(sorted(set(roles)))}），3s/60s 时为 0，端口已释放")


@case("CRON-02", "P0", "没配 IM：定时任务拉起网关后退出 App，60 秒零残留", phase="life", order=61, timeout=600,
      regress="1.0 定时任务网关在 mac 上残留")
def cron02(t):
    app = t.app
    if not t.state.get("main_up"):
        _h.ensure_main(t)
    if app.box != "main":
        app.use_box("main")
    if app.running:
        app.stop()
    t.call("write", path=app.hh(".env"), text="")
    ready = app.start(timeout=240)
    if not app.running:
        raise Fail(f"App 没起来：{ready}")
    g = _gw(t)
    if g["running"]:
        t.api("/api/gateway/stop", "POST", {}, timeout=60)
        time.sleep(3)
    mk = t.marker("RDQA-CR2")
    job = t.api("/api/cron/jobs", "POST", {"name": "rdqa-cron02", "schedule": "every 1h", "deliver": "local",
                                           "prompt": f"只回复这一行，不要使用任何工具：{mk}"}, timeout=30)
    jid = ((job.get("json") or {}).get("job") or job.get("json") or {}).get("id")
    t.check(jid, f"建不了定时任务：{job.get('status')} {str(job.get('json'))[:200]}")
    trig = t.api(f"/api/cron/jobs/{jid}/trigger", "POST", {}, timeout=30)
    run, secs = _h.poll(lambda: next((r for r in ((t.api(f"/api/cron/jobs/{jid}/runs", timeout=20).get("json") or {}).get("runs") or [])
                                      if r.get("ended_at")), None), 240, 3)
    during = t.call("procs")
    q = app.stop()
    marks = _h.procs_at(t, t.expect["timing"]["residue_check_s"])
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"during": during}, {"quit": q}, marks]))
    t.save("api.json", {"job": job.get("json"), "trigger": trig.get("status"), "run": run, "run_secs": secs})
    t.note(run_end=(run or {}).get("end_reason"), run_secs=secs, during_roles=[p["role"] for p in during],
           left_60={k: [(p["pid"], p["role"]) for p in v["procs"]] for k, v in marks.items()},
           launchd={k: v["launchd"] for k, v in marks.items()})
    t.state["residue_cleanup_cron02"] = t.call("cleanup")
    t.check(run is not None, "4 分钟内定时任务没有跑完")
    last = marks[str(t.expect["timing"]["residue_check_s"][-1])]
    t.check(not last["procs"], f"退出 60s 后还有进程：{[(p['pid'], p['role'], p['cmd'][:100]) for p in last['procs']]}")
    t.check(not last["launchd"], f"退出 60s 后还有 launchd 条目：{[j['label'] for j in last['launchd']]}")
    t.note(summary=f"定时任务 {secs}s 跑完（{(run or {}).get('end_reason')}）；退出后 60s 零进程、零 launchd 条目")
