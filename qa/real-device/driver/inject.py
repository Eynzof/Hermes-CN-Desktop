"""Install a driver-injected copy of the web UI into a runtime root.

The Desktop shell loads its UI from ``<runtime root>/ui/current.json`` when a
hot-updated UI is present. We place the web build of the *same* desktop commit
there, with a small script that long-polls the local driver server
(``driver/page_server.py``) and runs the JavaScript it hands out. The page
keeps its ``hermesui://`` origin, so ``window.__TAURI_INTERNALS__`` behaves as
in the shipped UI. The CSP shipped in tauri.conf.json allows inline scripts and
``connect-src http://127.0.0.1:*``.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
from pathlib import Path

UI_VERSION = "9.9.9-qa"
TELEMETRY = b"https://desktop.hermesagent.org.cn/api/telemetry"
TELEMETRY_OFF = b"http://127.0.0.1:9/telemetry-off"

INJECT_JS = r"""<script>(()=>{if(window.__rdqa)return;
const P="http://127.0.0.1:__PORT__";const R=window.__rdqa={logs:[],errors:[],sid:Math.random().toString(36).slice(2),t0:Date.now()};
for(const k of["log","warn","error"]){const o=console[k];console[k]=(...a)=>{try{R.logs.push([Date.now(),k,a.map(x=>typeof x=="string"?x:(x&&x.message)||JSON.stringify(x)).join(" ").slice(0,500)]);if(R.logs.length>800)R.logs.shift()}catch(_){};o.apply(console,a)}}
addEventListener("error",e=>R.errors.push([Date.now(),String(e.message||e).slice(0,400)]));
addEventListener("unhandledrejection",e=>R.errors.push([Date.now(),"unhandled: "+String((e.reason&&e.reason.message)||e.reason).slice(0,400)]));
const AF=Object.getPrototypeOf(async function(){}).constructor;
(async()=>{for(;;){try{const r=await fetch(P+"/__next?sid="+R.sid+"&href="+encodeURIComponent(location.href)+"&vis="+document.visibilityState,{cache:"no-store"});
if(r.status===200){const c=await r.json();let o=null,err=null;const t=Date.now();try{o=await(new AF(c.js))();if(o===undefined)o=null}catch(e){err=String(e&&e.message?e.name+": "+e.message+"\n"+(e.stack||""):e).slice(0,3000)}
await fetch(P+"/__done",{method:"POST",body:JSON.stringify({id:c.id,o,err,ms:Date.now()-t})})}}catch(_){await new Promise(z=>setTimeout(z,500))}}})();})();</script>"""


def sha256_dir(path: Path) -> str:
    h = hashlib.sha256()
    for p in sorted(path.rglob("*"), key=lambda q: q.relative_to(path).as_posix()):
        if p.is_file():
            h.update(p.relative_to(path).as_posix().encode())
            h.update(hashlib.sha256(p.read_bytes()).digest())
    return h.hexdigest()


def install(runtime_root: Path, dist: Path, port: int) -> dict:
    """Copy ``dist`` into the runtime root's UI dir, inject the driver, point current.json at it."""
    runtime_root = Path(runtime_root)
    dist = Path(dist)
    if not (dist / "index.html").is_file():
        raise FileNotFoundError(f"no index.html in {dist}")
    ui = runtime_root / "ui"
    dest = ui / "versions" / UI_VERSION
    shutil.rmtree(dest, ignore_errors=True)
    shutil.copytree(dist, dest)
    patched = 0
    for js in (dest / "assets").glob("*.js"):
        b = js.read_bytes()
        if TELEMETRY in b:
            js.write_bytes(b.replace(TELEMETRY, TELEMETRY_OFF))
            patched += 1
    idx = dest / "index.html"
    html = idx.read_text(encoding="utf-8")
    if "<head>" not in html:
        raise ValueError("index.html has no <head>")
    idx.write_text(html.replace("<head>", "<head>" + INJECT_JS.replace("__PORT__", str(port)), 1), encoding="utf-8")
    current = {
        "schemaVersion": 1,
        "uiVersion": UI_VERSION,
        "appVersionFloor": "0.9.0",
        "channel": "stable",
        "path": str(dest),
        "sha256": "0" * 64,
        "source": "qa",
        "installedAt": "2026-12-14T00:00:00Z",
        "previousUiVersion": None,
    }
    ui.mkdir(parents=True, exist_ok=True)
    (ui / "current.json").write_text(json.dumps(current), encoding="utf-8")
    return {"dist_sha256": sha256_dir(dist), "telemetry_patched": patched, "path": str(dest)}


def remove(runtime_root: Path) -> None:
    """Back to the UI embedded in the binary."""
    ui = Path(runtime_root) / "ui"
    for p in (ui / "current.json", ui / "versions" / UI_VERSION):
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        elif p.exists():
            os.remove(p)
