"""WIN-02/03 (P1): Defender stays quiet about the portable build; a refused native WebSocket falls back to the relay."""
from __future__ import annotations

import json
import time

from cases import _h
from lib.core import case

LEARNED = "HERMES_WS_PATH_LEARNED"


def _learned(t):
    return _h.ui_kv(t).get(LEARNED)


def _set_learned(t, value):
    if value is None:
        return t.js("await window.hermesDesktop.uiStoreRemoveKv({key: %s}); return true" % json.dumps(LEARNED), 15)
    return t.js("await window.hermesDesktop.uiStoreSetKv({key: %s, value: %s}); return true" % (json.dumps(LEARNED), json.dumps(value)), 15)


def _reload(t):
    t.js("setTimeout(() => location.reload(), 50); return true", 10)
    time.sleep(6)
    _h.poll(lambda: t.ui("composerReady", timeout=5), 40, 1)


def _ws_accepts(t, since_line: int):
    log = t.call("read", path=t.app.hh("logs/gui.log"), max=5_000_000) or ""
    lines = log.splitlines()
    return len(lines), sum(1 for ln in lines[since_line:] if "ws accepted" in ln)


@case("WIN-03", "P1", "原生 WebSocket 连不上（打包 webview 被拒）时自动切到 Rust 中继，对话正常", phase="main", order=67, timeout=420)
def win03(t):
    # 1.0 defaults to the relay on desktop; native is only tried when a previous probe learned it. Seed that, reload,
    # and watch the page give native up (2 pre-open failures, e.g. a 403 on the origin) and learn the relay again.
    _h.ensure_running(t)
    orig = _learned(t)
    _set_learned(t, "native")
    seeded = _learned(t)
    origin0 = t.js("return performance.timeOrigin", 10)
    n0, _ = _ws_accepts(t, 0)
    _reload(t)
    origin1 = t.js("return performance.timeOrigin", 10)
    flipped, secs = _h.poll(lambda: _learned(t) == "relay" or None, 90, 1)
    now = _learned(t)
    _, accepts = _ws_accepts(t, n0)
    mk = t.marker("W3")
    r = _h.chat(t, f"不要使用任何工具，只回复 {mk}-OK", f"{mk}-OK", timeout=180)
    _h.dom(t)
    _set_learned(t, orig)
    _reload(t)
    restored = _learned(t)
    reloaded = bool(origin0 and origin1 and origin1 > origin0)
    t.save("api.json", _h.j({"orig": orig, "seeded": seeded, "reloaded": reloaded, "after_reload": now,
                             "flip_s": secs, "kernel_ws_accepts_in_window": accepts, "chat": r.get("ok"), "restored": restored}))
    t.note(orig=orig, seeded=seeded, reloaded=reloaded, after_reload=now, flip_s=secs,
           kernel_ws_accepts=accepts, chat=r.get("ok"), restored=restored)
    t.check(seeded == "native", f"写不进学习到的连接方式：{seeded}")
    t.check(reloaded, "页面没有刷新（timeOrigin 没变），这条没测到")
    if now == "native" and r.get("ok"):
        t.skip("这台机器上原生 WebSocket 能连（没有被拒），切换中继的情形出不来；对话正常")
    t.check(flipped, f"90 秒内没有切到中继（现在是 {now}，对话{'正常' if r.get('ok') else '失败'}）")
    t.check(r.get("ok"), "切到中继后聊不了")
    t.check(restored == orig, f"没恢复原来的设置：{restored}（原来 {orig}）")
    t.note(summary=f"学习值设成 native 后刷新，{secs}s 内放弃原生连接、切回中继，对话正常；已恢复原设置")


@case("WIN-02", "P1", "Defender：本轮没有新增检测；便携 zip 和解压后的 App 扫描无威胁", plat="win", phase="final", order=92,
      timeout=1500)
def win02(t):
    paths = [t.ex.paths()["zip"], "main/app"]
    r = t.call("defender", since=int(t.run.started), paths=paths, scan_timeout=900, timeout=1400)
    det = r.get("detections") or []
    if isinstance(det, dict):
        det = [det]
    st = r.get("status") or {}
    scans = r.get("scans") or []
    t.save("api.json", _h.j(r))
    t.note(status=st, detections=det, scans=[(s.get("path", "")[-60:], s.get("rc")) for s in scans])
    t.check(not det, f"本轮有 {len(det)} 条 Defender 检测：{[d.get('ThreatID') for d in det]}")
    t.check(scans and all(s.get("rc") == 0 for s in scans), f"扫描结果：{[(s.get('path', '')[-40:], s.get('rc'), s.get('tail', '')[-80:]) for s in scans]}")
    t.note(summary=f"本轮没有 Defender 检测（实时保护 {st.get('RealTimeProtectionEnabled')}，特征库 {st.get('AntivirusSignatureVersion')}）；"
                   f"zip 和解压目录扫描都无威胁")
