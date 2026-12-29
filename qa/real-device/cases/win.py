"""WIN-02/03 (P1): Defender stays quiet about the portable build; GatewayLink survives a WebView reload."""
from __future__ import annotations

import time

from cases import _h
from lib.core import case

def _reload(t):
    t.js("setTimeout(() => location.reload(), 50); return true", 10)
    time.sleep(6)
    _h.poll(lambda: t.ui("composerReady", timeout=5), 40, 1)


def _ws_accepts(t, since_line: int):
    log = t.call("read", path=t.app.hh("logs/gui.log"), max=5_000_000) or ""
    lines = log.splitlines()
    return len(lines), sum(1 for ln in lines[since_line:] if "ws accepted" in ln)


@case("WIN-03", "P1", "刷新 WebView 后桌面网关重新连接，对话正常", phase="main", order=67, timeout=420)
def win03(t):
    _h.ensure_running(t)
    origin0 = t.js("return performance.timeOrigin", 10)
    n0, _ = _ws_accepts(t, 0)
    _reload(t)
    origin1 = t.js("return performance.timeOrigin", 10)
    live, secs = _h.poll(lambda: t.js(
        "return (await window.hermesDesktop.getRuntimeInfo()).process?.gatewayWsRelayActive || false", 10
    ) or None, 90, 1)
    _, accepts = _ws_accepts(t, n0)
    mk = t.marker("W3")
    r = _h.chat(t, f"不要使用任何工具，只回复 {mk}-OK", f"{mk}-OK", timeout=180)
    _h.dom(t)
    reloaded = bool(origin0 and origin1 and origin1 > origin0)
    t.save("api.json", _h.j({"reloaded": reloaded, "connected": live, "seconds": secs,
                             "kernel_ws_accepts_in_window": accepts, "chat": r.get("ok")}))
    t.note(reloaded=reloaded, connected=live, seconds=secs, kernel_ws_accepts=accepts, chat=r.get("ok"))
    t.check(reloaded, "页面没有刷新（timeOrigin 没变），这条没测到")
    t.check(live, "90 秒内没有建立桌面网关连接")
    t.check(r.get("ok"), "重新连接后无法完成对话")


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
