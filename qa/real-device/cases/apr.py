"""APR-05/06 (P1): the approval mode marked "默认" in Settings is the one the kernel really uses when nothing is set.

The kernel's DEFAULT_CONFIG has approvals.mode = smart (0.9.x cn.18..cn.27 and 1.0's 1.0.3-cn.*), so an unset mode is
smart. Desktop #762 marks "默认" from GET /api/config/defaults and shows "当前" on the effective mode; it does not
migrate anyone's saved value. The effective mode is read from the kernel (GET /api/config merges the defaults), never
from config.yaml.
"""
from __future__ import annotations

import time

from cases import _h
from cases.chat import _set_approvals
from lib.core import Fail, case


def _norm(v):
    """Kernel value -> the UI's three modes (YAML 1.1 reads a bare `off` as false)."""
    if v is None or v == "":
        return None
    if v is False or str(v).strip().lower() in ("yolo", "off"):
        return "yolo"
    if str(v).strip().lower() == "smart":
        return "smart"
    return "manual"


def _ui_mode(label: str) -> str:
    return "smart" if "智能" in label or "Smart" in label else "yolo" if "YOLO" in label else "manual"


def _mode_of(t, path: str):
    return ((t.api(path, timeout=20).get("json") or {}).get("approvals") or {}).get("mode")


def _view(t, tag: str) -> dict:
    """Kernel values and both pages' marking, after a reload so the page reads the current config."""
    v = {"saved": _mode_of(t, "/api/config?include_defaults=false"), "effective": _mode_of(t, "/api/config"),
         "kernel_default": _mode_of(t, "/api/config/defaults")}
    t.ui("reload", timeout=10)
    time.sleep(3)
    _h.poll(lambda: t.ui("path", timeout=10) or None, 20, 1)
    t.ui("go", "/common", timeout=15)
    radios, _ = _h.poll(lambda: (lambda x: x if x and not any("保存中" in b for r in x for b in r["badges"]) else None)(
        t.ui("approvalModes", timeout=10)), 30, 1)
    t.ui("go", "/config", timeout=15)
    t.ui("search", "approvals.mode", "搜索配置项", timeout=10)
    sel, _ = _h.poll(lambda: t.ui("configSelect", "approvals.mode", timeout=10) or None, 20, 1)
    v.update(radios=radios, config_select=sel)
    t.save(f"view-{tag}.json", _h.j(v))
    return v


def _judge(v: dict, want: str, tag: str, bad: list) -> str:
    """Problems for one state go to `bad`. want: the mode that should be in effect ("smart" unset, "manual" when set)."""
    def chk(cond, msg):
        if not cond:
            bad.append(f"{tag}：{msg}")
    chk(_norm(v["kernel_default"]) == "smart", f"内核默认的 approvals.mode 是 {v['kernel_default']!r}，不是 smart")
    chk(_norm(v["effective"]) == want, f"内核实际生效的 approvals.mode 是 {v['effective']!r}，应为 {want}")
    radios = v.get("radios") or []
    chk(len(radios) == 3, f"设置页“危险命令审批模式”没找到三个选项：{radios}")
    marked = [_ui_mode(r["label"]) for r in radios if "默认" in r["badges"] or "默认" in r["label"]]
    current = [_ui_mode(r["label"]) for r in radios if "当前" in r["badges"] or r["checked"]]
    if radios:
        chk(marked == ["smart"], f"设置页标成“默认”的是 {marked or '无'}，应只有智能审批"
                                 f"（选项：{[(r['label'], r['badges']) for r in radios]}）")
        chk(sorted(set(current)) == [want], f"设置页“当前”在 {current or '无'}，内核实际生效的是 {want}")
    sel = v.get("config_select") or {}
    chk(bool(sel), "配置页搜 approvals.mode 没找到下拉框")
    if sel:
        sel_default = sorted({_norm(o["value"]) for o in sel["options"] if "默认" in o["text"]})
        chk(sel_default == ["smart"], f"配置页下拉里带“（默认）”的是 {sel_default or '无'}，应只有智能审批"
                                      f"（选项：{[o['text'] for o in sel['options']]}）")
        chk(_norm(sel.get("value")) == want, f"配置页显示 {sel.get('text')!r}，内核实际生效的是 {want}")
    return f"{tag}：生效 {v['effective']}，设置页默认={marked}、当前={current}，配置页“{sel.get('text')}”"


@case("APR-05", "P1", "审批模式的“默认”标在内核实际默认（smart）上：新装没设置时当前就是智能审批；显式设成手动后当前在手动、默认仍在智能",
      phase="main", order=22, timeout=600, regress="#762")
def apr05(t):
    _h.ensure_running(t)
    bad: list = []
    # 1. fresh portable box, approvals.mode never set (runs before APR-01, which sets it)
    v1 = _view(t, "新装")
    t.note(fresh={k: v1[k] for k in ("saved", "effective", "kernel_default")})
    if v1["saved"] is not None:
        bad.append(f"新装：配置里已经有 approvals.mode={v1['saved']!r}，不是“没设置”的状态")
    s1 = _judge(v1, "smart", "新装", bad)
    # 2. the user explicitly chose manual: it stays in effect, "默认" stays on smart
    raw = (t.api("/api/config/raw", timeout=20).get("json") or {}).get("yaml", "")
    s2 = "显式手动：没测到"
    try:
        st, cur = _set_approvals(t, "manual")
        if _norm(cur) != "manual":
            bad.append(f"把 approvals.mode 设成 manual 没生效：{st} {cur!r}")
        else:
            s2 = _judge(_view(t, "显式手动"), "manual", "显式手动", bad)
    finally:
        w = t.api("/api/config/raw", "PUT", {"yaml_text": raw}, timeout=20)
        back = _mode_of(t, "/api/config?include_defaults=false")
        t.note(restored=w.get("status"), saved_after_restore=back)
    t.note(problems=bad)
    t.check(not bad, "；".join(bad))
    t.check(back is None, f"恢复原配置后 approvals.mode 仍是 {back!r}")
    t.note(summary=f"{s1}；{s2}")


@case("APR-06", "P1", "从上一正式版升级：没设置过审批模式的仍是智能审批、标签同新装；显式设成手动的升级后保持手动，默认仍在智能",
      phase="upgrade", order=72, timeout=1500, regress="#762")
def apr06(t):
    prev = t.run.prev_pkg
    if prev is None or not t.ex.paths().get("prev_zip"):
        t.skip("没有上一正式版的包")
    app = t.app
    out, bad = [], []
    # 1. UPG-01's box: the previous release ran with approvals.mode unset, then this package opened its data
    if t.state.get("upg_before"):
        if app.box != "upg" or not app.running:
            app.use_box("upg")
            w = app.start(timeout=300)
            if not app.running:
                raise Fail(f"升级后的数据目录再打开没起来：{w}")
        v1 = _view(t, "升级-没设置")
        t.note(upgraded_unset={k: v1[k] for k in ("saved", "effective", "kernel_default")})
        if v1["saved"] is not None:
            bad.append(f"升级-没设置：升级后配置里出现了 approvals.mode={v1['saved']!r}（升级不该写入）")
        out.append(_judge(v1, "smart", "升级-没设置", bad))
        app.stop()
    else:
        out.append("升级-没设置：UPG-01 没跑，这一半没测")
    # 2. the previous release with approvals.mode: manual saved -> this package keeps manual
    app.use_box("aprm")
    app.prepare(zip_path=t.ex.paths()["prev_zip"], slot="app-prev", fresh_rt=True,
                config=_h.base_config(t, "approvals:\n  mode: manual\n"))
    w = app.start(wait_page=False, timeout=240)
    if not app.running:
        raise Fail(f"上一版 {prev.version} 没起来：{w}")
    prev_eff = _mode_of(t, "/api/config")
    app.stop()
    time.sleep(2)
    app.prepare(slot="app")
    app.inject()
    w2 = app.start(timeout=300)
    if not app.running:
        raise Fail(f"新版没起来：{w2}")
    v2 = _view(t, "升级-显式手动")
    t.note(prev_effective=prev_eff, upgraded_manual={k: v2[k] for k in ("saved", "effective", "kernel_default")})
    if _norm(prev_eff) != "manual":
        bad.append(f"上一版里 approvals.mode 没按配置生效成 manual：{prev_eff!r}")
    if _norm(v2["saved"]) != "manual":
        bad.append(f"升级-显式手动：升级后配置里的 approvals.mode 变成了 {v2['saved']!r}")
    out.append(_judge(v2, "manual", "升级-显式手动", bad))
    app.stop()
    t.state["residue_cleanup_apr06"] = t.call("cleanup")
    t.note(problems=bad)
    t.check(not bad, "；".join(bad))
    t.note(summary=f"{prev.version} → {t.run.pkg.version}：" + "；".join(out))
