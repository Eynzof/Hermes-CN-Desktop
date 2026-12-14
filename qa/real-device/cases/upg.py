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
