"""ISO / WIN-01: isolation from real user data, and no console windows on Windows."""
from __future__ import annotations

import re
import time

from cases import _h
from lib.site import SITE
from lib.core import case


@case("ISO-01", "P0", "预置的官方 Hermes 数据目录整轮不变；不预置时不新建", phase="final", order=90, timeout=420,
      regress="0.9.8 自检改写官方 config", no_page=True)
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
      regress="A7 上只重定向 HOME 时 WebKit 存储写进真实目录", no_page=True)
def iso04(t):
    r = t.call("iso_check")
    foreign = t.call("foreign") or []
    t.save("fs.txt", repr(dict(r, foreign=foreign)))
    t.note(changed=r.get("changed"), isolated=[p.split("/home/")[-1] for p in r.get("isolated") or []],
           foreign=[(x["pid"], x["cmd"][:100]) for x in foreign][:5])
    if r.get("changed") and foreign:
        # a shared VM where another session runs a build with the same bundle id: the change cannot be pinned on us
        t.skip(f"本轮期间这台机器上有不属于测试的同一 App 在跑（{[(x['pid'], x['cmd'][:60]) for x in foreign][:3]}），"
               f"真实目录的变化无法归因，比对跳过；这一条以 MacBook 为准。变化：{r.get('changed')}")
    t.check(not r.get("changed"), f"真实目录有变化：{r.get('changed')}")
    t.check(any("WebKit" in p for p in r.get("isolated") or []), "隔离目录里没有本轮的 WebKit 存储（隔离可能没生效）")
    t.note(summary="真实目录里的 WebKit/Caches/HTTPStorages/Preferences/Application Support 条目和 ~/.hermes 不变；"
                   "本轮 WebKit 存储在隔离目录里")


@case("WIN-01", "P0", "整轮没有控制台黑窗", plat="win", phase="final", order=92, timeout=120)
def win01(t):
    r = t.call("console_events")
    t.save("win.jsonl", "\n".join(repr(x) for x in r.get("events") or []))
    prev = r.get("prev_consoles") or []
    t.note(selftest=r.get("selftest"), events=len(r.get("events") or []), consoles=r.get("consoles"), prev_consoles=prev)
    t.check(r.get("selftest"), "窗口监视器自检没通过（没看到自检控制台），结果不可信")
    t.check(not r.get("consoles"), f"出现控制台窗口：{r.get('consoles')[:5]}")
    # 升级用例先起上一正式版造数据：那段时间弹出的窗口是上一版的，不算本包的，只在摘要里说明
    pv = f"；上一正式版运行时另有 {sum(1 for e in prev if e.get('ev') == 'create')} 个控制台窗口（不计入，见 prev_consoles）" if prev else ""
    t.note(summary=f"监视器自检通过；整轮 {len(r.get('events') or [])} 个窗口事件，本包没有控制台窗口{pv}")


@case("MAC-01", "P1", "整轮前后：~/Library/LaunchAgents 没有新增 hermes 的 plist；退出后 launchctl 没有 hermes 标签",
      plat="mac", phase="final", order=93, timeout=120, no_page=True)
def mac01(t):
    if t.app.running:
        t.app.stop()
        time.sleep(3)
    d = t.call("launchd_diff")
    # labels the App left behind that earlier cases' cleanups already removed would otherwise be invisible here
    removed = {k[len("residue_cleanup_"):]: v.get("launchd_removed")
               for k, v in t.state.items() if k.startswith("residue_cleanup_") and isinstance(v, dict) and v.get("launchd_removed")}
    d["removed_by_cleanup"] = removed
    t.save("launchd.json", d)
    t.note(new_plists=d.get("new_plists"), new_labels=d.get("new_labels"), labels_before=d["base"]["labels"],
           removed_by_cleanup=removed)
    t.check(not d.get("new_plists"), f"新增了 hermes 的 LaunchAgents plist：{d.get('new_plists')}")
    t.check(not d.get("new_labels"), f"退出后 launchctl 里多了 hermes 标签：{d.get('new_labels')}")
    oneshot = all(lb.startswith("com.nousresearch.hermes.runtime.") for v in removed.values() for lb in v)
    t.check(not removed, f"本轮中途有 hermes 的 launchd 标签留在 launchctl 里，被测试的清理删掉了：{removed}"
                         + ("（都是内核一次性拉起网关用的 runtime 标签，网关退出后标签没摘；没有 plist 文件，用户看不到）" if oneshot else ""))
    t.note(summary="整轮前后 LaunchAgents 没有新增 hermes plist，launchctl 没有新增 hermes 标签（只比名字）")


OURS = re.compile(r"hermes|nous|tauri|cn\.org|mem0|openviking|honcho|agent-cn", re.I)
CONTROLLER = ["~/.cache/hermes-qa", "~/.config/hermes-qa", "~/rdqa-src", "~/rdqa-night"]


@case("ISO-02", "P1", "整轮前后：用户目录顶层、Library 顶层、LaunchAgents 没有新增和这个 App 有关的条目（只比名字）",
      plat="mac", phase="final", order=94, timeout=120)
def iso02(t):
    d = t.call("top_diff")
    t.save("top.json", d)
    added = {k: v["added"] for k, v in d.items() if v["added"]}
    ours = {k: [n for n in v if OURS.search(n) and not n.startswith("rdqa")] for k, v in added.items()}
    ours = {k: v for k, v in ours.items() if v}
    t.note(added=added, ours=ours)
    t.check(not ours, f"用户目录新增了和这个 App 有关的条目：{ours}")
    t.note(summary="用户目录、Library、LaunchAgents 顶层没有新增和这个 App 有关的条目"
                   + (f"（其他新增 {sum(len(v) for v in added.values())} 项与 App 无关，见 top.json）" if added else ""))


@case("ISO-03", "P1", "便携版写到自己目录以外的文件：只允许网关锁目录（本方案已重定向进便携目录）",
      plat="mac", phase="final", order=95, timeout=180, regress="0.9.8 自检写出便携目录")
def iso03(t):
    # site config may list other people's / sessions' work dirs on a shared machine (never the App's own paths)
    site_ex = list(SITE.get(t.ex.name, {}).get("iso_exclude") or [])
    d = t.call("outside_writes", exclude=CONTROLLER + site_ex)
    if site_ex:
        t.note(site_excluded=site_ex)
    ents = d.get("entries") or []
    ours = [e for e in ents if OURS.search(e["path"].rsplit("/", 1)[-1])]
    mem0 = [e for e in ours if e["path"].endswith("/.mem0")]
    bad = [e for e in ours if e not in mem0]
    t.save("outside.json", d)
    t.note(changed_outside=len(ents), ours=[e["path"] for e in ours])
    if mem0:
        t.note(known_mem0=[e["path"] for e in mem0])
    t.check(not bad, f"写到便携目录以外：{[e['path'] for e in bad][:8]}")
    t.note(summary="便携目录以外没有这个 App 写的文件" + ("（~/.mem0 为已知）" if mem0 else "")
                   + f"；同期目录外有 {len(ents)} 处变动与 App 无关（本机其他程序），见 outside.json")
