"""INS: fresh portable install, versions shown, preinstalled plugins and platforms."""
from __future__ import annotations

import json
import time

from cases import _h
from lib.core import case


@case("INS-01", "P0", "便携版全新目录首次启动：窗口、内核就绪、能输入", phase="install", order=10, timeout=420)
def ins01(t):
    ready = _h.ensure_main(t, fresh=True)
    t0 = ready["launch_t"]
    _, input_s = _h.poll(lambda: t.ui("composerReady", timeout=10), 120, 0.5)
    input_total = round(time.time() - t0, 1) if input_s is not None else None
    cur = json.loads(t.call("read", path=t.app.rel("rt/current.json")) or "{}")
    errs = t.ui("errors", timeout=10)
    dialogs = t.js("return [...document.querySelectorAll('[role=alertdialog],[role=dialog]')].map(e => (e.innerText||'').slice(0,200))", 10)
    frag = t.run.pkg.fragment(t.plat)
    limit = t.expect["timing"]["input_ready_s"][t.plat]
    t.note(window_s=ready.get("page_s"), kernel_s=ready.get("api_s"), input_s=input_total,
           current={k: cur.get(k) for k in ("runtimeVersion", "runtimeRevision", "source", "sourceCommit", "previousRuntimeVersion")},
           page_errors=errs[-10:], dialogs=dialogs)
    t.save("api.json", {"ready": ready, "current.json": cur, "page_errors": errs, "dialogs": dialogs})
    _h.dom(t)
    t.check(input_total is not None, "输入框一直不可用")
    t.check(input_total < limit, f"能输入用了 {input_total}s，上限 {limit}s")
    t.check(cur.get("runtimeVersion") == frag.get("bundledRuntimeVersion"),
            f"current.json 内核 {cur.get('runtimeVersion')}，内置的是 {frag.get('bundledRuntimeVersion')}")
    t.check(cur.get("source") == "bundled", f"current.json source={cur.get('source')}")
    t.check(not dialogs, f"启动后有对话框：{dialogs[:2]}")
    t.note(summary=f"窗口 {ready.get('page_s')}s，内核 {ready.get('api_s')}s，能输入 {input_total}s；内核 {cur.get('runtimeVersion')}")


@case("INS-02", "P0", "页脚显示 App 和内核版本", phase="install", order=11, timeout=120)
def ins02(t):
    _h.ensure_running(t)
    foot, _ = _h.poll(lambda: (lambda x: x if isinstance(x, str) and x else None)(t.ui("footer", timeout=10)), 30, 1)
    frag = t.run.pkg.fragment(t.plat)
    want = {"app": "v" + t.run.pkg.version, "kernel": "v" + t.expect["runtime"]["core_version"],
            "kernel_sha": (frag.get("coreSha") or "")[:4], "ui_sha": (frag.get("desktopSha") or "")[:4]}
    t.save("dom.txt", foot or "")
    t.note(footer=(foot or "").replace("\n", " ")[:300], want=want)
    missing = [k for k, v in want.items() if v and v not in (foot or "")]
    t.check(not missing, f"页脚缺少：{', '.join(f'{k}={want[k]}' for k in missing)}")
    # TODO(win): also read the native about page through CDP once the win agent exposes it.
    t.note(summary=f"页脚：App {want['app']}，内核 {want['kernel']} {want['kernel_sha']}，界面 {want['ui_sha']}")


@case("INS-03", "P0", "预装插件、消息平台列表、首次请求耗时、不生成 plugin-catalog.json", phase="install", order=12,
      timeout=180, regress="P-125")
def ins03(t):
    _h.ensure_running(t)
    exp_pf, exp_pl = t.expect["platforms"], t.expect["plugins"]
    t0 = time.time()
    r = t.api("/api/messaging/platforms", timeout=30)
    first_s = round(time.time() - t0, 2)
    pf = (r.get("json") or {}).get("platforms") or []
    ids = [p.get("id") for p in pf]
    # P-125: the platform list must not fetch the plugin catalog. Check before the plugin list is called,
    # because listing plugins legitimately creates it (098-qa4 notes).
    cpath = t.app.hh("cache/plugin-catalog.json")
    catalog = t.call("stat", paths=[cpath]).get(cpath)
    h = t.api("/api/dashboard/plugins/hub", timeout=30)
    plugins = (h.get("json") or {}).get("plugins") or []
    bundled = sorted(p.get("name") for p in plugins if p.get("source") == "bundled")
    t.save("api.json", {"platforms_status": r.get("status"), "platforms": ids, "first_s": first_s,
                        "bundled_plugins": bundled, "plugin_catalog": catalog})
    t.note(platforms=len(ids), bundled_plugins=len(bundled), first_s=first_s, plugin_catalog=catalog)
    t.check(r.get("status") == 200, f"/api/messaging/platforms -> {r.get('status')}")
    t.check(len(ids) == exp_pf["count"], f"平台数 {len(ids)}，期望 {exp_pf['count']}")
    lack = [x for x in exp_pf["must_have"] if x not in ids]
    t.check(not lack, f"平台缺少：{lack}")
    t.check(len(bundled) == exp_pl["bundled_count"], f"预装插件 {len(bundled)} 个，期望 {exp_pl['bundled_count']}")
    lack = [x for x in exp_pl["must_have"] if x not in bundled]
    t.check(not lack, f"预装插件缺少：{lack}")
    t.check(first_s < t.expect["timing"]["platforms_first_s"], f"平台列表首次请求 {first_s}s")
    t.check(catalog is None, "启动并取平台列表后就生成了 cache/plugin-catalog.json（平台列表联网下载了插件目录）")
    t.note(summary=f"平台 {len(ids)} 个、预装插件 {len(bundled)} 个，平台列表 {first_s}s，没有 plugin-catalog.json")
