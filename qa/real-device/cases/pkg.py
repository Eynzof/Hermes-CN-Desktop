"""PKG: the release bytes themselves (hashes, signing, bundled runtime)."""
from __future__ import annotations

import hashlib
import re
import shutil
import subprocess
import tempfile
import time
import zipfile
from pathlib import Path

from lib import execs, pkgs
from lib.site import SITE
from lib.core import case


def _zip_member_sha(zpath: Path, suffix: str):
    with zipfile.ZipFile(zpath) as z:
        names = [n for n in z.namelist() if n.endswith(suffix)]
        if not names:
            return None, None
        h = hashlib.sha256()
        size = 0
        with z.open(names[0]) as f:
            for b in iter(lambda: f.read(1 << 20), b""):
                h.update(b)
                size += len(b)
        return h.hexdigest(), size


def _pinned_runtime(t, runtime_platform: str, runtime_arch: str):
    """sha256/size of the bundled runtime zip pinned in release-desktop.yml at desktopSha."""
    sha = t.run.pkg.desktop_sha
    yml = execs.host(f"cd ~/{SITE['host_desktop_repo']} && git show {sha}:.github/workflows/release-desktop.yml",
                     timeout=60)
    blocks = re.split(r"\n\s*-\s+(?=\w)", yml)
    for b in blocks:
        if f"runtime_platform: {runtime_platform}" in b and f"runtime_arch: {runtime_arch}" in b:
            m1 = re.search(r"cn2_runtime_zip_sha256:\s*([0-9a-f]{64})", b)
            m2 = re.search(r"cn2_runtime_zip_size:\s*(\d+)", b)
            if m1:
                return m1.group(1), int(m2.group(1)) if m2 else None
    return None, None


@case("PKG-01", "P0", "安装包哈希与 release-fragment 版本信息", plat="both", phase="pkg", order=1, timeout=300)
def pkg01(t):
    pkg, plat = t.run.pkg, t.plat
    v = pkg.verify(plat)
    frag = pkg.fragment(plat)
    exp = t.expect["runtime"]
    t.note(verify=v, fragment={k: frag.get(k) for k in ("desktopVersion", "desktopSha", "coreSha", "bundledRuntimeVersion",
                                                         "bundledCoreVersion", "runtimeRevision")})
    t.save("env.json", {"package": v, "fragment": frag})
    t.check(v["ok"], f"{v['file']} 的 sha256 与 SHA256SUMS 不一致（{v['sha256'][:12]} vs {str(v['expected'])[:12]}）")
    t.check(frag.get("desktopVersion") == pkg.version, f"desktopVersion={frag.get('desktopVersion')}，入参是 {pkg.version}")
    t.check(str(frag.get("bundledRuntimeVersion", "")).startswith(exp["runtime_version_prefix"]),
            f"bundledRuntimeVersion={frag.get('bundledRuntimeVersion')}，期望 {exp['runtime_version_prefix']}*")
    t.check(frag.get("bundledCoreVersion") == exp["core_version"], f"bundledCoreVersion={frag.get('bundledCoreVersion')}")
    other = pkg.fragment("win" if plat == "mac" else "mac")
    if other:
        t.check(other.get("desktopSha") == frag.get("desktopSha"), "mac 和 Windows 的 desktopSha 不一致")
    t.note(summary=f"{v['file'].split('/')[-1]} sha256 一致；desktop {frag.get('desktopSha', '')[:8]}，内核 {frag.get('bundledRuntimeVersion')}")


@case("PKG-02", "P0", "mac 签名、公证、票据、最低系统", plat="mac", phase="pkg", order=2, timeout=600)
def pkg02(t):
    pkg = t.run.pkg
    exp = t.expect["mac"]
    tmp = Path(tempfile.mkdtemp(prefix="rdqa-pkg02-"))
    try:
        subprocess.run(["ditto", "-x", "-k", str(pkg.local_zip("mac")), str(tmp)], check=True)
        apps = sorted(tmp.glob("*/*.app")) or sorted(tmp.glob("*.app"))
        t.check(bool(apps), "便携 zip 里没有 .app")
        app = apps[0]
        out = {}
        r = subprocess.run(["codesign", "--verify", "--strict", "--deep", str(app)], capture_output=True, text=True)
        out["codesign_rc"], out["codesign"] = r.returncode, (r.stderr or r.stdout)[-400:]
        r = subprocess.run(["spctl", "-a", "-vv", "-t", "exec", str(app)], capture_output=True, text=True)
        out["spctl"] = (r.stderr + r.stdout).replace(str(tmp), "<tmp>")[-400:]
        dmg = sorted(pkg._pdir("mac").glob("*.dmg"))
        if dmg:
            r = subprocess.run(["xcrun", "stapler", "validate", str(dmg[0])], capture_output=True, text=True)
            out["dmg_stapled"] = r.returncode == 0
        r = subprocess.run(["vtool", "-show-build", str(app / "Contents/MacOS/hermes-agent-cn-desktop")], capture_output=True, text=True)
        m = re.search(r"minos\s+([\d.]+)", r.stdout)
        out["minos"] = m.group(1) if m else None
        r = subprocess.run(["codesign", "-dv", str(app)], capture_output=True, text=True)
        out["team"] = (re.search(r"TeamIdentifier=(\S+)", r.stderr) or [None, None])[1]
        t.save("api.json", out)
        t.note(**out)
        t.check(out["codesign_rc"] == 0, "codesign 严格校验失败：" + out["codesign"][-200:])
        t.check("Notarized Developer ID" in out["spctl"], "spctl 没有给出 Notarized Developer ID：" + out["spctl"][-200:])
        if dmg:
            t.check(out["dmg_stapled"], "dmg 没有公证票据")
        mv = tuple(int(x) for x in (out["minos"] or "99").split("."))
        want = tuple(int(x) for x in exp["min_macos"].split("."))
        t.check(mv <= want, f"最低系统 {out['minos']} 高于期望 {exp['min_macos']}")
        t.note(summary=f"签名有效、已公证、dmg 有票据，最低 macOS {out['minos']}，Team {out['team']}")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


@case("PKG-03", "P0", "Windows 内置内核 sha、Authenticode 状态、.sig", plat="win", phase="pkg", order=2, timeout=900)
def pkg03(t):
    pkg = t.run.pkg
    pinned, size = _pinned_runtime(t, "win32", "x64")
    zp = pkg.local_zip("win")
    got, got_size = _zip_member_sha(zp, "bundled-runtime/hermes-agent-cn-runtime-win32-x64.zip")
    loose = pkg._pdir("win") / "hermes-agent-cn-runtime-win32-x64.zip"
    loose_sha = hashlib.sha256(loose.read_bytes()).hexdigest() if loose.exists() else None
    sigs = sorted(p.name for p in pkg._pdir("win").glob("*.sig"))
    auth = None
    try:
        auth = t.call("authenticode", timeout=300, zip=t.ex.paths()["zip"])
    except Exception as e:  # noqa: BLE001
        auth = {"error": str(e)[:200]}
    out = {"pinned_sha256": pinned, "pinned_size": size, "portable_runtime_sha256": got, "portable_runtime_size": got_size,
           "loose_runtime_sha256": loose_sha, "sig_files": sigs, "authenticode": auth}
    t.save("api.json", out)
    t.note(**out)
    t.check(pinned is not None, "release-desktop.yml 里找不到 win32-x64 的固定 sha")
    t.check(got == pinned, f"便携包内置内核 sha {str(got)[:12]} ≠ 固定值 {pinned[:12]}")
    if loose_sha:
        t.check(loose_sha == pinned, f"单独的内核 zip sha {loose_sha[:12]} ≠ 固定值 {pinned[:12]}")
    t.check(any(s.endswith("setup.exe.sig") for s in sigs), "缺少 setup.exe.sig")
    want = t.expect["win"]["authenticode"]
    status = (auth or {}).get("status")
    t.check(status == want, f"Authenticode 状态 {status}，期望 {want}")
    t.note(summary=f"内置内核 sha 与固定值一致；.sig 齐全；Authenticode {status}")


def _ver(s) -> tuple:
    m = re.match(r"v?(\d+)\.(\d+)\.(\d+)", str(s or ""))
    return tuple(int(x) for x in m.groups()) if m else ()


def _get_json(url: str):
    """Read-only GET of a public manifest. (status, json or None)."""
    import json
    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": "rdqa-readonly"})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            body = r.read()
            st = r.status
    except Exception as e:  # noqa: BLE001
        return getattr(e, "code", str(e)[:80]), None
    try:
        return st, json.loads(body) if body else None
    except ValueError:
        return st, None


@case("PKG-04", "P1", "identifier；内置内核版本不低于线上 stable；测试包没动更新通道（只读查询线上清单）",
      plat="both", phase="pkg", order=4, timeout=300)
def pkg04(t):
    import plistlib
    pkg, plat = t.run.pkg, t.plat
    frag = pkg.fragment(plat)
    zpath = pkg.local_zip(plat)
    ident = None
    with zipfile.ZipFile(zpath) as z:
        if plat == "mac":
            n = next(x for x in z.namelist() if x.endswith(".app/Contents/Info.plist") and x.count(".app/") == 1)
            ident = plistlib.loads(z.read(n)).get("CFBundleIdentifier")
        else:
            n = next(x for x in z.namelist() if x.lower().endswith("/hermes agent cn desktop.exe") or x.lower() == "hermes agent cn desktop.exe")
            with z.open(n) as f:
                data = f.read()
            ident = "cn.org.hermesagent.desktop" if b"cn.org.hermesagent.desktop" in data else None
    sha = pkg.desktop_sha
    repo = SITE["host_desktop_repo"]
    wf = execs.host(f"cd ~/{repo} && git show {sha}:.github/workflows/release-desktop.yml", timeout=60)
    uc = execs.host(f"cd ~/{repo} && git show {sha}:src/update_config.rs", timeout=60)
    du = execs.host(f"cd ~/{repo} && git show {sha}:src/commands/desktop_update.rs", timeout=60)
    baked = [k for k in ("HERMES_RUNTIME_UPDATE_BASE_URL_DEFAULT", "HERMES_RUNTIME_UPDATE_CHANNEL_DEFAULT",
                         "HERMES_RUNTIME_UPDATE_MANIFEST_URL") if k in wf]
    chan_ok = ('DEFAULT_CHANNEL: &str = "stable"' in uc
               and 'DEFAULT_RUNTIME_BASE_URL: &str = "https://desktop.hermesagent.org.cn/runtime"' in uc
               and '"https://desktop.hermesagent.org.cn/latest.json"' in du)
    rt_plat = f"darwin-{pkgs.MAC_ARCH}" if plat == "mac" else "win32-x64"
    st_rt, rt = _get_json(f"https://desktop.hermesagent.org.cn/runtime/stable-{rt_plat}.json")
    st_dl, latest = _get_json("https://desktop.hermesagent.org.cn/latest.json")
    online_rt = (rt or {}).get("runtimeVersion") or (rt or {}).get("version")
    bundled = frag.get("bundledRuntimeVersion")
    t.save("env.json", {"identifier": ident, "baked_overrides": baked, "channel_defaults_ok": chan_ok,
                        "online_runtime": {"status": st_rt, "version": online_rt},
                        "online_desktop": {"status": st_dl, "version": (latest or {}).get("version")}, "bundled_runtime": bundled})
    t.note(identifier=ident, bundled_runtime=bundled, online_runtime=online_rt, online_runtime_status=st_rt,
           online_desktop=(latest or {}).get("version"), baked_overrides=baked)
    t.check(ident == t.expect.get("identifier", "cn.org.hermesagent.desktop"), f"identifier={ident}")
    t.check(not baked, f"打包流程烘进了更新地址或通道：{baked}")
    t.check(chan_ok, "默认更新通道或清单地址被改过（update_config.rs / desktop_update.rs）")
    if online_rt:
        t.check(_ver(bundled) >= _ver(online_rt), f"内置内核 {bundled} 低于线上 stable {online_rt}（会静默降级）")
    t.check(_ver(pkg.version) >= _ver((latest or {}).get("version")), f"包版本 {pkg.version} 低于线上 {(latest or {}).get('version')}")
    rt_txt = f"线上 stable 内核 {online_rt}" if online_rt else f"线上没有 stable 内核清单（HTTP {st_rt}）"
    t.note(summary=f"identifier {ident}；内置内核 {bundled}，{rt_txt}；线上桌面版 {(latest or {}).get('version')}；更新通道是默认 stable")


@case("MAC-02", "P1", "便携 App 的副本加上 quarantine 属性后，spctl 评估通过（实际启动会弹 Gatekeeper 对话框，放人工清单）",
      plat="mac", phase="pkg", order=5, timeout=600)
def mac02(t):
    if t.ex.name != "a7":
        t.skip("只在控制端 A7 上评估")
    zpath = t.run.pkg.local_zip("mac")
    work = Path(tempfile.mkdtemp(prefix="rdqa-mac02-", dir=str(Path.home() / ".cache" / "hermes-qa")))
    try:
        subprocess.run(["ditto", "-x", "-k", str(zpath), str(work)], check=True, timeout=300)
        app = next(work.rglob("*.app"), None)
        t.check(app is not None, "zip 里没有 .app")
        q = f"0081;{int(time.time()):x};Safari;"
        subprocess.run(["xattr", "-w", "com.apple.quarantine", q, str(app)], check=True, timeout=30)
        has_q = subprocess.run(["xattr", "-p", "com.apple.quarantine", str(app)], capture_output=True, text=True).returncode == 0
        r = subprocess.run(["spctl", "-a", "-t", "exec", "-vv", str(app)], capture_output=True, text=True, timeout=300)
        out = (r.stdout + r.stderr).replace(str(work), "<tmp>")
    finally:
        shutil.rmtree(work, ignore_errors=True)
    t.save("spctl.txt", out)
    t.note(quarantined=has_q, rc=r.returncode, spctl=out.strip()[-300:])
    t.check(has_q, "没能给副本加上 quarantine 属性")
    t.check(r.returncode == 0 and "accepted" in out, f"spctl 不通过：{out.strip()[-200:]}")
    src = re.search(r"source=([^\n]+)", out)
    t.note(summary=f"加了 quarantine 的副本 spctl 通过（{src.group(1).strip() if src else 'accepted'}）；实际启动见人工清单")
