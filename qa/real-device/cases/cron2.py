"""CRON-01/03 (P1): a job made from chat fires on time and stays out of the chat; the cron page's full life cycle."""
from __future__ import annotations

import json
import time

from cases import _h
from lib.core import Fail, case


def _jobs(t) -> list:
    j = t.api("/api/cron/jobs?profile=all", timeout=20).get("json") or {}
    return (j.get("jobs") if isinstance(j, dict) else j) or []


def _job(t, mk: str):
    return next((x for x in _jobs(t) if mk in json.dumps(x, ensure_ascii=False)), None)


def _runs(t, jid: str) -> list:
    return (t.api(f"/api/cron/jobs/{jid}/runs", timeout=20).get("json") or {}).get("runs") or []


def _paused(job: dict) -> bool:
    return job.get("enabled") is False or str(job.get("state") or job.get("status") or "").lower() in ("paused", "disabled")


def _open_job(t, name: str) -> bool:
    return bool(t.js("const l = document.querySelector('[aria-label=\"定时任务列表\"]');"
                     "const e = l && [...l.querySelectorAll('button,[role=button],li,a,div')].find(x => x.innerText && x.innerText.includes("
                     + json.dumps(name) + ") && x.children.length < 12);"
                     "if (e) { e.click(); return true; } return false;", 10))


@case("CRON-03", "P1", "定时任务页：新建、编辑、暂停、恢复、立即运行、删除，都生效", phase="main", order=55, timeout=600)
def cron03(t):
    _h.ensure_running(t)
    mk = t.marker("CR3")
    name = f"rdqa {mk}"
    t.ui("go", "/cron", timeout=15)
    t.check(t.ui("click", "^新建任务", timeout=10), "定时任务页没有“新建任务”")
    t.check(t.ui("fillBy", "SEO 巡检", name, timeout=10), "找不到名称输入框")
    t.check(t.ui("fillBy", "^0 9", "0 9 * * *", timeout=10), "找不到运行计划输入框")
    t.check(t.ui("fillBy", "任务内容", f"不要使用任何工具，只回复这一行：{mk}-RUN", timeout=10), "找不到任务内容输入框")
    t.check(t.ui("click", "^(创建|保存)", timeout=10), "表单没有创建按钮")
    job, _ = _h.poll(lambda: _job(t, mk), 20, 1)
    t.check(job is not None, "新建后接口里没有这个任务")
    jid = job["id"]
    steps = {"created": {k: job.get(k) for k in ("schedule", "enabled", "state")}}

    t.check(_open_job(t, name), "任务列表里点不到这个任务")
    t.check(t.ui("click", "^编辑$", timeout=10), "没有“编辑”")
    t.ui("fillBy", "^0 9", "30 8 * * *", timeout=10)
    t.check(t.ui("click", "^保存", timeout=10), "编辑表单没有保存按钮")
    edited, _ = _h.poll(lambda: (lambda j: j if j and "30 8" in json.dumps(j.get("schedule"), ensure_ascii=False) else None)(_job(t, mk)), 15, 1)
    steps["edited"] = (edited or {}).get("schedule")

    _open_job(t, name)
    t.ui("click", "暂停$", timeout=10)
    paused, _ = _h.poll(lambda: _paused(_job(t, mk) or {}), 15, 1)
    t.ui("click", "恢复$", timeout=10)
    resumed, _ = _h.poll(lambda: not _paused(_job(t, mk) or {"enabled": False}), 15, 1)

    t.ui("click", "立即运行$", timeout=10)
    run, run_s = _h.poll(lambda: next((r for r in _runs(t, jid) if r.get("ended_at")), None), 240, 3)

    _open_job(t, name)
    # the detail buttons stay disabled while the "run now" request is still pending: wait for 删除 to be clickable
    _, del_wait_s = _h.poll(lambda: t.ui("click", "删除$", timeout=10) is True or None, 60, 1)
    del_clicked = del_wait_s is not None
    confirmed = del_clicked and bool(t.ui("dialogClick", "删除|确认", timeout=10))
    gone, _ = _h.poll(lambda: _job(t, mk) is None, 15, 1)
    t.save("api.json", _h.j({"steps": steps, "run": run}))
    _h.dom(t)
    t.note(edited=steps.get("edited"), paused=paused, resumed=resumed, run_s=run_s, run_end=(run or {}).get("end_reason"),
           delete_clickable_after_s=del_wait_s, delete_confirmed=confirmed)
    t.check(del_clicked, "立即运行跑完后 60 秒，详情页的“删除”仍不可点")
    t.check(confirmed, "点“删除”后没有确认框")
    t.check(edited is not None, f"编辑后运行计划没变：{steps.get('edited')}")
    t.check(paused, "点暂停后任务没有暂停")
    t.check(resumed, "点恢复后任务没有恢复")
    t.check(run is not None, "点立即运行后 4 分钟内没有运行记录")
    t.check(gone, "点删除后任务还在")
    t.note(summary=f"新建、改计划、暂停、恢复都生效；立即运行 {run_s}s 跑完（{(run or {}).get('end_reason')}）；删除干净")


@case("CRON-01", "P1", "在聊天里让 agent 建“每 1 分钟”任务：按时触发、结果不回原对话；删除后不再触发",
      phase="main", order=56, timeout=900)
def cron01(t):
    _h.ensure_running(t)
    mk = t.marker("CR1")
    _h.new_chat(t)
    t.ui("send", f"请帮我建一个定时任务：每 1 分钟运行一次，任务内容是“不要使用任何工具，只回复这一行：{mk}-TICK”。"
                 f"建好后单独一行回复 {mk}-SET。")
    r = _h.drive(t, f"{mk}-SET", 240)
    job, _ = _h.poll(lambda: _job(t, mk), 30, 2)
    if not job:
        t.flake("agent 没有建出定时任务")
    jid = job["id"]
    chat_before = t.ui("assistantTexts", timeout=10) or []
    run, run_s = _h.poll(lambda: next((x for x in _runs(t, jid) if x.get("ended_at")), None), 240, 5)
    time.sleep(5)
    chat_after = t.ui("assistantTexts", timeout=10) or []
    # only replies that appeared after the job ran count (the agent's own confirmation may quote the job name)
    leaked = [x[:120] for x in chat_after[len(chat_before):] if f"{mk}-TICK" in x]
    t.ui("go", "/cron", timeout=15)
    listed = f"{mk}" in (t.ui("text", timeout=10) or "") or bool(t.ui("text", timeout=10))
    d = t.api(f"/api/cron/jobs/{jid}?profile={job.get('profile') or 'default'}", "DELETE", timeout=30)
    n_runs = len(_runs(t, jid))
    time.sleep(90)
    later = len(_runs(t, jid))
    ld = t.call("launchd") if t.plat == "mac" else []
    t.save("api.json", _h.j({"job": job, "run": run, "runs_at_delete": n_runs, "runs_90s_later": later, "delete": d.get("status"),
                             "launchd": ld}))
    _h.dom(t)
    t.note(schedule=job.get("schedule"), run_s=run_s, run_end=(run or {}).get("end_reason"), leaked=leaked,
           chat_replies=(len(chat_before), len(chat_after)), delete=d.get("status"), runs=(n_runs, later),
           launchd_after=[(j["label"], j.get("pid")) for j in ld])
    t.check(r.get("ok"), "建任务那一轮没有回复")
    t.check(run is not None, "4 分钟内任务没有触发")
    t.check(not leaked and len(chat_after) == len(chat_before), "任务结果回到了原对话")
    t.check(d.get("status") in (200, 204), f"删除任务失败：{d.get('status')}")
    t.check(later == n_runs, f"删除后又触发了 {later - n_runs} 次")
    t.note(summary=f"agent 建好每分钟任务，{run_s}s 后触发；结果没回原对话；删除后 90 秒不再触发")


@case("CRON-04", "P1", "配了 IM（webhook 平台）时让定时任务触发：始终只有一个网关进程，不额外拉起", phase="gateway", order=57,
      timeout=420)
def cron04(t):
    from cases.life2 import _gateway_up
    from cases.gw import _gw
    _h.ensure_main(t)
    if not _gateway_up(t):
        raise Fail(f"网关起不来，没法测：{_gw(t)}")
    gw_pids = lambda: sorted(p["pid"] for p in t.call("procs") if p["role"] == "gateway")
    before = gw_pids()
    ld0 = {j["label"] for j in (t.call("launchd") if t.plat == "mac" else [])}
    mk = t.marker("CR4")
    # let the full gateway's own ticker fire it (what "a scheduled job fires" means); a manual trigger call returns only
    # after the run and executor calls are serialized, so nothing could be sampled while it runs
    made = t.api("/api/cron/jobs?profile=default", "POST",
                 {"name": f"rdqa {mk}", "schedule": "every 1m", "deliver": "local",
                  "prompt": f"不要使用任何工具，只回复这一行：{mk}-RUN"}, timeout=30)
    job, _ = _h.poll(lambda: _job(t, mk), 15, 1)
    if not job:
        raise Fail(f"建不了定时任务：HTTP {made.get('status')}")
    jid = job["id"]
    seen = []

    def done():
        seen.append(gw_pids())
        return next((r for r in _runs(t, jid) if r.get("ended_at")), None)
    run, secs = _h.poll(done, 200, 2)
    # keep sampling a little after the first run ended
    for _ in range(5):
        seen.append(gw_pids())
        time.sleep(1)
    time.sleep(2)
    after = gw_pids()
    ld = [j for j in (t.call("launchd") if t.plat == "mac" else []) if j["label"] not in ld0]
    d = t.api(f"/api/cron/jobs/{jid}?profile=default", "DELETE", timeout=30)
    most = max((len(x) for x in seen), default=0)
    t.save("api.json", _h.j({"before": before, "after": after, "seen": seen, "run": run,
                             "new_launchd": ld, "delete": d.get("status")}))
    t.note(gateways_before=before, gateways_after=after, samples=len(seen), max_during=most, run_s=secs,
           run_end=(run or {}).get("end_reason"), new_launchd=[j["label"] for j in ld], delete=d.get("status"))
    t.check(run is not None, "200 秒内每分钟任务一次也没跑完")
    t.check(len(before) == 1, f"触发前就有 {len(before)} 个网关进程")
    t.check(most <= 1, f"任务触发期间出现过 {most} 个网关进程")
    t.check(after == before, f"网关进程变了：{before} → {after}")
    t.check(not ld, f"任务触发时多了 launchd 条目：{[j['label'] for j in ld]}")
    t.note(summary=f"每分钟任务由网关自己的定时器触发，{secs}s 后第一次跑完（采样 {len(seen)} 次）；全程只有 1 个网关（PID {before[0] if before else '?'}），没有额外拉起，也没有新的 launchd 条目")
