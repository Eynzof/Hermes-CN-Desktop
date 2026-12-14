"""CHAT-03..10 (P1): long sessions, interrupting a streaming reply, reasoning display, history management.

Session ids: a new chat lives at #/tasks/<live handle>; the API and the sidebar use the persistent id
(20261214_031411_bcba12). Each case starts its first message with its marker so the session can be found
by title in /api/sessions and in the sidebar.
"""
from __future__ import annotations

import re
import time

from cases import _h
from lib.core import Fail, case

LONG = "{mk} 请写一篇约{n}字的文章介绍{topic}，分成六个小节，每节都要展开写，不要用工具，最后单独一行写 {mk}-END"


def _sid(t, mk, timeout=20):
    """Persistent id of the session whose title starts with marker mk."""
    def find():
        j = t.api("/api/sessions?limit=100", timeout=20).get("json") or {}
        for s in j.get("sessions", []):
            if mk in (s.get("title") or "") or mk in (s.get("preview") or ""):
                return s["id"]
        return None
    sid, _ = _h.poll(find, timeout, 1)
    if not sid:
        raise Fail(f"接口的会话列表里找不到 {mk}")
    return sid


def _stored(t, sid):
    """(role, content) of the stored user/assistant messages of a session, in order."""
    r = t.api(f"/api/sessions/{sid}/messages", timeout=30)
    j = r.get("json") or {}
    msgs = j.get("messages", j) if isinstance(j, dict) else j
    return [(m.get("role"), m.get("content") or "") for m in msgs or [] if m.get("role") in ("user", "assistant")]


def _last_body(t):
    return (t.ui("assistantBodies", timeout=10) or [""])[-1]


def _start_long(t, topic, mk, n=3000):
    """New chat with a long answer; returns once some text has streamed (or the reply already ended)."""
    _h.new_chat(t)
    s = t.ui("send", LONG.format(n=n, topic=topic, mk=mk))
    if not s.get("ok"):
        raise Fail(f"send failed: {s}")
    if not t.ui("waitBusy", 20000, timeout=30).get("ok"):
        raise Fail("回复没有开始（页面没有进入回复中状态）")
    # the answer text is only split into its own element at the end, so measure the whole bubble while streaming
    _h.poll(lambda: len((t.ui("assistantTexts", timeout=10) or [""])[-1]) > 150 or not t.ui("busy", timeout=10), 60, 0.2)


def _still_busy(t, what):
    if not t.ui("busy", timeout=10):
        pg = t.call("page")
        t.flake(f"回复在{what}之前就结束了，没测到输出中的情况（页面 {pg.get('vis') or '?'}，"
                f"隐藏 {pg.get('hidden_s', 0)}s）")


def _back_after_reload(t, mk):
    t.ui("reload", timeout=10)
    time.sleep(3)
    if not t.ui("assistantTexts", timeout=20):
        t.ui("openSession", mk, timeout=15)


@case("CHAT-03", "P1", "连续 10 轮长短混合，每轮一条回复、顺序正确、不重复、全部落库", phase="main", order=25, timeout=900)
def chat03(t):
    _h.ensure_running(t)
    base = t.marker("C3")
    _h.new_chat(t)
    for i in range(1, 11):
        mk = f"{base}-R{i:02d}"
        head = f"{base} " if i == 1 else ""
        if i % 3 == 0:
            text = f"{head}第 {i} 轮：用大约 150 字介绍一种常见的水果，不要用工具，最后单独一行写 {mk}"
        else:
            text = f"{head}第 {i} 轮：不要用工具，只回复 {mk}"
        s = t.ui("send", text)
        if not s.get("ok"):
            raise Fail(f"第 {i} 轮发送失败：{s}")
        r = t.ui("waitCount", i, 180000, timeout=190)
        if not r.get("ok"):
            raise Fail(f"第 {i} 轮没有等到第 {i} 条回复：{r}")
    bodies = t.ui("assistantBodies", timeout=10)
    users = t.ui("userTexts", timeout=10)
    stored = _stored(t, _sid(t, base))
    t.save("rounds.json", _h.j({"bodies": bodies, "users": users, "stored": stored}))
    _h.dom(t)
    t.check(len(bodies) == 10 and len(users) == 10, f"页面上用户 {len(users)} 条、回复 {len(bodies)} 条，应为 10/10")
    order = [sorted({int(x) for x in re.findall(rf"{base}-R(\d\d)", b)}) for b in bodies]
    t.check(order == [[k] for k in range(1, 11)], f"回复和轮次对不上：{order}")
    roles = [r for r, _ in stored]
    t.check(roles.count("user") == 10, f"落库 user {roles.count('user')} 条，应为 10")
    t.check(all(any(f"{base}-R{k:02d}" in c for r, c in stored if r == "assistant") for k in range(1, 11)),
            "有的回复没有落库")
    t.note(summary="10 轮每轮一条回复，顺序正确，10 问 10 答都已落库")


@case("CHAT-04", "P1", "长回复输出中刷新页面：继续或正确收尾，不卡在回复中", phase="main", order=26, timeout=600)
def chat04(t):
    _h.ensure_running(t)
    mk = t.marker("C4")
    end = f"{mk}-END"
    _start_long(t, "长江", mk)
    before = len(_last_body(t))
    _still_busy(t, "刷新")
    _back_after_reload(t, mk)
    idle = t.ui("waitIdle", 300000, timeout=310)
    body = _last_body(t)
    stored = _stored(t, _sid(t, mk))
    last = next((c for r, c in reversed(stored) if r == "assistant"), "")
    t.save("reply.txt", body)
    _h.dom(t)
    t.note(streamed_before_reload=before, final_len=len(body), stored_len=len(last))
    t.check(idle.get("ok"), "刷新后一直显示回复中")
    t.check(end in last, "落库的回复不完整（没有结尾标记）")
    t.check(end in body, "刷新后页面上的回复不完整（没有结尾标记）")
    t.note(summary=f"刷新前已输出 {before} 字，刷新后收尾，页面和落库都完整（{len(last)} 字）")


@case("CHAT-06", "P1", "输出中点停止：立即停止，之后能继续发送", phase="main", order=27, timeout=600)
def chat06(t):
    _h.ensure_running(t)
    mk = t.marker("C6")
    _start_long(t, "黄河", mk)
    _still_busy(t, "点停止")
    t.check(t.ui("stop", timeout=10), "没有停止按钮")
    idle, secs = _h.poll(lambda: not t.ui("busy", timeout=10), 15, 0.3)
    a = len(_last_body(t))
    time.sleep(4)
    b = len(_last_body(t))
    t.note(stop_s=secs, len_after_stop=a, len_4s_later=b)
    t.check(idle, "点停止 15 秒后还在回复中")
    t.check(b <= a + 20, f"停止后内容还在增长（{a} → {b}）")
    t.check(f"{mk}-END" not in _last_body(t), "停止后仍然输出到了结尾")
    mk2 = t.marker("C6B")
    r = _h.chat(t, f"不要用工具，只回复 {mk2}", mk2, new=False)
    t.check(r.get("ok"), "停止后再发送，没有得到回复")
    t.note(summary=f"停止用时 {secs}s，之后内容不再增长；继续发送正常")


@case("CHAT-07", "P1", "输出中补充一句、再排队一句，然后刷新：补充送达，排队的自动发出并得到回复",
      phase="main", order=28, timeout=900, regress="排队消息刷新后丢失")
def chat07(t):
    _h.ensure_running(t)
    mk, steer, q = t.marker("C7"), t.marker("C7S"), t.marker("C7Q")
    _start_long(t, "珠江", mk)
    _still_busy(t, "补充")
    s1 = t.ui("send", f"补充：在文章最后再单独加一行 {steer}", "steer")
    time.sleep(1)
    s2 = t.ui("send", f"不要用工具，只回复 {q}-OK", "queue")
    time.sleep(1)
    queued = "排队" in (t.ui("text", timeout=10) or "")
    _still_busy(t, "刷新")
    _back_after_reload(t, mk)
    r = t.ui("waitReply", f"{q}-OK", 300000, timeout=310)
    stored = _stored(t, _sid(t, mk))
    t.save("stored.json", _h.j(stored))
    _h.dom(t)
    t.note(steer_via=s1.get("via"), queue_via=s2.get("via"), queued_shown=queued)
    t.check(s1.get("ok") and s2.get("ok"), f"补充或排队没有发出去：{s1} {s2}")
    t.check(any(steer in c for _, c in stored), "补充的那句没有送达（落库里找不到）")
    t.check(r.get("ok"), "刷新后排队的消息没有自动发出或没有得到回复")
    t.check(any(f"{q}-OK" in c for role, c in stored if role == "assistant"), "排队那句的回复没有落库")
    first = next((c for role, c in stored if role == "assistant" and f"{mk}-END" in c), "")
    t.note(steer_followed=bool(first) and steer in first)
    t.note(summary="补充送达；排队的消息在刷新后自动发出并得到回复")


@case("CHAT-08", "P1", "输出中切到另一个会话再切回：两个会话内容正确，不串、不卡", phase="main", order=29, timeout=600)
def chat08(t):
    _h.ensure_running(t)
    ma, mb = t.marker("C8A"), t.marker("C8B")
    r = _h.chat(t, f"{ma} 不要用工具，只回复 {ma}-OK", f"{ma}-OK")
    if not r.get("ok"):
        raise Fail("会话 A 没有回复")
    a_before = t.ui("assistantBodies", timeout=10)
    _start_long(t, "澜沧江", mb)
    _still_busy(t, "切换会话")
    t.check(t.ui("openSession", ma, timeout=15), "侧栏里找不到会话 A")
    time.sleep(4)
    a_during = t.ui("assistantBodies", timeout=10)
    t.check(t.ui("openSession", mb, timeout=15), "侧栏里找不到会话 B")
    done = t.ui("waitReply", f"{mb}-END", 300000, timeout=310)
    b_final = t.ui("assistantBodies", timeout=10)
    t.ui("openSession", ma, timeout=15)
    time.sleep(1.5)
    a_after = t.ui("assistantBodies", timeout=10)
    t.save("bodies.json", _h.j({"a_before": a_before, "a_during": a_during, "a_after": a_after, "b_final": b_final}))
    t.check(a_during == a_before and a_after == a_before, "会话 A 的内容变了")
    t.check(not any(mb in x for x in a_after + a_during), "会话 B 的内容串到了会话 A")
    t.check(done.get("ok") and b_final and f"{mb}-END" in b_final[-1], "会话 B 没有完整收尾")
    t.check(len(b_final) == 1, f"会话 B 有 {len(b_final)} 条回复")
    t.note(summary="切走再切回，A 不变、B 完整收尾，没有串")


@case("CHAT-09", "P1", "推理内容显示为可折叠的推理块，正文里没有推理内容", phase="main", order=30, timeout=300)
def chat09(t):
    _h.ensure_running(t)
    t.ui("go", "/common", timeout=15)
    on = t.ui("settingRadio", "显示推理过程", "显示", timeout=15)
    if not on.get("ok"):
        raise Fail(f"设置页找不到“显示推理过程”：{on}")
    try:
        mk = t.marker("C9")
        t0 = time.time()
        r = _h.chat(t, f"一个农夫有 17 只羊，除了 9 只以外都死了，还剩几只？先想一想，不要用工具，最后一行写 {mk}", mk)
        lines = t.gate(t0)
        blocks = t.ui("reasoningBlocks", timeout=10)
        opened = t.ui("toggleReasoning", timeout=10)
        blocks2 = t.ui("reasoningBlocks", timeout=10)
        body = _last_body(t)
        t.save("reasoning.json", _h.j({"gate_reasoning": [x.get("reasoning") for x in lines], "closed": blocks, "open": blocks2, "body": body}))
        if not any(x.get("reasoning") for x in lines):
            t.skip("这一轮模型没有返回推理内容")
        t.check(r.get("ok"), "没有回复")
        t.check(bool(blocks) and not blocks[-1]["open"], f"没有默认折叠的推理块：{blocks}")
        t.check(opened and blocks2 and blocks2[-1]["body"], "展开后推理块没有内容")
        rb = blocks2[-1]["body"].strip()
        t.check(rb[:40] not in body, "推理内容出现在正文里")
        t.note(summary=f"推理块默认折叠，展开后有内容（{len(rb)} 字），正文里没有推理内容")
    finally:
        t.ui("go", "/common", timeout=15)
        t.ui("settingRadio", "显示推理过程", "隐藏", timeout=15)


@case("CHAT-10", "P1", "对话历史：搜索、重命名、删除，刷新后保持", phase="main", order=31, timeout=300)
def chat10(t):
    _h.ensure_running(t)
    mk = t.marker("C10")
    r = _h.chat(t, f"{mk} 不要用工具，只回复 {mk}-OK", f"{mk}-OK")
    if not r.get("ok"):
        raise Fail("没有回复")
    sid = _sid(t, mk)
    t.ui("go", "/history", timeout=15)
    t.ui("search", mk, "搜索标题", timeout=15)
    found, _ = _h.poll(lambda: [x for x in t.ui("convRows", timeout=10) if mk in x["text"]], 15, 0.5)
    rows = t.ui("convRows", timeout=10)
    t.check(bool(found) and len(rows) == 1, f"按标记搜索应只剩 1 条，实际 {len(rows)} 条")
    new = f"RDQA 重命名 {mk[-6:]}"
    a = t.ui("convAction", mk, "重命名", timeout=15)
    t.check(a.get("ok"), f"打不开重命名：{a}")
    t.check(t.ui("dialogFill", new, timeout=10), "重命名对话框里没有输入框")
    t.check(t.ui("dialogClick", "^保存$", timeout=10), "重命名对话框没有可用的保存按钮")
    title, _ = _h.poll(lambda: (t.api(f"/api/sessions/{sid}", timeout=20).get("json") or {}).get("title") == new, 15, 1)
    t.ui("reload", timeout=10)
    time.sleep(3)
    t.ui("go", "/history", timeout=15)
    t.ui("search", new, "搜索标题", timeout=15)
    kept, _ = _h.poll(lambda: [x for x in t.ui("convRows", timeout=10) if new in x["text"]], 15, 0.5)
    t.check(bool(title), "重命名没有写进会话")
    t.check(bool(kept), "刷新后列表里找不到新标题")
    d = t.ui("convAction", new, "删除", timeout=15)
    t.check(d.get("ok"), f"打不开删除：{d}")
    t.check(t.ui("dialogClick", "确认删除", timeout=10), "删除确认框没有“确认删除”")
    gone, _ = _h.poll(lambda: t.api(f"/api/sessions/{sid}", timeout=20).get("status") == 404, 15, 1)
    t.ui("search", "", "搜索标题", timeout=15)
    _h.dom(t)
    if not gone:
        # say why: repeat the request the page makes (a bare DELETE) and quote the backend's answer
        r = t.ui("api", f"/api/sessions/{sid}", "DELETE", timeout=20) or {}
        detail = (r.get("json") or {}).get("detail") if isinstance(r.get("json"), dict) else r.get("json")
        t.note(bare_delete={"status": r.get("status"), "detail": str(detail)[:300]})
        t.check(False, f"点“确认删除”后会话还在，页面没有报错；同样的 DELETE 请求返回 {r.get('status')}：{str(detail)[:160]}")
    t.note(summary="搜索只剩 1 条；重命名写入并在刷新后保持；删除后接口里查不到这个会话")



@case("CHAT-05", "P1", "输出过程中把窗口收起（mac 用隐藏代替关窗），过一会儿再打开：内容不丢，会话可继续",
      plat="mac", phase="main", order=36, timeout=600)
def chat05(t):
    # Page JS may not close the window (core:default has no window:allow-close) and we do no GUI scripting, so on
    # mac the app is hidden by pid (Cmd+H): the window goes away and the page turns hidden, as after closing it.
    if t.ex.name != "a7":
        t.skip("再显示窗口会抢焦点，只在 A7 上跑")
    _h.ensure_running(t)
    mk = t.marker("C5")
    _start_long(t, "洞庭湖", mk, 2500)
    h = t.call("hide")
    if not h.get("ok"):
        t.skip("这台机器不允许隐藏再显示窗口")
    sid = _sid(t, mk)
    time.sleep(20)          # no page calls while hidden: they would wake (show) the window
    shown = t.call("reveal")
    t.ui("waitIdle", 240000, timeout=250)
    time.sleep(2)
    stored = _stored(t, sid)
    last = next((c for r, c in reversed(stored) if r == "assistant"), "")
    body = _last_body(t)
    q = t.marker("C5Q")
    r2 = _h.chat(t, f"不要使用任何工具，只回复 {q}-OK", f"{q}-OK", timeout=120, new=False)
    _h.dom(t)
    t.note(hidden=h, shown=shown, stored_len=len(last), page_len=len(body), followup=r2.get("ok"))
    t.check(f"{mk}-END" in last, f"收起期间的回复没有写完（落库 {len(last)} 字，没有结尾标记）")
    t.check(f"{mk}-END" in body, "重新打开后页面上的回复不完整")
    t.check(r2.get("ok"), "重新打开后不能继续对话")
    t.note(summary=f"收起 20 秒期间回复继续写完（{len(last)} 字），重新打开后页面完整，能继续对话")
