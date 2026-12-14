"""Driver server the injected page script talks to (127.0.0.1 only).

Page side:   GET /__next (long poll, 204 when idle)   POST /__done
Controller:  POST /__run  body = async JS function body, header X-Timeout (s)
             GET  /__ping -> last poll time / href / sid

Run standalone:  python3 page_server.py PORT
or embed:        srv = start(PORT); srv.run_js("return document.title")
"""
from __future__ import annotations

import json
import queue
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Driver:
    def __init__(self) -> None:
        self.cmds: "queue.Queue[dict]" = queue.Queue()
        self.res: dict = {}
        self.ev: dict = {}
        self.last_poll = 0.0
        self.href = ""
        self.sid = ""
        self.polls = 0

    def run_js(self, js: str, timeout: float = 60.0) -> dict:
        i = uuid.uuid4().hex
        e = threading.Event()
        self.ev[i] = e
        t = time.time()
        self.cmds.put({"id": i, "js": js})
        ok = e.wait(timeout)
        self.ev.pop(i, None)
        if not ok:
            # drop the command if it is still queued, so a late page does not run it
            keep = []
            while True:
                try:
                    c = self.cmds.get_nowait()
                except queue.Empty:
                    break
                if c["id"] != i:
                    keep.append(c)
            for c in keep:
                self.cmds.put(c)
            return {"ok": False, "err": "TIMEOUT", "value": None, "wall_ms": int((time.time() - t) * 1000)}
        r = self.res.pop(i, {})
        return {"ok": r.get("err") is None, "value": r.get("o"), "err": r.get("err"),
                "ms": r.get("ms"), "wall_ms": int((time.time() - t) * 1000)}

    def alive(self, within: float = 30.0) -> bool:
        return time.time() - self.last_poll < within


def make_handler(drv: Driver):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def out(self, code: int, body: bytes = b"", ctype: str = "application/json") -> None:
            self.send_response(code)
            self.send_header("access-control-allow-origin", "*")
            self.send_header("cache-control", "no-store")
            self.send_header("content-type", ctype)
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def do_OPTIONS(self):
            self.send_response(204)
            self.send_header("access-control-allow-origin", "*")
            self.send_header("access-control-allow-methods", "GET, POST")
            self.send_header("access-control-allow-headers", "*")
            self.send_header("content-length", "0")
            self.end_headers()

        def do_GET(self):
            path, _, qs = self.path.partition("?")
            if path == "/__next":
                q = dict(p.split("=", 1) for p in qs.split("&") if "=" in p)
                drv.last_poll = time.time()
                drv.polls += 1
                drv.sid = q.get("sid", "")
                from urllib.parse import unquote
                drv.href = unquote(q.get("href", ""))
                try:
                    c = drv.cmds.get(timeout=15)
                except queue.Empty:
                    return self.out(204)
                try:
                    return self.out(200, json.dumps(c).encode())
                except OSError:
                    drv.cmds.put(c)
                    return None
            if path == "/__ping":
                return self.out(200, json.dumps({"last_poll": drv.last_poll, "age": time.time() - drv.last_poll,
                                                 "href": drv.href, "sid": drv.sid, "polls": drv.polls}).encode())
            return self.out(404)

        def do_POST(self):
            n = int(self.headers.get("content-length") or 0)
            b = self.rfile.read(n) if n else b""
            if self.path == "/__done":
                try:
                    d = json.loads(b)
                except ValueError:
                    return self.out(400)
                drv.res[d.get("id")] = d
                e = drv.ev.get(d.get("id"))
                if e:
                    e.set()
                return self.out(200, b"{}")
            if self.path == "/__run":
                timeout = float(self.headers.get("x-timeout") or 60)
                r = drv.run_js(b.decode("utf-8"), timeout)
                return self.out(200, json.dumps(r, ensure_ascii=False).encode())
            return self.out(404)

    return H


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def start(port: int) -> Driver:
    drv = Driver()
    srv = Server(("127.0.0.1", port), make_handler(drv))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    drv.server = srv  # type: ignore[attr-defined]
    return drv


if __name__ == "__main__":
    d = start(int(sys.argv[1]))
    print("driver up", sys.argv[1], flush=True)
    while True:
        time.sleep(3600)
