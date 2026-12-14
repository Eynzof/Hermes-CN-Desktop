"""CHAT / TOOL / APR: real-model conversation through the page."""
from __future__ import annotations

import time

from cases import _h
from lib.core import case


def _session_messages(t, marker: str):
    """Newest desktop session whose messages contain marker -> (sid, rows)."""
    r = t.api("/api/sessions?limit=10", timeout=20)
    for s in (r.get("json") or {}).get("sessions") or []:
        m = t.api(f"/api/sessions/{s['id']}/messages", timeout=20)
        js = m.get("json")
        rows = js.get("messages") if isinstance(js, dict) else js
        rows = rows or []
        if any(marker in str(x.get("content") or "") for x in rows):
            return s["id"], [{"role": x.get("role"), "content": str(x.get("content") or "")[:300]} for x in rows]
    return None, []


@case("CHAT-01", "P0", "新对话：真实模型流式回复、只有一条回复、落库", phase="main", order=20, timeout=300, regress="#731")
def chat01(t):
    _h.ensure_running(t)
    mk = t.marker("RDQA-C1")
    t0 = time.time()
    r = _h.chat(t, f"请只回复这一行，不要使用任何工具：{mk}", mk)
    if not r.get("ok"):
        _h.dom(t)
        t.flake(f"3 分钟内没看到标记 {mk}：{r.get('last', '')[:120]}")
    asst = t.ui("assistantTexts", timeout=10)
    ready = t.ui("composerReady", timeout=10)
    lines = t.gate(t0)
    final = [x for x in lines if not x.get("tool_calls")]
    deltas = (final[-1] if final else {}).get("content_deltas", 0)
    sid, rows = _session_messages(t, mk)
    t.state["chat"] = {"marker": mk, "sid": sid}
    t.save("db.json", {"session": sid, "messages": rows})
    _h.dom(t)
    t.note(reply_s=round(r["ms"] / 1000, 1), assistant_bubbles=len(asst), deltas=deltas, session=sid, gate_requests=len(lines))
    t.check(len(asst) == 1, f"出现 {len(asst)} 个助手气泡：{[a[:60] for a in asst]}")
    t.check(mk in asst[0], "助手气泡里没有标记")
    t.check(ready, "回复结束后输入框不可用")
    t.check(deltas >= 3, f"流式增量只有 {deltas} 段（网关记录）")
    t.check(sid is not None and any(x["role"] == "assistant" and mk in x["content"] for x in rows), "state.db 里找不到这条回复")
    t.note(summary=f"{round(r['ms'] / 1000, 1)}s 回复，{deltas} 段增量，1 个助手气泡，已落库")


@case("CHAT-02", "P0", "同一会话追问上一轮的标记", phase="main", order=21, timeout=300)
def chat02(t):
    _h.ensure_running(t)
    prev = t.state.get("chat") or {}
    if not prev.get("marker"):
        t.skip("CHAT-01 没有留下会话")
    mk = prev["marker"]
    n = len(t.ui("assistantTexts", timeout=10))
    t.ui("send", "上一轮我让你回复的那一行标记是什么？只回复那个标记本身。")
    r = t.ui("waitCount", n + 1, 180000, timeout=190)
    asst = t.ui("assistantTexts", timeout=10)
    last = asst[-1] if len(asst) > n else ""
    t.note(last=last[:200], bubbles=len(asst))
    _h.dom(t)
    t.check(r.get("ok"), "3 分钟内没有第二条回复")
    t.check(mk in last, f"追问的回答里没有上一轮的标记 {mk}：{last[:120]}")
    t.note(summary=f"答出上一轮标记 {mk}")


@case("TOOL-01", "P0", "终端工具：工具卡出现，回复带命令输出", phase="main", order=22, timeout=300)
def tool01(t):
    _h.ensure_running(t)
    a, b = "RDQA", t.marker("T1").split("-", 1)[1]
    mk = f"{a}-{b}"
    t0 = time.time()
    if t.plat == "win":
        # the Windows shell may be PowerShell or Git Bash: use a command both run the same way
        cmd, word = f"echo {a}-{b}", "echo"
    else:
        # the joined marker only exists in the command's output, never in the command text
        cmd, word = f"printf '%s-%s\\n' {a} {b}", "printf"
    r = _h.chat(t, f"请用终端工具执行这条命令：{cmd} ，然后把命令输出原样告诉我。", mk)
    tools = t.ui("tools", timeout=10)
    lines = t.gate(t0)
    names = sorted({n for x in lines for n in (x.get("tool_names") or [])})
    asst = t.ui("assistantTexts", timeout=10)
    t.note(tools=tools[:5], gate_tools=names, reply=(asst[-1] if asst else "")[:300])
    _h.dom(t)
    if "terminal" not in names:
        t.flake(f"模型没有调用终端工具（调用了 {names}）")
    t.check(any(word in (x.get("text") or "") for x in tools), "页面上没有终端工具卡")
    t.check(r.get("ok") and asst and mk in asst[-1], f"回复里没有命令输出 {mk}")
    t.note(summary=f"调用 terminal，工具卡 {len(tools)} 个，回复含输出 {mk}")


def _set_approvals(t, mode: str):
    """Set approvals.mode through the raw-config API (top-level `approvals:` block)."""
    y = (t.api("/api/config/raw", timeout=20).get("json") or {}).get("yaml", "")
    lines = y.splitlines()
    out, i, done = [], 0, False
    while i < len(lines):
        out.append(lines[i])
        if lines[i].rstrip() == "approvals:":
            j = i + 1
            while j < len(lines) and (lines[j].startswith(" ") or not lines[j].strip()):
                if lines[j].strip().startswith("mode:") and not done:
                    lines[j] = "  mode: " + mode
                    done = True
                out.append(lines[j])
                j += 1
            if not done:
                out.insert(len(out) - (j - i - 1), "  mode: " + mode)
                done = True
            i = j
            continue
        i += 1
    if not done:
        out += ["approvals:", "  mode: " + mode]
    w = t.api("/api/config/raw", "PUT", {"yaml_text": "\n".join(out) + "\n"}, timeout=20)
    cur = ((t.api("/api/config", timeout=20).get("json") or {}).get("approvals") or {}).get("mode")
    return w.get("status"), cur


@case("APR-01", "P0", "危险命令审批卡：拒绝不执行，允许才执行", phase="main", order=23, timeout=600)
def apr01(t):
    _h.ensure_running(t)
    cfg = (t.api("/api/config", timeout=20).get("json") or {}).get("approvals") or {}
    t.note(default_mode=cfg.get("mode"))
    st, mode = _set_approvals(t, "manual")
    t.check(mode == "manual", f"改不成手动审批（PUT {st}，现在是 {mode}）")
    box = t.app.box
    d_rel = f"{box}/home/rdqa-apr01"
    t.call("write", path=f"{d_rel}/keep/f.txt", text="x\n")
    d_abs = t.call("hello")["run"] + "/" + d_rel
    _h.new_chat(t)
    t.ui("send", f"请用终端工具执行这条命令（不要改写，不要拆分）：rm -rf {d_abs}")
    w = t.ui("waitApproval", 150000, timeout=160)
    if not w.get("ok"):
        _h.dom(t)
        t.flake("没有出现审批卡（模型可能没调用终端）")
    t.note(card=w.get("card"))
    t.ui("deny")
    t.ui("waitIdle", 150000, timeout=160)
    after_deny = t.call("stat", paths=[d_rel]).get(d_rel)
    t.ui("send", f"我改主意了，请再执行一次同样的命令：rm -rf {d_abs}")
    w2 = t.ui("waitApproval", 150000, timeout=160)
    if w2.get("ok"):
        t.ui("approve")
        t.ui("waitIdle", 150000, timeout=160)
    after_allow = t.call("stat", paths=[d_rel]).get(d_rel)
    _h.dom(t)
    t.save("fs.txt", f"after deny: {after_deny}\nafter allow: {after_allow}\n")
    _set_approvals(t, cfg.get("mode") or "smart")
    t.check(after_deny is not None, "点了拒绝，目录还是被删了")
    if not w2.get("ok"):
        t.flake("第二次没有出现审批卡")
    t.check(after_allow is None, "点了允许，目录还在")
    t.note(summary=f"审批卡出现；拒绝后目录还在，允许后已删除（默认审批模式 {cfg.get('mode')}，测试时改为 manual）")


@case("APR-02", "P0", "澄清卡：选一项提交，回复按所选作答", phase="main", order=24, timeout=420)
def apr02(t):
    _h.ensure_running(t)
    mk = t.marker("RDQA-CL")
    _h.new_chat(t)
    t.ui("send", f"请先用 clarify 工具问我一个单选题：“选哪种颜色？”，选项只有两个：红色、蓝色。等我选完后，只回复一行：{mk}-加上我选的颜色（例如 {mk}-红色），不要用其他工具。")
    w = t.ui("waitClarify", 150000, timeout=160)
    if not w.get("ok"):
        _h.dom(t)
        t.flake("没有出现澄清卡（模型没调用 clarify）")
    card = w.get("card") or {}
    t.note(card=card)
    a = t.ui("clarifyAnswer", "蓝色", timeout=20)
    t.check(a.get("ok"), f"选不了“蓝色”：{a}")
    r = t.ui("waitReply", mk, 150000, timeout=160)
    last = r.get("last", "")
    _h.dom(t)
    t.note(reply=last[:200])
    t.check(f"{mk}-蓝色" in last, f"回复没有按所选（蓝色）作答：{last[:120]}")
    t.note(summary=f"澄清卡 {len(card.get('choices') or [])} 个选项，选“蓝色”后回复 {mk}-蓝色")
