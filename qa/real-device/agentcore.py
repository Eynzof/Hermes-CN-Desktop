"""Platform-neutral half of an executor agent (stdlib only, Python >= 3.9).

An agent runs on the machine under test (controller VM, remote mac, Windows) and owns one
run directory. The controller sends it operations ({"op": ..., ...}) and gets
JSON back. This module implements the operations that do not depend on the
OS: the page driver, kernel API calls, and file access confined to the run
directory. ``mac/agent.py`` and ``win/agent.py`` add launch/quit/process ops.
"""
from __future__ import annotations

import base64
import hashlib
import json
import os
import shutil
import sys
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from driver import inject, page_server  # noqa: E402
from lib import wsrpc  # noqa: E402

NOPROXY = urllib.request.build_opener(urllib.request.ProxyHandler({}))


class Core:
    platform = "?"

    def __init__(self, run: str, api_port: int = 29120, drv_port: int = 29545):
        self.run = Path(run).resolve()
        self.api_port = int(api_port)
        self.drv_port = int(drv_port)
        self.token = ""
        self.driver = None  # page_server.Driver
        self.marks: list = []

    # ------------------------------------------------------------ helpers
    def inside(self, p: str) -> Path:
        q = Path(p)
        if not q.is_absolute():
            q = self.run / q
        q = q.resolve()
        if q != self.run and self.run not in q.parents:
            raise PermissionError(f"path outside run dir: {p}")
        return q

    def ensure_driver(self) -> None:
        if self.driver is None:
            self.driver = page_server.start(self.drv_port)

    # ------------------------------------------------------------ ops
    def op_hello(self, a):
        return {"platform": self.platform, "python": sys.version.split()[0], "run": str(self.run),
                "pid": os.getpid(), "time": time.time()}

    def op_inject(self, a):
        self.ensure_driver()
        return inject.install(self.inside(a["rt"]), self.inside(a["dist"]), self.drv_port)

    def op_uninject(self, a):
        inject.remove(self.inside(a["rt"]))
        return True

    def reveal(self) -> bool:
        """Platform hook: bring our own app window forward when the page is suspended. Default: nothing."""
        return False

    def _page_asleep(self) -> bool:
        d = self.driver
        return bool(d and d.last_poll and (d.vis == "hidden" or time.time() - d.last_poll > 20))

    def _wake_page(self, wait: float = 8.0) -> bool:
        if not self.reveal():
            return False
        t0 = time.time()
        while time.time() - t0 < wait:
            if self.driver.last_poll > t0 and self.driver.vis != "hidden":
                return True
            time.sleep(0.2)
        return False

    def op_js(self, a):
        self.ensure_driver()
        woke = self._wake_page() if self._page_asleep() else None
        r = self.driver.run_js(a["code"], float(a.get("t", 60)))
        if not r.get("ok") and str(r.get("err") or "").startswith("TIMEOUT") and not r.get("delivered") and self._page_asleep():
            # the page went to sleep before it took the command: wake it and run the command once more
            woke = self._wake_page()
            if woke:
                r = self.driver.run_js(a["code"], float(a.get("t", 60)))
        if woke is not None:
            r["woke_page"] = woke
        return r

    def op_page(self, a):
        self.ensure_driver()
        d = self.driver
        return {"alive": d.alive(float(a.get("within", 30))), "age": time.time() - d.last_poll if d.last_poll else None,
                "href": d.href, "sid": d.sid, "polls": d.polls, "vis": d.vis,
                "hidden_s": round(time.time() - d.hidden_since, 1) if d.hidden_since else 0}

    def op_api(self, a):
        url = f"http://127.0.0.1:{self.api_port}{a['path']}"
        data = None
        if a.get("body") is not None:
            data = json.dumps(a["body"]).encode()
        req = urllib.request.Request(url, data=data, method=a.get("method") or ("POST" if data else "GET"))
        req.add_header("content-type", "application/json")
        tok = a.get("token") or self.token  # an explicit token: e.g. the previous launch's, after a crash
        if a.get("auth", True) and tok:
            req.add_header("Authorization", "Bearer " + tok)
            req.add_header("X-Hermes-Session-Token", tok)
        t = time.time()
        try:
            with NOPROXY.open(req, timeout=float(a.get("t", 20))) as r:
                raw = r.read()
                status = r.status
        except urllib.error.HTTPError as e:
            raw, status = e.read(), e.code
        except (OSError, urllib.error.URLError) as e:
            return {"status": 0, "error": type(e).__name__ + ": " + str(e)[:200], "ms": int((time.time() - t) * 1000)}
        try:
            body = json.loads(raw)
        except ValueError:
            body = raw.decode("utf-8", "replace")[:20000]
        return {"status": status, "json": body, "ms": int((time.time() - t) * 1000)}

    def op_read(self, a):
        p = self.inside(a["path"])
        if not p.exists():
            return None
        b = p.read_bytes()
        limit = int(a.get("max", 200000))
        tail = bool(a.get("tail"))
        b = b[-limit:] if tail else b[:limit]
        if a.get("binary"):
            return base64.b64encode(b).decode()
        return b.decode("utf-8", "replace")

    def op_write(self, a):
        p = self.inside(a["path"])
        p.parent.mkdir(parents=True, exist_ok=True)
        if "b64" in a:
            p.write_bytes(base64.b64decode(a["b64"]))
        else:
            p.write_text(a["text"], encoding="utf-8")
        return {"path": str(p), "bytes": p.stat().st_size}

    def op_stat(self, a):
        out = {}
        for s in a["paths"]:
            p = self.inside(s)
            if not p.exists():
                out[s] = None
                continue
            st = p.stat()
            d = {"dir": p.is_dir(), "size": st.st_size, "mtime": st.st_mtime}
            if p.is_file() and a.get("hash") and st.st_size < 50_000_000:
                d["sha256"] = hashlib.sha256(p.read_bytes()).hexdigest()
            out[s] = d
        return out

    def op_zipscan(self, a):
        """List a zip and count needle / regex hits per member. Never returns member content."""
        import re
        import zipfile
        p = self.inside(a["path"])
        needles = [str(n).encode() for n in a.get("needles") or []]
        regs = [re.compile(str(r).encode()) for r in a.get("regex") or []]
        out = {"names": [], "hits": []}
        with zipfile.ZipFile(p) as z:
            for info in z.infolist():
                out["names"].append([info.filename, info.file_size])
                if info.is_dir() or info.file_size > 50_000_000:
                    continue
                b = z.read(info)
                for i, n in enumerate(needles):
                    if n and n in b:
                        out["hits"].append({"member": info.filename, "needle": i})
                for r in regs:
                    k = len(r.findall(b))
                    if k:
                        out["hits"].append({"member": info.filename, "regex": r.pattern.decode(), "count": k})
        return out

    def op_ls(self, a):
        p = self.inside(a["path"])
        if not p.is_dir():
            return None
        depth = int(a.get("depth", 1))
        out = []
        base = len(p.parts)
        for q in sorted(p.rglob("*")):
            if len(q.parts) - base > depth:
                continue
            try:
                st = q.lstat()
            except OSError:
                continue
            out.append([str(q.relative_to(p)), "d" if q.is_dir() else st.st_size])
            if len(out) > 5000:
                break
        return out

    def op_rm(self, a):
        p = self.inside(a["path"])
        if p == self.run:
            raise PermissionError("refusing to delete the run dir itself")
        if p.is_dir():
            shutil.rmtree(p, ignore_errors=True)
        elif p.exists():
            p.unlink()
        return True

    def op_mark(self, a):
        self.marks.append((time.time(), a.get("label", "")))
        return time.time()

    def op_sleep(self, a):
        time.sleep(float(a.get("s", 1)))
        return True

    # ------------------------------------------------------------ dispatch
    def op_ws(self, a):
        """Run a short script of JSON-RPC steps on one /api/ws connection.

        steps: {"do": "create", "cwd"} | {"do": "resume", "sid"} | {"do": "model", "value"}
               | {"do": "prompt", "text", "expect", "timeout"} | {"do": "call", "method", "params"}
        """
        rpc = wsrpc.RPC(int(a.get("port") or self.api_port), a.get("token") or self.token, a.get("answer"))
        out, sid = [], a.get("sid")
        try:
            for st in a["steps"]:
                d = st["do"]
                if d == "create":
                    r = rpc.call("session.create", {"cwd": st.get("cwd") or str(self.run)}, 120)
                    sid = ((r.get("result") or {}).get("session_id"))
                    out.append({"do": d, "sid": sid, "ms": r["_ms"], "error": r.get("error")})
                elif d == "resume":
                    r = rpc.call("session.resume", {"session_id": st["sid"]}, 120)
                    res = r.get("result") or {}
                    sid = res.get("session_id") or st["sid"]
                    out.append({"do": d, "sid": sid, "resumed": res.get("resumed"), "ms": r["_ms"], "error": r.get("error")})
                elif d == "model":
                    r = rpc.call("config.set", {"session_id": sid, "key": "model", "value": st["value"]}, 120)
                    out.append({"do": d, "ms": r["_ms"], "error": r.get("error")})
                elif d == "prompt":
                    r = rpc.prompt(sid, st["text"], st.get("expect", ""), float(st.get("timeout", 240)))
                    r.update(do=d, sid=sid)
                    out.append(r)
                elif d == "call":
                    r = rpc.call(st["method"], st.get("params") or {}, float(st.get("timeout", 60)))
                    out.append({"do": d, "method": st["method"], "result": r.get("result"), "error": r.get("error"), "ms": r["_ms"]})
            return {"sid": sid, "steps": out, "server_requests": rpc.server_requests}
        finally:
            rpc.close()

    def op_ports(self, a):
        """Which of these 127.0.0.1 TCP ports still accept connections."""
        import socket
        out = {}
        for port in a["ports"]:
            s = socket.socket()
            s.settimeout(1)
            try:
                s.connect(("127.0.0.1", int(port)))
                out[str(port)] = "open"
            except OSError:
                out[str(port)] = "closed"
            finally:
                s.close()
        return out

    def op_snap(self, a):
        """Metadata of every file under a dir in the run: {rel: [size, mtime, mode]}. Never reads content."""
        root = self.inside(a["path"])
        if not root.exists():
            return None
        out = {}
        for dp, dns, fns in os.walk(root):
            for n in dns + fns:
                p = Path(dp) / n
                try:
                    st = p.lstat()
                except OSError:
                    continue
                out[str(p.relative_to(root))] = [st.st_size if n in fns else -1, round(st.st_mtime, 3), oct(st.st_mode & 0o7777)]
        return out

    def op_port_open(self, a):
        """Does something accept TCP connections on 127.0.0.1:<port> right now?"""
        import socket
        try:
            with socket.create_connection(("127.0.0.1", int(a["port"])), timeout=float(a.get("t", 2))):
                return True
        except OSError:
            return False

    def op_token(self, a):
        """The session token of the current launch (made by this harness for the test, not a user secret)."""
        return self.token

    def op_webhook(self, a):
        """POST a generic-HMAC-V2 signed JSON body to the gateway's webhook listener on loopback."""
        import hmac
        body = json.dumps(a["body"], ensure_ascii=False).encode()
        ts = str(int(time.time()))
        sig = hmac.new(a["secret"].encode(), ts.encode() + b"." + body, hashlib.sha256).hexdigest()
        rid = a.get("delivery") or ("rdqa-" + ts + "-" + hashlib.sha256(body).hexdigest()[:8])

        def send(host):
            req = urllib.request.Request(f"http://{host}:{int(a['port'])}/webhooks/{a['route']}", data=body, method="POST")
            req.add_header("content-type", "application/json")
            req.add_header("X-Webhook-Timestamp", ts)
            req.add_header("X-Webhook-Signature-V2", sig)
            req.add_header("X-Request-ID", rid)
            t = time.time()
            try:
                with NOPROXY.open(req, timeout=float(a.get("t", 20))) as r:
                    raw, status = r.read(), r.status
            except urllib.error.HTTPError as e:
                raw, status = e.read(), e.code
            except (OSError, urllib.error.URLError) as e:
                return {"status": 0, "error": type(e).__name__ + ": " + str(e)[:200]}
            try:
                out = json.loads(raw)
            except ValueError:
                out = raw.decode("utf-8", "replace")[:2000]
            return {"status": status, "json": out, "ms": int((time.time() - t) * 1000)}
        r = send("127.0.0.1")
        if r["status"] == 0:
            # refused on IPv4: say whether the listener answers on IPv6 loopback (a v6-only socket)
            r["ipv6_loopback"] = send("[::1]")
        return r

    def op_db(self, a):
        """Read-only SQL on a sqlite file inside the run dir."""
        import sqlite3
        p = self.inside(a["path"])
        if not p.exists():
            return {"exists": False}
        con = sqlite3.connect(p.as_uri() + "?mode=ro", uri=True, timeout=10)
        try:
            cur = con.execute(a["sql"], a.get("args") or [])
            cols = [c[0] for c in cur.description or []]
            return {"exists": True, "cols": cols, "rows": [list(r) for r in cur.fetchmany(int(a.get("limit", 500)))]}
        finally:
            con.close()

    def dispatch(self, msg: dict) -> dict:
        op = msg.get("op", "")
        fn = getattr(self, "op_" + op, None)
        t = time.time()
        if fn is None:
            return {"id": msg.get("id"), "ok": False, "err": f"unknown op {op}"}
        try:
            r = fn(msg.get("args") or {})
            return {"id": msg.get("id"), "ok": True, "r": r, "ms": int((time.time() - t) * 1000)}
        except Exception as e:  # report, never crash the agent
            return {"id": msg.get("id"), "ok": False, "err": f"{type(e).__name__}: {e}",
                    "tb": traceback.format_exc()[-1500:], "ms": int((time.time() - t) * 1000)}


def stdio_loop(core: Core, on_exit=None) -> None:
    """One JSON object per line on stdin; one per line on stdout. EOF = controller gone."""
    out = sys.stdout
    sys.stdout = sys.stderr  # keep stray prints off the protocol channel
    try:
        for line in sys.stdin:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            resp = core.dispatch(msg)
            out.write(json.dumps(resp, ensure_ascii=False, default=str) + "\n")
            out.flush()
            if msg.get("op") == "bye":
                break
    finally:
        if on_exit:
            on_exit()
