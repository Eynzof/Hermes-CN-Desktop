"""UPG: data made by the previous release survives the switch to this package (portable, same data dir)."""
from __future__ import annotations

import hashlib
import json
import time

from cases import _h
from lib.core import Fail, case

# What an existing user has: an older config (v39) with custom values, a custom skill, a cron job,
# a second profile, memory, a persona and fake IM credentials.
SEED_CONFIG_EXTRA = "_config_version: 39\nagent:\n  max_turns: 77\n"
SEED_SKILL = "---\nname: rdqa-skill\ndescription: RDQA upgrade fixture skill\n---\n\nReply RDQA-SKILL-OK when asked.\n"
SEED_SOUL = "# Persona\n\nYou are the RDQA upgrade fixture persona. Keep this file.\n"
SEED_MEMORY = "RDQA upgrade fixture memory line\n"
SEED_ENV = "FEISHU_APP_ID=cli_rdqa_fake\nFEISHU_APP_SECRET=rdqa-fake-secret-not-real\nQA_PRESERVE=upg\n"


def _digest(rows) -> str:
    return hashlib.sha256(json.dumps(rows, ensure_ascii=False).encode()).hexdigest()[:16]


def _chats(t, hh):
    r = t.call("db", path=hh + "/state.db", sql="select session_id, id, role, content from messages order by session_id, id", limit=5000)
    by = {}
    for sid, _id, role, content in r.get("rows") or []:
        by.setdefault(sid, []).append([role, content])
    return {sid: [len(v), _digest(v)] for sid, v in by.items()}


def _files(t, hh):
    """Hashes of files the upgrade must not touch, plus a semantic look at the ones it may rewrite."""
    want = ["SOUL.md", "skills/rdqa/rdqa-skill/SKILL.md", "memories/MEMORY.md"]
    st = t.call("stat", paths=[f"{hh}/{w}" for w in want], hash=True)
    out = {w: (st.get(f"{hh}/{w}") or {}).get("sha256") if st.get(f"{hh}/{w}") else None for w in want}
    env = t.call("read", path=f"{hh}/.env") or ""
    out[".env lines kept"] = all(line in env for line in SEED_ENV.splitlines())
    prof = t.call("read", path=f"{hh}/profiles/rdqa-second/config.yaml") or ""
    out["second profile kept"] = "max_turns: 55" in prof
    return out


@case("UPG-01", "P0", "上一正式版的数据目录换成新版打开：不提示不兼容，换成内置内核", phase="upgrade", order=70, timeout=1500)
def upg01(t):
    prev = t.run.prev_pkg
    if prev is None:
        t.skip("没有上一正式版的包")
    app, ex = t.app, t.ex
    app.use_box("upg")
    hh = app.hh()
    # 1. previous release: real chat (2 rounds) + the data an old user has
    if not ex.paths().get("prev_zip"):
        t.skip("执行端上没有上一版的包")
    app.prepare(zip_path=ex.paths()["prev_zip"], slot="app-prev", fresh_rt=True,
                config=_h.base_config(t, SEED_CONFIG_EXTRA), env_file=SEED_ENV)
    w = app.start(wait_page=False, timeout=240)
    if not app.running:
        raise Fail(f"上一版 {prev.version} 没起来：{w}")
    old_status = _h.status(t)
    mk = t.marker("RDQA-UPG")
    code = "蓝鲸-" + mk[-4:]
    r = t.call("ws", timeout=700, steps=[
        {"do": "create"},
        {"do": "prompt", "text": f"请只回复这一行，不要使用任何工具：{mk}-OLD1", "expect": f"{mk}-OLD1", "timeout": 240},
        {"do": "prompt", "text": f"记住这个暗号：{code}。不要用任何工具，只回复一行：{mk}-OLD2", "expect": f"{mk}-OLD2", "timeout": 240},
    ])
    steps = r.get("steps") or []
    if not all(s.get("ok", True) for s in steps if s.get("do") == "prompt"):
        app.stop()
        t.flake(f"上一版聊天没照做：{[s.get('text', '')[:80] for s in steps if s.get('do') == 'prompt']}")
    # the ws session id is a live handle; resume needs the persistent id from state.db
    q = t.call("db", path=hh + "/state.db", sql="select session_id from messages where content like ? order by id limit 1",
               args=[f"%{mk}-OLD1%"])
    sid = ((q.get("rows") or [[None]])[0] or [None])[0]
    if not sid:
        app.stop()
        raise Fail("上一版的对话没有落库（state.db 里找不到标记）")
    cron = t.api("/api/cron/jobs", "POST", {"name": "rdqa-upg-cron", "schedule": "every 1d", "deliver": "local",
                                            "prompt": "RDQA upgrade fixture cron"}, timeout=30)
    t.call("write", path=f"{hh}/skills/rdqa/rdqa-skill/SKILL.md", text=SEED_SKILL)
    t.call("write", path=f"{hh}/SOUL.md", text=SEED_SOUL)
    t.call("write", path=f"{hh}/memories/MEMORY.md", text=SEED_MEMORY)
    t.call("write", path=f"{hh}/profiles/rdqa-second/config.yaml", text=_h.base_config(t, "agent:\n  max_turns: 55\n"))
    app.stop()
    time.sleep(2)
    t.state["upg_official_after_prev"] = t.call("snap", path=app.rel("home/.hermes"))
    before = {"chats": _chats(t, hh), "files": _files(t, hh), "status": {k: old_status.get(k) for k in ("version", "config_version")},
              "sid": sid, "code": code, "marker": mk, "cron": cron.get("status")}
    t.state["upg_before"] = before
    # 2. this package on the same data dir
    app.prepare(slot="app")
    app.inject()
    w2 = app.start(timeout=300)
    if not app.running:
        raise Fail(f"新版没起来：{w2}")
    cur = json.loads(t.call("read", path=app.rel("rt/current.json")) or "{}")
    text = t.ui("text", timeout=15)
    dialogs = t.js("return [...document.querySelectorAll('[role=alertdialog],[role=dialog]')].map(e => (e.innerText||'').slice(0,200))", 10)
    bad = [w for w in ("版本不匹配", "不兼容", "incompatible", "mismatch") if w in (text or "")]
    t.save("api.json", {"before": before, "current.json": cur, "ready": w2, "dialogs": dialogs})
    _h.dom(t)
    frag = t.run.pkg.fragment(t.plat)
    t.note(prev=prev.version, old_kernel=before["status"], current={k: cur.get(k) for k in ("runtimeVersion", "previousRuntimeVersion", "source")},
           dialogs=dialogs, bad_words=bad)
    t.check(not bad, f"页面提示了：{bad}")
    t.check(cur.get("runtimeVersion") == frag.get("bundledRuntimeVersion"), f"没换成内置内核：{cur.get('runtimeVersion')}")
    t.check(bool(cur.get("previousRuntimeVersion")), "current.json 没记录上一个内核版本")
    t.note(summary=f"{prev.version}（内核 {before['status'].get('version')}）→ {t.run.pkg.version}：内核换成 {cur.get('runtimeVersion')}，"
                   f"记录了上一个 {cur.get('previousRuntimeVersion')}，无不兼容提示")


@case("UPG-02", "P0", "升级后数据都在，旧会话能续聊", phase="upgrade", order=71, timeout=900)
def upg02(t):
    before = t.state.get("upg_before")
    if not before or t.app.box != "upg" or not t.app.running:
        t.skip("UPG-01 没有完成")
    app = t.app
    hh = app.hh()
    after_chats = _chats(t, hh)
    after_files = _files(t, hh)
    cfg = (t.api("/api/config", timeout=20).get("json") or {})
    st = _h.status(t)
    backups = t.call("ls", path=f"{hh}/backups") or []
    sessions = (t.api("/api/sessions?limit=50", timeout=20).get("json") or {}).get("sessions") or []
    cron = (t.api("/api/cron/jobs", timeout=20).get("json") or [])
    cron_names = [c.get("name") for c in (cron if isinstance(cron, list) else cron.get("jobs") or [])]
    profiles = t.api("/api/profiles", timeout=20).get("json")
    r = t.call("ws", timeout=400, steps=[
        {"do": "resume", "sid": before["sid"]},
        {"do": "prompt", "text": f"我们之前约定的暗号是什么？不要用工具，只回复暗号本身，后面加上 {before['marker']}-NEW",
         "expect": f"{before['marker']}-NEW", "timeout": 240}])
    follow = (r.get("steps") or [{}])[-1]
    changed_files = {k: [before["files"].get(k), after_files.get(k)] for k in before["files"]
                     if before["files"].get(k) != after_files.get(k)}
    t.save("db.json", {"before": before["chats"], "after": after_chats})
    t.save("fs.txt", _h.j({"before": before["files"], "after": after_files, "backups": backups}))
    t.save("api.json", {"status": {k: st.get(k) for k in ("version", "config_version", "latest_config_version")},
                        "agent.max_turns": (cfg.get("agent") or {}).get("max_turns"), "cron": cron_names,
                        "profiles": profiles, "follow": follow, "sessions": [s.get("id") for s in sessions]})
    t.note(config_version=[before["status"].get("config_version"), st.get("config_version"), st.get("latest_config_version")],
           max_turns=(cfg.get("agent") or {}).get("max_turns"), backups=len(backups), cron=cron_names,
           follow_text=(follow.get("text") or "")[:160], changed_files=changed_files)
    for sid, v in before["chats"].items():
        t.check(after_chats.get(sid, [None])[0] is not None and after_chats[sid][0] >= v[0],
                f"会话 {sid} 消息数从 {v[0]} 变成 {after_chats.get(sid, [None])[0]}")
    t.check(any(s.get("id") == before["sid"] for s in sessions) or before["sid"] in after_chats, "会话列表里找不到旧会话")
    t.check(follow.get("ok") and before["code"] in (follow.get("text") or ""), f"续聊没记住前文暗号 {before['code']}：{(follow.get('text') or '')[:120]}")
    t.check((cfg.get("agent") or {}).get("max_turns") == 77, f"自定义值 agent.max_turns 变成了 {(cfg.get('agent') or {}).get('max_turns')}")
    t.check(not changed_files, f"这些文件被改了或丢了：{list(changed_files)}")
    if before.get("cron") == 200:
        t.check("rdqa-upg-cron" in cron_names, f"定时任务没了：{cron_names}")
    else:
        t.note(cron_note=f"上一版建定时任务接口返回 {before.get('cron')}，这一项没造数据")
    cv = st.get("config_version")
    t.check(cv == st.get("latest_config_version"), f"配置版本 {cv}，没迁移到 {st.get('latest_config_version')}")
    t.check(len(backups) > 0, "迁移配置没有留备份")
    t.note(summary=f"{len(before['chats'])} 个会话消息不变，续聊记得暗号；配置 {before['status'].get('config_version')}→{cv}，"
                   f"自定义值保留，备份 {len(backups)} 个；技能、定时任务、档案、记忆、人格、.env 都在")


def _gw_pids(t) -> list:
    return sorted(p["pid"] for p in t.call("procs") if p["role"] == "gateway")


def _prev_ready(t):
    prev = t.run.prev_pkg
    if prev is None:
        t.skip("没有上一正式版的包")
    if not t.ex.paths().get("prev_zip"):
        t.skip("执行端上没有上一版的包")
    return prev


@case("UPG-03", "P1", "升级前上一版的 IM 网关还在跑：新版停掉它、起自己的，始终只有一个网关，没有端口冲突",
      phase="upgrade", order=72, timeout=1500, regress="旧后端变孤儿占着端口")
def upg03(t):
    from cases.gw import _gw
    prev = _prev_ready(t)
    app = t.app
    app.use_box("upg3")
    app.prepare(zip_path=t.ex.paths()["prev_zip"], slot="app-prev", fresh_rt=True, config=_h.base_config(t),
                env_file=_h.env_webhook())
    w = app.start(wait_page=False, timeout=240)
    if not app.running:
        raise Fail(f"上一版 {prev.version} 没起来：{w}")
    old_gw, old_s = _h.poll(lambda: _gw_pids(t) or None, 60, 2)
    started_by = "auto"
    if not old_gw:
        # 0.9.7 does not auto-start a gateway for the webhook platform. Start one the way its IM onboarding does
        # (`gateway run --replace` from its runtime, detached). Never its /api/gateway/start: on mac the 0.9.x kernel
        # installs a KeepAlive launchd service (~/Library/LaunchAgents/ai.hermes.gateway.plist) for that
        sp = t.call("rt_sessions_gateway", mode="full")
        started_by = f"onboarding-style spawn {sp.get('pid')}"
        old_gw, old_s = _h.poll(lambda: _gw_pids(t) or None, 90, 2)
    old_status = _gw(t)
    q = app.stop()
    time.sleep(8)
    orphan = _gw_pids(t)
    if not orphan:
        t.call("cleanup")
        t.skip(f"上一版 {prev.version} 退出后没有留下网关（起过的网关：{old_gw}，{started_by}），这条要测的情形出不来")
    app.prepare(slot="app")
    app.inject()
    w2 = app.start(timeout=300)
    if not app.running:
        raise Fail(f"新版没起来：{w2}")
    seen, statuses = [], []

    def settled():
        pids = _gw_pids(t)
        seen.append(pids)
        g = _gw(t)
        statuses.append({k: g.get(k) for k in ("running", "webhook", "pid", "state", "mode")} if isinstance(g, dict) else g)
        return g if (g["running"] and g["webhook"] == "connected" and len(pids) == 1 and pids[0] not in orphan) else None
    g, secs = _h.poll(settled, 150, 2)
    # what the new version showed meanwhile (first and last answers), and whether its watchdog acted at all
    t.note(new_status_first=statuses[:1], new_status_last=statuses[-1:],
           watchdog_log=(t.call("read", path=app.rel("rt/logs/gateway-watchdog.log")) or "")[-600:])
    time.sleep(10)
    final = _gw_pids(t)
    log = t.call("read", path=app.hh("logs/gateway.log")) or ""
    conflicts = [ln[-160:] for ln in log.splitlines() if any(k in ln for k in ("Address already in use", "Errno 48", "WinError 10048", "端口被占用"))]
    q2 = app.stop()
    marks = _h.procs_at(t, (3, 60))
    t.save("proc.jsonl", "\n".join(_h.j(x) for x in [{"prev_gateway": old_gw, "prev_status": old_status, "orphan": orphan},
                                                     {"seen": seen, "final": final}, {"quit": q2}, marks]))
    t.save("api.json", _h.j({"new_gateway": g, "conflicts": conflicts}))
    t.state["residue_cleanup_upg03"] = t.call("cleanup")
    most = max((len(x) for x in seen[3:]), default=0)  # the first seconds may still show the old one going away
    left = [(p["pid"], p["role"]) for p in marks["60"]["procs"]]
    t.note(prev=prev.version, prev_gateway=old_gw, prev_started_by=started_by, orphan_after_prev_quit=orphan, takeover_s=secs, new_gateway=g, final=final,
           max_after_6s=most, port_conflicts=conflicts, left_after_quit=left)
    t.check(g is not None, "新版 150 秒内没有换成自己的网关（webhook 没连上，或旧网关还在）")
    t.check(len(final) == 1 and final[0] not in orphan, f"最后的网关进程：{final}（旧的：{orphan}）")
    t.check(most <= 1, f"接管过程中同时出现过 {most} 个网关进程")
    t.check(not conflicts, f"网关日志里有端口冲突：{conflicts[:2]}")
    t.check(not left, f"退出 60 秒后还有进程：{left}")
    t.note(summary=f"上一版 {prev.version} 退出后留下网关 {orphan}；新版启动 {secs}s 内停掉它、换成自己的（PID {final}），"
                   f"webhook connected，没有端口冲突；退出后零残留")


@case("UPG-04", "P1", "升级后首次启动、正在解压内核时强杀 App，再打开：能恢复，内核完整，数据不坏",
      phase="upgrade", order=73, timeout=1500)
def upg04(t):
    prev = _prev_ready(t)
    app = t.app
    app.use_box("upg4")
    app.prepare(zip_path=t.ex.paths()["prev_zip"], slot="app-prev", fresh_rt=True, config=_h.base_config(t))
    w = app.start(wait_page=False, timeout=240)
    if not app.running:
        raise Fail(f"上一版 {prev.version} 没起来：{w}")
    mk = t.marker("U4")
    r = t.call("ws", timeout=400, steps=[{"do": "create"},
                                         {"do": "prompt", "text": f"请只回复这一行，不要使用任何工具：{mk}-OLD", "expect": f"{mk}-OLD", "timeout": 240}])
    app.stop()
    time.sleep(2)
    hh = app.hh()
    before = _chats(t, hh)
    cur0 = json.loads(t.call("read", path=app.rel("rt/current.json")) or "{}")
    app.prepare(slot="app")
    app.inject()
    # launch without waiting, watch for the staging dir the Desktop extracts the bundled kernel into
    t.ex.call("launch", timeout=120, env={})
    app.running = True
    caught = None
    t0 = time.time()
    while time.time() - t0 < 90 and caught is None:
        rows = t.call("ls", path=app.rel("rt/versions"), depth=1) or []
        st = [n for n, _ in rows if n.startswith(".installing-")]
        if st:
            caught = {"staging": st, "at_s": round(time.time() - t0, 2)}
            break
        time.sleep(0.15)
    killed = t.call("kill", role="app") if caught else None
    if not caught:
        app.stop()
        t.flake("90 秒内没看到解压用的临时目录（.installing-*），可能解压太快没抓到")
    time.sleep(3)
    t.call("kill", role="kernel")
    app.running = False
    mid = t.call("ls", path=app.rel("rt/versions"), depth=1) or []
    cur_mid = json.loads(t.call("read", path=app.rel("rt/current.json")) or "{}")
    w2 = app.start(timeout=300)
    ok = app.running
    cur = json.loads(t.call("read", path=app.rel("rt/current.json")) or "{}")
    after_rows = t.call("ls", path=app.rel("rt/versions"), depth=1) or []
    stale = [n for n, _ in after_rows if n.startswith(".installing-")]
    frag = t.run.pkg.fragment(t.plat)
    rv = cur.get("runtimeVersion")
    exe = [n for n, sz in (t.call("ls", path=app.rel(f"rt/versions/{rv}"), depth=2) or [])
           if n.replace("\\", "/").split("/")[-1].startswith("hermes-agent-cn-runtime-") and sz != "d"]
    q = t.marker("U4Q")
    chat = _h.chat(t, f"不要使用任何工具，只回复 {q}-OK", f"{q}-OK", timeout=180) if ok else {}
    after = _chats(t, hh)
    kept = all(after.get(sid) == v for sid, v in before.items())
    app.stop()
    t.save("fs.txt", _h.j({"before_kill": cur0, "caught": caught, "killed": killed, "versions_mid": mid, "current_mid": cur_mid,
                           "versions_after": after_rows, "current_after": cur, "stale_staging": stale}))
    t.save("proc.jsonl", _h.j({"restart": w2}))
    t.note(prev=prev.version, caught=caught, current_mid=cur_mid.get("runtimeVersion"), restarted=ok, runtime=rv,
           bundled=frag.get("bundledRuntimeVersion"), exe=exe[:2], stale_staging=stale, chats_kept=kept, chat=chat.get("ok"))
    t.check(ok, f"强杀后再打开起不来：{w2}")
    t.check(rv == frag.get("bundledRuntimeVersion"), f"再打开后内核是 {rv}，应为内置的 {frag.get('bundledRuntimeVersion')}")
    t.check(exe, f"内核目录 versions/{rv} 里没有可执行文件")
    t.check(kept, "强杀前的会话在 state.db 里变了或丢了")
    t.check(chat.get("ok"), "再打开后聊不了")
    if stale:
        t.note(observation=f"强杀留下的解压临时目录没有清理：{stale}（只占磁盘，不影响使用）")
    t.note(summary=f"第 {caught['at_s']}s 抓到解压（{caught['staging'][0]}）时强杀；再打开内核换成 {rv}，可执行文件在，"
                   f"旧会话没变，能聊" + (f"；临时目录 {len(stale)} 个没清理" if stale else "；临时目录已清理"))
