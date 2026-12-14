"""MOD-02/03/04 (P1): switching model configs inside a chat, reasoning effort, an unavailable model.

The gate serves aliases on the same Strata model: rdqa-strata (the box default), rdqa-strata-2 (a second config),
rdqa-broken (always 503) and rdqa-missing (listed, but chat answers 404 model_not_found). The composer's model picker
lists them from the provider's /v1/models.
Which config served a message is read from the gate log (model + reasoning_effort per request)."""
from __future__ import annotations

import json
import re
import time

from cases import _h
from lib.core import Fail, case

OPEN_PICKER = ("const b = [...document.querySelectorAll('button[aria-haspopup=\"dialog\"]')]"
               ".find(x => x.innerText.includes('模型') && !x.disabled);"
               "if (!b) return false; if (b.getAttribute('aria-expanded') !== 'true') b.click(); return true;")


def _pick_model(t, model: str) -> dict:
    if not t.js(OPEN_PICKER, 10):
        return {"ok": False, "err": "找不到模型按钮"}
    def row():
        return t.js("const r = [...document.querySelectorAll('button[role=option]')]"
                    f".find(x => (x.getAttribute('aria-label') || '').endsWith(' 的 ' + {json.dumps(model)}) && !x.disabled);"
                    "if (!r) return null; r.click(); return r.getAttribute('aria-label');", 10)
    label, _ = _h.poll(row, 20, 1)
    time.sleep(1.5)
    title = t.js("const b = [...document.querySelectorAll('button[aria-haspopup=\"dialog\"]')]"
                 ".find(x => x.innerText.includes('模型')); return b ? b.title : null", 10)
    return {"ok": bool(label), "label": label, "button_title": title}


def _gate_provider(t) -> bool:
    """The model picker only lists configured models, so give the box a `providers:` entry for the gate with all
    three aliases (restarting the App so the kernel and page pick it up). Kept for the rest of the run."""
    if t.state.get("gate_provider"):
        return True
    cfg = t.call("read", path=t.app.hh("config.yaml")) or ""
    if re.search(r"^providers:", cfg, re.M):
        return False
    block = ("\nproviders:\n  rdqa-gate:\n    name: RDQA 网关\n"
             f"    base_url: http://127.0.0.1:{t.ex.gate_port}/v1\n    api_key: rdqa-dummy\n    models:\n"
             + "".join(f"      {m}:\n        context_length: 262144\n" for m in ("rdqa-strata", "rdqa-strata-2", "rdqa-broken", "rdqa-missing")))
    if t.app.running:
        t.app.stop()
    t.call("write", path=t.app.hh("config.yaml"), text=cfg.rstrip("\n") + "\n" + block)
    t.app.start(timeout=240)
    t.state["gate_provider"] = True
    return True


def _requests_since(t, t0: float, mk: str | None = None) -> list:
    lines = t.run.gate_log(t.ex.name, t0)
    if mk:
        lines = [x for x in lines if (x.get("watch") or {}).get(mk)]
    return lines


def _send_wait(t, text: str, mk: str, timeout=180) -> dict:
    s = t.ui("send", text)
    if not s.get("ok"):
        raise Fail(f"send failed: {s}")
    return t.ui("waitReply", mk, int(timeout * 1000), timeout=timeout + 10)


@case("MOD-02", "P1", "会话中切到第二个模型配置发一句，再切回：每条走对应配置；用户消息里没有混入切换提示",
      phase="main", order=66, timeout=600, regress="0.9.7 markerFusedWithAsk")
def mod02(t):
    _h.ensure_running(t)
    if not _gate_provider(t):
        raise Fail("config.yaml 里已经有 providers 段，不能安全追加网关服务商")
    a, b, c = (t.marker("M2A"), t.marker("M2B"), t.marker("M2C"))
    t.watch([a, b, c])
    _h.new_chat(t)
    t0 = time.time()
    r1 = _send_wait(t, f"{a} 不要使用任何工具，只回复 {a}-OK", f"{a}-OK")
    p2 = _pick_model(t, "rdqa-strata-2")
    r2 = _send_wait(t, f"不要使用任何工具，只回复 {b}-OK", f"{b}-OK")
    p3 = _pick_model(t, "rdqa-strata")
    r3 = _send_wait(t, f"不要使用任何工具，只回复 {c}-OK", f"{c}-OK")
    time.sleep(2)
    # a request carries the whole history, so it belongs to the newest marker it contains
    models = {k: set() for k in (a, b, c)}
    for x in _requests_since(t, t0):
        w = x.get("watch") or {}
        newest = next((k for k in (c, b, a) if w.get(k)), None)
        if newest:
            models[newest].add(x.get("model"))
    models = {k: sorted(v) for k, v in models.items()}
    from cases.chat2 import _sid, _stored
    users = [cont for role, cont in _stored(t, _sid(t, a)) if role == "user"]
    fused = [u[:120] for u in users if any(w in u for w in ("切换", "已切换", "model", "模型")) and "不要使用任何工具" in u]
    t.save("api.json", _h.j({"pick": [p2, p3], "models": models, "users": [u[:200] for u in users]}))
    _h.dom(t)
    t.note(models=models, picks=[p2.get("label"), p3.get("label")], fused=fused)
    t.check(p2["ok"], f"模型列表里没有 rdqa-strata-2：{p2}")
    t.check(r1.get("ok") and r2.get("ok") and r3.get("ok"), "三条消息里有没回复的")
    t.check(models[a] == ["rdqa-strata"], f"第一条走的是 {models[a]}")
    t.check(models[b] == ["rdqa-strata-2"], f"切换后那条走的是 {models[b]}")
    t.check(models[c] == ["rdqa-strata"], f"切回后那条走的是 {models[c]}")
    t.check(not fused, f"用户消息里混进了切换提示：{fused}")
    t.note(summary="三条消息分别走 rdqa-strata / rdqa-strata-2 / rdqa-strata；用户消息里没有切换提示")


EFFORT_ITEM = ("const m = document.querySelector('[role=menu][aria-label=\"思考强度\"]');"
               "const i = m && [...m.querySelectorAll('[role=menuitemradio]')].find(x => x.innerText.trim().startsWith(%s));"
               "if (!i) return false; i.click(); return true;")
EFFORT_TRIGGER = ("const b = [...document.querySelectorAll('button[aria-haspopup=\"menu\"]')]"
                  ".find(x => (x.title || '').startsWith('思考强度')); if (!b) return null;"
                  "if (%s) b.click(); return b.title;")


@case("MOD-03", "P1", "推理强度依次设为低、中、高，各发一句：请求里的推理参数随之变化，界面显示当前档位",
      phase="main", order=67, timeout=600)
def mod03(t):
    _h.ensure_running(t)
    _h.new_chat(t)
    rows = []
    try:
        for label, want in (("低", "low"), ("中", "medium"), ("高", "high")):
            t.js(EFFORT_TRIGGER % "true", 10)
            time.sleep(0.6)
            picked = t.js(EFFORT_ITEM % json.dumps(label), 10)
            time.sleep(1.2)
            title = t.js(EFFORT_TRIGGER % "false", 10)
            mk = t.marker("M3" + want[0].upper())
            t.watch([mk])
            t0 = time.time()
            r = _send_wait(t, f"{mk} 不要使用任何工具，只回复 {mk}-OK", f"{mk}-OK")
            time.sleep(1.5)
            eff = sorted({str(x.get("reasoning_effort")) for x in _requests_since(t, t0, mk)})
            rows.append({"label": label, "want": want, "picked": picked, "title": title, "replied": r.get("ok"), "sent": eff})
    finally:
        t.js(EFFORT_TRIGGER % "true", 10)
        time.sleep(0.5)
        t.js(EFFORT_ITEM % json.dumps("中"), 10)
    t.save("api.json", _h.j(rows))
    t.note(rows=rows)
    for x in rows:
        t.check(x["picked"], f"菜单里点不到“{x['label']}”")
        t.check(x["title"] == f"思考强度：{x['label']}", f"选了{x['label']}后按钮显示 {x['title']!r}")
        t.check(x["replied"], f"{x['label']}档那条没有回复")
        t.check(x["sent"] == [x["want"]], f"{x['label']}档请求里的 reasoning_effort 是 {x['sent']}，应为 {x['want']}")
    t.note(summary="低/中/高 三档请求里分别是 " + " / ".join(",".join(x["sent"]) for x in rows) + "；按钮标题随之变化")


@case("MOD-04", "P1", "切到服务商没有的模型发消息：明确报错、原输入保留、刷新后错误只显示一次；切回 Strata 正常",
      phase="main", order=68, timeout=600)
def mod04(t):
    _h.ensure_running(t)
    if not _gate_provider(t):
        raise Fail("config.yaml 里已经有 providers 段，不能安全追加网关服务商")
    _h.new_chat(t)
    a = t.marker("M4A")
    r0 = _send_wait(t, f"{a} 不要使用任何工具，只回复 {a}-OK", f"{a}-OK")
    # rdqa-missing is listed but answers 404 model_not_found (the provider lost the model): a final error. rdqa-broken
    # (503) is retried by the kernel as transient for 5 cycles, which is right but never ends in an error here.
    p = _pick_model(t, "rdqa-missing")
    bad = t.marker("M4X")
    text = f"不要使用任何工具，只回复 {bad}-OK"
    t.ui("send", text)
    err, err_s = _h.poll(lambda: (lambda x: x if x else None)(
        t.js("const e = [...document.querySelectorAll('[role=alert],[class*=error i]')].map(x => x.innerText.trim())"
             ".filter(x => x && !/个对话出错/.test(x)); if (e.length) return e.slice(-3);"
             "const b = document.body.innerText; const i = b.lastIndexOf(%s);"
             "const tail = (i >= 0 ? b.slice(i) : '').split('\\n').filter(l => !/个对话出错|^\\s*\\d+\\s*$/.test(l)).join('\\n');"
             "const m = tail.match(/[^\\n]*(model_not_found|does not exist|不存在|404|出错|错误|失败)[^\\n]*/);"
             "return m ? [m[0].trim().slice(0, 200)] : null" % json.dumps(bad), 10)), 120, 2)
    busy_after = t.ui("busy", timeout=10)
    held = t.js("const c = document.querySelector('textarea[aria-label=\"输入消息\"]'); return c ? c.value : null", 10) or ""
    users = t.ui("userTexts", timeout=10) or []
    kept = bad in held or any(bad in u for u in users)
    _h.dom(t)
    href = t.call("page").get("href")
    t.js("setTimeout(() => location.reload(), 50); return true", 10)
    time.sleep(6)
    _h.poll(lambda: t.ui("composerReady", timeout=5), 30, 1)
    page = t.ui("text", timeout=10) or ""
    err_txt = (err or [""])[0].strip().split("\n")[0][:40]   # the card's first line, not a nested button
    repeats = page.count(err_txt) if err_txt else 0
    p2 = _pick_model(t, "rdqa-strata")
    c = t.marker("M4C")
    r2 = _send_wait(t, f"不要使用任何工具，只回复 {c}-OK", f"{c}-OK")
    t.save("api.json", _h.j({"pick_broken": p, "error": err, "kept_in": "composer" if bad in held else "bubble" if kept else None,
                             "repeats_after_reload": repeats, "pick_back": p2, "href": href}))
    t.note(error=err, error_s=err_s, kept=kept, busy_after=busy_after, repeats_after_reload=repeats, back=r2.get("ok"))
    t.check(r0.get("ok"), "切换前的第一条没有回复")
    t.check(p["ok"], f"模型列表里没有 rdqa-missing：{p}")
    t.check(err, "发到不可用的模型后 2 分钟内没有错误提示")
    t.check(kept, "报错后原输入没了（输入框和消息里都找不到）")
    t.check(repeats <= 1, f"刷新后同一条错误显示了 {repeats} 次")
    t.check(p2["ok"] and r2.get("ok"), "切回 rdqa-strata 后不能正常对话")
    t.note(summary=f"不可用模型 {err_s}s 给出错误：{err_txt}；原输入保留；刷新后错误显示 {repeats} 次；切回后正常")


@case("PLG-03", "P1", "模型服务商列表里能找到 Google Gemini；不实际调用", phase="main", order=69, timeout=180)
def plg03(t):
    # 1.0: Gemini is a built-in provider on both sides (UI catalog lib/provider-catalog.ts, kernel auth.py aliases),
    # not a plugin; the only Gemini-related plugin is model-providers/vertex. So this checks the page only.
    _h.ensure_running(t)
    t.ui("go", "/models", timeout=15)
    time.sleep(2)
    t.ui("fillBy", "搜索服务商", "Gemini", timeout=10)
    time.sleep(1)
    page = t.ui("text", timeout=10) or ""
    t.ui("fillBy", "搜索服务商", "", timeout=10)
    _h.dom(t)
    t.note(page_has_gemini="Gemini" in page, page_has_google="Google" in page)
    t.check("Gemini" in page, "模型页搜 Gemini 找不到 Google Gemini 服务商")
    t.note(summary="模型页搜 Gemini 能找到 Google Gemini（1.0 里是内置服务商，不由插件提供）；没有实际调用")



# the /models page can hold other [role=dialog] nodes: always address the custom-provider dialog by its title
CP_DIALOG = "[...document.querySelectorAll('[role=dialog]')].find(x => /添加(自定义|本地部署)服务商/.test(x.innerText || ''))"
FILL_CP = ("const d = " + CP_DIALOG + "; if (!d) return 'no-dialog';"
           "const el = d.querySelector('input[aria-label=\"' + %s + '\"]'); if (!el) return 'no-field';"
           "el.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;"
           "set.call(el, %s); el.dispatchEvent(new Event('input', {bubbles: true})); return true;")
PICK_COMBO = ("const d = " + CP_DIALOG + "; const i = d && d.querySelector('[cmdk-input]'); if (!i) return false;"
              "i.focus(); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;"
              "set.call(i, %s); i.dispatchEvent(new Event('input', {bubbles: true})); return true;")
COMBO_ENTER = ("const d = " + CP_DIALOG + "; const i = d && d.querySelector('[cmdk-input]'); if (!i) return false;"
               "const it = [...document.querySelectorAll('[cmdk-item]')].find(x => x.innerText.trim().startsWith(%s));"
               "if (it) { it.click(); return 'item'; }"
               "i.dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true})); return 'enter';")


@case("MOD-01", "P1", "模型页添加自定义服务商（网关地址），读取模型列表，添加并使用，聊一句：请求走新配置",
      phase="main", order=65, timeout=420)
def mod01(t):
    _h.ensure_running(t)
    cfg0 = t.call("read", path=t.app.hh("config.yaml")) or ""
    # "添加并使用" also remembers the pick in the UI store (hermes:last-used-model:<scope>); restoring config.yaml alone
    # leaves later chats on a provider that no longer exists ("Unknown provider")
    lum0 = _h.ui_kv_save(t, "hermes:last-used-model")
    name = "RDQA 自定义"
    try:
        t.ui("go", "/models", timeout=15)
        time.sleep(2)
        t.check(t.ui("click", "^添加自定义服务商", timeout=10), "模型页没有“添加自定义服务商”")
        time.sleep(1)
        fill = lambda label, v: t.js(FILL_CP % (json.dumps(label), json.dumps(v)), 10)
        f1 = fill("名称", name)
        t.check(f1 is True, f"对话框里填不了“名称”：{f1}")
        f2 = fill("Base URL", f"http://127.0.0.1:{t.ex.gate_port}/v1")
        t.check(f2 is True, f"对话框里填不了 Base URL：{f2}")
        fill("API Key", "rdqa-dummy")
        time.sleep(0.5)
        t.ui("click", "^从服务商读取模型列表$", timeout=10)
        loaded, probe_s = _h.poll(lambda: (lambda x: x if "已加载" in x else None)(t.ui("text", timeout=10) or ""), 30, 1)
        m = re.search(r"已加载 (\d+) 个", loaded or "")
        t.js(PICK_COMBO % json.dumps("rdqa-strata-2"), 10)
        time.sleep(1)
        how = t.js(COMBO_ENTER % json.dumps("rdqa-strata-2"), 10)
        time.sleep(1)
        added = t.ui("click", "^添加并使用$", timeout=10)
        time.sleep(3)
        mk = t.marker("M1")
        t.watch([mk])
        t0 = time.time()
        r = _h.chat(t, f"{mk} 不要使用任何工具，只回复 {mk}-OK", f"{mk}-OK", timeout=180)
        time.sleep(1.5)
        models = sorted({x.get("model") for x in _requests_since(t, t0, mk)})
        cfg1 = t.call("read", path=t.app.hh("config.yaml")) or ""
        _h.dom(t)
    finally:
        if t.app.running:
            t.app.stop()
        t.call("write", path=t.app.hh("config.yaml"), text=cfg0)
        t.app.start(timeout=240)
        t.state.pop("gate_provider", None)
        back = _h.ui_kv_restore(t, "hermes:last-used-model", lum0)
    t.note(selection_restored=back)
    in_cfg = name in cfg1 or "rdqa-strata-2" in cfg1
    t.save("api.json", _h.j({"probe_loaded": m.group(1) if m else None, "combo": how, "models": models, "in_config": in_cfg}))
    t.note(probe_loaded=m.group(1) if m else None, probe_s=probe_s, combo=how, added=added, models=models, saved_in_config=in_cfg)
    t.check(m is not None and int(m.group(1)) >= 1, "读取模型列表没有成功（没有“已加载 N 个”）")
    t.check(added, "“添加并使用”点不了（表单没填全？）")
    t.check(in_cfg, "config.yaml 里没有新服务商")
    t.check(r.get("ok"), "添加后聊不了")
    t.check(models == ["rdqa-strata-2"], f"请求走的是 {models}，应为新配置的 rdqa-strata-2")
    t.note(summary=f"读取到 {m.group(1) if m else '?'} 个模型；添加并使用后请求走 rdqa-strata-2；测完恢复原配置")
