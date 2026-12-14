"""ISO / WIN-01: isolation from real user data, and no console windows on Windows."""
from __future__ import annotations

import time

from cases import _h
from lib.core import case


@case("ISO-01", "P0", "预置的官方 Hermes 数据目录整轮不变；不预置时不新建", phase="final", order=90, timeout=420,
      regress="0.9.8 自检改写官方 config")
def iso01(t):
    base = t.state.get("official_snap")
    if base is None:
        t.skip("主流程没有跑到预置那一步")
    now = t.call("snap", path="main/home/.hermes")
    changed = sorted(k for k in set(base) | set(now or {}) if (base or {}).get(k) != (now or {}).get(k))
    # second variant: a fresh box with nothing planted, this package only, one launch
    app = t.app
    app.use_box("iso")
    app.prepare(fresh_rt=True, config=_h.base_config(t))
    w = app.start(wait_page=False, timeout=240)
    time.sleep(10)
    app.stop()
    made = t.call("snap", path="iso/home/.hermes")
    prev_made = t.state.get("upg_official_after_prev")
    t.save("fs.txt", _h.j({"planted": len(base), "changed": changed, "fresh_box_official_dir": made,
                            "upg_box_after_prev_release": prev_made, "fresh_ready": w}))
    t.note(planted=len(base), changed=changed[:20], fresh_created=sorted(made or {})[:10],
           prev_release_created=sorted(prev_made or {})[:10])
    t.check(not changed, f"预置的官方目录被改动：{changed[:8]}")
    t.check(not made, f"不预置时新建了官方目录：{sorted(made or {})[:8]}")
    t.note(summary=f"预置的 {len(base)} 项（内容、权限、修改时间）不变；不预置时没有新建官方目录"
                   + ("（上一版 " + t.run.prev_pkg.version + " 启动时会新建，见证据）" if prev_made else ""))


@case("ISO-04", "P0", "真实用户目录里这个 bundle id 的条目整轮不变", plat="mac", phase="final", order=91, timeout=120,
      regress="A7 上只重定向 HOME 时 WebKit 存储写进真实目录")
def iso04(t):
    r = t.call("iso_check")
    t.save("fs.txt", repr(r))
    t.note(changed=r.get("changed"), isolated=[p.split("/home/")[-1] for p in r.get("isolated") or []])
    t.check(not r.get("changed"), f"真实目录有变化：{r.get('changed')}")
    t.check(any("WebKit" in p for p in r.get("isolated") or []), "隔离目录里没有本轮的 WebKit 存储（隔离可能没生效）")
    t.note(summary="真实目录里的 WebKit/Caches/HTTPStorages/Preferences/Application Support 条目和 ~/.hermes 不变；"
                   "本轮 WebKit 存储在隔离目录里")


@case("WIN-01", "P0", "整轮没有控制台黑窗", plat="win", phase="final", order=92, timeout=120)
def win01(t):
    r = t.call("console_events")
    t.save("win.jsonl", "\n".join(repr(x) for x in r.get("events") or []))
    t.note(selftest=r.get("selftest"), events=len(r.get("events") or []), consoles=r.get("consoles"))
    t.check(r.get("selftest"), "窗口监视器自检没通过（没看到自检控制台），结果不可信")
    t.check(not r.get("consoles"), f"出现控制台窗口：{r.get('consoles')[:5]}")
    t.note(summary=f"监视器自检通过；整轮 {len(r.get('events') or [])} 个窗口事件，没有控制台窗口")
