"""MCP-01/02, SKL-01/02 (P1): extension surfaces driven through their pages, verified through the API and the model."""
from __future__ import annotations

import hashlib
import re
import time

from cases import _h
from lib.core import Fail, case
from lib.execs import CODE

FIXTURES = CODE / "fixtures"


def _runtime_exe(t) -> str:
    """Absolute path of the bundled kernel executable in the current box."""
    base = t.app.rel("rt/versions")
    # mac: rt/versions/<version>/hermes-agent-cn-runtime-<plat>/hermes-agent-cn-runtime-<plat>
    # win: rt/versions/<version>/hermes-agent-cn-runtime-<plat>.exe (unpacked flat)
    for name, size in t.call("ls", path=base, depth=3) or []:
        parts = name.replace("\\", "/").split("/")
        if len(parts) in (2, 3) and size != "d" and parts[-1].startswith("hermes-agent-cn-runtime") \
                and (parts[-1].endswith(".exe") if t.plat == "win" else len(parts) == 3):
            return _h.abs_path(t, f"{base}/{'/'.join(parts)}")
    raise Fail("box 里找不到内置内核可执行文件")


def _servers(t) -> dict:
    j = t.api("/api/mcp/servers", timeout=20).get("json") or {}
    rows = j.get("servers", j) if isinstance(j, dict) else j
    return {s.get("name"): s for s in rows or []}


def _echo_answer(text: str) -> str:
    return "ECHO-" + text + "-" + hashlib.sha256(text.encode()).hexdigest()[:10]


@case("MCP-01", "P1", "MCP 页添加本地 stdio 服务（内置内核跑 echo）：测试连接、agent 调到工具、停用后不可用、删除干净",
      phase="main", order=50, timeout=900)
def mcp01(t):
    _h.ensure_running(t)
    name = "rdqa_echo_" + t.marker("M").split("-")[1].lower()
    rel = t.app.rel("home/rdqa-mcp/mcp_echo.py")
    t.call("write", path=rel, text=(FIXTURES / "mcp_echo.py").read_text(encoding="utf-8"))
    script, exe = _h.abs_path(t, rel), _runtime_exe(t)
    t.ui("go", "/mcp", timeout=15)
    t.check(t.ui("click", "^添加服务", timeout=10), "MCP 页没有“添加服务”")
    t.check(t.ui("selectBy", "传输方式", "stdio", timeout=10), "选不了 stdio 传输方式")
    t.check(t.ui("fillBy", "filesystem", name, timeout=10), "找不到名称输入框")
    t.check(t.ui("fillBy", "^npx", exe, timeout=10), "找不到命令输入框")
    t.check(t.ui("fillBy", "modelcontextprotocol", f"__run-script {script}", timeout=10), "找不到参数输入框")
    t.check(t.ui("dialogClick", "^添加$", timeout=10), "添加按钮不可用")
    added, _ = _h.poll(lambda: _servers(t).get(name), 20, 1)
    t.check(bool(added) and added.get("enabled"), f"接口里没有新加的服务 {name}")
    test = t.api(f"/api/mcp/servers/{name}/test", "POST", {}, timeout=90).get("json") or {}
    tools = [x.get("name") for x in test.get("tools") or []]
    t.note(test_ok=test.get("ok"), tools=tools)
    t.check(test.get("ok") and "echo" in tools, f"测试连接失败：{test.get('error')}")

    mk = t.marker("MX")
    want = _echo_answer(mk)
    _h.new_chat(t)
    t.ui("send", f"请调用 {name} 这个 MCP 服务的 echo 工具，参数 text 填 {mk}，然后把工具的返回原样告诉我。")
    r = _h.drive(t, want, 240)
    _h.dom(t, "dom-call.txt")
    if not r.get("ok"):
        t.flake(f"回复里没有 echo 工具的返回 {want}")

    # disable from the page card, then the tool must no longer answer
    t.ui("go", "/mcp", timeout=15)
    off = t.ui("click", "^停用", timeout=10)
    gone_on, _ = _h.poll(lambda: _servers(t).get(name, {}).get("enabled") is False, 20, 1)
    mk2 = t.marker("MY")
    _h.new_chat(t)
    t.ui("send", f"请调用 {name} 这个 MCP 服务的 echo 工具，参数 text 填 {mk2}，把工具的返回原样告诉我；调不到就直接说调不到。")
    t.ui("waitIdle", 180000, timeout=190)
    after = (t.ui("assistantTexts", timeout=10) or [""])[-1]
    _h.dom(t, "dom-disabled.txt")
    t.check(off and gone_on, "点“停用”后接口里仍是启用")
    t.check(_echo_answer(mk2) not in after, "停用后 agent 仍然调到了 echo 工具")

    # delete from the page card
    t.ui("go", "/mcp", timeout=15)
    t.check(t.ui("click", "删除", timeout=10), "MCP 卡片上没有删除按钮")
    t.ui("dialogClick", "删除", timeout=10)
    deleted, _ = _h.poll(lambda: name not in _servers(t), 20, 1)
    cfg = t.call("read", path=t.app.hh("config.yaml")) or ""
    _h.dom(t)
    t.check(deleted, "删除后接口里还有这个服务")
    t.check(name not in cfg, "删除后 config.yaml 里还留着这个服务")
    t.note(summary=f"页面添加 stdio 服务，测试连接看到 echo；agent 调用返回校验值；停用后调不到；删除后接口和配置都干净")


@case("MCP-02", "P1", "MCP 页只有“添加服务”，没有“服务目录”；目录接口为空", phase="main", order=51, timeout=120)
def mcp02(t):
    _h.ensure_running(t)
    t.ui("go", "/mcp", timeout=15)
    time.sleep(1)
    text = t.ui("text", timeout=10) or ""
    cat = t.api("/api/mcp/catalog", timeout=20)
    j = cat.get("json")
    items = (j.get("entries") or j.get("servers") or j.get("items") or []) if isinstance(j, dict) else (j or [])
    t.save("api.json", _h.j({"catalog_status": cat.get("status"), "catalog": j}))
    _h.dom(t)
    t.note(catalog_status=cat.get("status"), catalog_items=len(items))
    t.check("添加服务" in text, "MCP 页没有“添加服务”")
    t.check("服务目录" not in text, "MCP 页还有“服务目录”")
    t.check(cat.get("status") in (200, 404, 410) and not items, f"目录接口不为空：{cat.get('status')} {len(items)} 项")
    t.note(summary=f"只有“添加服务”；目录接口 {cat.get('status')}、0 项（升级后旧服务保留由 UPG 用例看）")


def _skills(t) -> list:
    j = t.api("/api/skills", timeout=20).get("json")
    return (j.get("skills", []) if isinstance(j, dict) else j) or []


def _ask_and_watch(t, needle: str, mk: str) -> bool | None:
    """New chat, one short turn; whether the needle was in the model request."""
    t0 = time.time()
    r = _h.chat(t, f"不要用工具，只回复 {mk}", mk, timeout=120)
    if not r.get("ok"):
        return None
    hits = [x.get("watch", {}).get(needle) for x in t.gate(t0) if "watch" in x]
    return any(hits) if hits else None


@case("SKL-01", "P1", "技能页：数量、搜索、停用、启用；停用后 agent 不再加载它，启用后恢复", phase="main", order=52, timeout=600)
def skl01(t):
    _h.ensure_running(t)
    exp = t.expect.get("skills") or {}
    rows = _skills(t)
    builtin = [s for s in rows if s.get("origin") == "builtin"]
    want = (exp.get("builtin_count") or {}).get(t.plat)
    t.ui("go", "/skills", timeout=15)
    time.sleep(1.5)
    page = t.ui("text", timeout=10) or ""
    shown = next((int(x) for x in re.findall(r"全部\s*(\d+)", page)), None)
    t.save("api.json", _h.j([{k: s.get(k) for k in ("name", "category", "origin", "enabled")} for s in rows]))
    t.note(builtin=len(builtin), page_all=shown, expected=want)
    t.check(shown == len(builtin), f"页面“全部”显示 {shown}，接口内置技能 {len(builtin)}")
    if want is not None:
        t.check(len(builtin) == want, f"内置技能 {len(builtin)} 个，期望 {want}")
    name = exp.get("toggle_probe") or builtin[0]["name"]
    sk = next((s for s in rows if s.get("name") == name), None)
    t.check(sk is not None and sk.get("enabled"), f"找不到已启用的技能 {name}")
    needle = (sk.get("description") or name)[:60]
    t.watch([needle])
    t.check(t.ui("search", name, "搜索技能", timeout=15), "技能页没有搜索框")
    hit = t.ui("text", timeout=10) or ""
    t.check(name in hit, f"搜索 {name} 后列表里没有它")
    before = _ask_and_watch(t, needle, t.marker("S1A"))
    try:
        t.ui("go", "/skills", timeout=15)
        t.ui("search", name, "搜索技能", timeout=15)
        off = t.ui("rowButton", "[class*=skillRow]", name, 'button[aria-label="停用"]', timeout=10)
        t.check(off.get("ok"), f"点不了 {name} 的停用：{off}")
        dis, _ = _h.poll(lambda: next((s for s in _skills(t) if s.get("name") == name), {}).get("enabled") is False, 15, 1)
        t.check(dis, "点停用后接口里仍是启用")
        during = _ask_and_watch(t, needle, t.marker("S1B"))
    finally:
        t.ui("go", "/skills", timeout=15)
        t.ui("search", name, "搜索技能", timeout=15)
        t.ui("rowButton", "[class*=skillRow]", name, 'button[aria-label="启用"]', timeout=10)
    en, _ = _h.poll(lambda: next((s for s in _skills(t) if s.get("name") == name), {}).get("enabled") is True, 15, 1)
    after = _ask_and_watch(t, needle, t.marker("S1C"))
    t.ui("search", "", "搜索技能", timeout=15)
    _h.dom(t)
    t.note(loaded_before=before, loaded_disabled=during, loaded_after=after)
    t.check(before is True, "停用前请求里就没有这个技能（无法判断）")
    t.check(during is False, "停用后 agent 的请求里仍有这个技能")
    t.check(en and after is True, "重新启用后 agent 的请求里没有这个技能")
    t.note(summary=f"内置技能 {len(builtin)} 个、页面一致；搜索命中；停用 {name} 后请求里没有它，启用后恢复")


@case("SKL-02", "P1", "让 agent 新建一个技能，新开会话按技能说明行事", phase="main", order=53, timeout=600)
def skl02(t):
    _h.ensure_running(t)
    mk = t.marker("S2")
    name = f"rdqa-{mk.split('-')[1].lower()}"
    _h.new_chat(t)
    t.ui("send", f"请用管理技能的工具新建一个技能，名字叫 {name}，描述写“RDQA 测试口令技能”。技能正文只写一条规则："
                 f"当用户说“{name} 口令”时，只回复 {mk}-SKILL，不要回复别的。建好后单独一行写 {mk}-MADE。")
    r = _h.drive(t, f"{mk}-MADE", 300)
    made, _ = _h.poll(lambda: next((s for s in _skills(t) if s.get("name") == name), None), 20, 1)
    t.ui("go", "/skills", timeout=15)
    t.ui("click", "^我的技能", timeout=10)
    time.sleep(1)
    page = t.ui("text", timeout=10) or ""
    q = _h.chat(t, f"{name} 口令", f"{mk}-SKILL", timeout=180)
    _h.dom(t)
    t.note(made=bool(made), origin=(made or {}).get("origin"), listed=name in page, acted=r.get("acted"))
    if not made:
        t.flake("agent 没有建出这个技能")
    t.check(name in page, "“我的技能”里看不到新技能")
    t.check(q.get("ok"), "新会话没有按技能说明回复")
    t.note(summary=f"agent 建好技能 {name}（{(made or {}).get('origin')}）；技能页可见；新会话按技能回复")


@case("MEM-02", "P1", "记忆页：内置记忆显示已存条目；外置记忆只给出这个内核能跑的后端（OpenViking；Hindsight 隐藏）",
      phase="main", order=54, timeout=180)
def mem02(t):
    _h.ensure_running(t)
    api = t.api("/api/memory", timeout=20)
    j = api.get("json") or {}
    t.ui("go", "/memory", timeout=15)
    time.sleep(1.5)
    builtin = t.ui("text", timeout=10) or ""
    t.ui("go", "/memconfig", timeout=15)
    time.sleep(1.5)
    ext = t.ui("text", timeout=10) or ""
    t.save("api.json", _h.j(j))
    _h.dom(t)
    code = t.state.get("mem_code")
    names = [p.get("name") if isinstance(p, dict) else p for p in (j.get("providers") or [])]
    t.note(api_status=api.get("status"), api_providers=names, active=j.get("active"), mem_code=code)
    t.check(api.get("status") == 200, f"/api/memory -> {api.get('status')}")
    t.check("内置记忆" in builtin, "记忆页没有内置记忆")
    if code:
        t.check(code in builtin, f"内置记忆页上看不到 MEM-01 存的代号 {code}")
    t.check("OpenViking" in ext, "外置记忆页没有 OpenViking")
    t.check("Hindsight" not in ext, "外置记忆页还在显示 Hindsight（这个内核跑不了它）")
    t.note(summary=f"内置记忆页正常{'，能看到 MEM-01 的代号' if code else ''}；外置记忆只有 OpenViking；接口列出 {len(names)} 个后端")
