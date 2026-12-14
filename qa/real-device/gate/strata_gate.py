#!/usr/bin/env python3
"""Strata gate: the only process that holds the Strata API key.

Runs on the host (Mac Studio). Listens on 127.0.0.1 only, one port per
executor (each reaches it through an ssh tunnel), injects the
Authorization header, serialises requests to the single-GPU model, rewrites
model aliases, can inject faults, and logs per-request metadata (never the key,
never message text).

Usage:
  strata_gate.py --key-file ~/.cache/hermes-qa/strata.key \
      --listen a7=28080 --listen win=28081 --listen mb=28082 \
      --admin 28089 --log ~/.cache/hermes-qa/rdqa/gate/gate.jsonl \
      --upstream http://<strata-host>:<port> --model <served model id> [--concurrency 1]

Admin (127.0.0.1:<admin> only):
  GET  /__stats                       counters per executor
  POST /__fault {"mode":"503"|"cut"|"delay","count":1,"executor":"a7","delay":5}
  POST /__concurrency {"value":2}
  POST /__mark {"run":"...","case":"..."}  tag following log lines
"""
from __future__ import annotations

import argparse
import http.client
import json
import re
import os
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ALIASES = {"rdqa-strata": None, "rdqa-strata-2": None}  # None -> real model
BROKEN = "rdqa-broken"     # 503: the provider is down for now (the kernel retries it as transient)
MISSING = "rdqa-missing"   # listed, but chat answers 404 model_not_found (pickable in the UI; not retried by the kernel)


class Gate:
    def __init__(self, key: str, upstream: str, real_model: str, concurrency: int, log_path: str):
        self._key = key
        u = urllib.parse.urlsplit(upstream)
        self.host, self.port = u.hostname, u.port or 80
        self.real_model = real_model
        self.lock = threading.Lock()
        self.cond = threading.Condition(self.lock)
        self.limit = max(1, min(2, concurrency))
        self.active = 0
        self.faults: list[dict] = []
        self.mark: dict = {}
        self.watch: dict = {}   # executor -> needles whose presence (not text) is logged
        self.stats: dict = {}
        self.ring: list = []
        os.makedirs(os.path.dirname(os.path.abspath(log_path)), exist_ok=True)
        self.log_f = open(log_path, "a", buffering=1, encoding="utf-8")

    # --- concurrency -----------------------------------------------------
    def acquire(self, timeout: float = 900.0) -> float:
        t0 = time.time()
        with self.cond:
            while self.active >= self.limit:
                left = timeout - (time.time() - t0)
                if left <= 0:
                    raise TimeoutError("gate queue timeout")
                self.cond.wait(left)
            self.active += 1
        return time.time() - t0

    def release(self) -> None:
        with self.cond:
            self.active -= 1
            self.cond.notify_all()

    def take_fault(self, executor: str) -> dict | None:
        with self.lock:
            for f in self.faults:
                if f.get("executor") in (None, executor) and f.get("count", 1) > 0:
                    f["count"] = f.get("count", 1) - 1
                    if f["count"] <= 0:
                        self.faults.remove(f)
                    return dict(f)
        return None

    def log(self, rec: dict) -> None:
        rec.update(self.mark)
        self.log_f.write(json.dumps(rec, ensure_ascii=False) + "\n")
        with self.lock:
            self.ring.append(dict(rec))
            del self.ring[:-5000]
        ex = rec.get("executor", "?")
        with self.lock:
            s = self.stats.setdefault(ex, {"requests": 0, "errors": 0, "tokens": 0})
            s["requests"] += 1
            if rec.get("status", 0) >= 400 or rec.get("error"):
                s["errors"] += 1
            s["tokens"] += int((rec.get("usage") or {}).get("total_tokens") or 0)

    def upstream_conn(self, timeout: float = 600.0) -> http.client.HTTPConnection:
        return http.client.HTTPConnection(self.host, self.port, timeout=timeout)

    def auth(self) -> str:
        return "Bearer " + self._key


CONTENT_RX = re.compile(rb'"content":\s*"(?!")')
TOOLNAME_RX = re.compile(rb'"function":\s*\{\s*"name":\s*"([^"]+)"')


def _tool_names(body: dict) -> list:
    out = []
    for t in body.get("tools") or []:
        if isinstance(t, dict):
            f = t.get("function") if isinstance(t.get("function"), dict) else t
            if f.get("name"):
                out.append(str(f["name"])[:80])
    return sorted(out)


def summarize_request(body: dict, needles: list | None = None) -> dict:
    """What the log keeps of a request: sizes, parameters, offered tool names, and for each watched needle
    (a test marker or a skill/tool name set by a case) only whether it occurs. Never message text."""
    msgs = body.get("messages") or []
    chars = 0
    texts = []
    for m in msgs:
        c = m.get("content")
        if isinstance(c, str):
            chars += len(c)
            texts.append(c)
        elif isinstance(c, list):
            chars += sum(len(p.get("text", "")) for p in c if isinstance(p, dict))
            texts.extend(str(p.get("text", "")) for p in c if isinstance(p, dict))
    out = {
        "model": body.get("model"),
        "stream": bool(body.get("stream")),
        "messages": len(msgs),
        "chars": chars,
        "tools": len(body.get("tools") or []),
        "max_tokens": body.get("max_tokens") or body.get("max_completion_tokens"),
        "keys": sorted(k for k in body.keys() if k not in ("messages", "tools")),
    }
    for k in ("reasoning_effort", "reasoning", "thinking", "temperature", "tool_choice"):
        if k in body:
            v = body[k]
            out[k] = v if isinstance(v, (str, int, float, bool)) or v is None else json.dumps(v)[:200]
    eb = body.get("extra_body")
    if isinstance(eb, dict):
        out["extra_body_keys"] = sorted(eb.keys())
    out["offered"] = _tool_names(body)
    if needles:
        hay = "\n".join(texts) + "\n" + json.dumps(body.get("tools") or [], ensure_ascii=False)
        out["watch"] = {n: n in hay for n in needles}
    return out


def make_handler(gate: Gate, executor: str):
    class H(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):  # quiet
            pass

        def _json(self, code: int, obj) -> None:
            b = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def _chunk(self, data: bytes) -> None:
            self.wfile.write(b"%x\r\n" % len(data) + data + b"\r\n")
            self.wfile.flush()

        def do_GET(self):
            if self.path.rstrip("/").endswith("/models"):
                data = [{"id": a, "object": "model", "owned_by": "rdqa", "context_length": 262144}
                        for a in (*ALIASES, BROKEN, MISSING)]
                return self._json(200, {"object": "list", "data": data})
            return self._json(404, {"error": "not found"})

        def do_POST(self):
            n = int(self.headers.get("content-length") or 0)
            raw = self.rfile.read(n) if n else b""
            t0 = time.time()
            rec = {"t": round(t0, 3), "executor": executor, "path": self.path}
            try:
                body = json.loads(raw or b"{}")
            except ValueError:
                rec.update(status=400, error="bad json")
                gate.log(rec)
                return self._json(400, {"error": {"message": "bad json"}})
            with gate.lock:
                needles = list(gate.watch.get(executor) or [])
            rec.update(summarize_request(body, needles))
            alias = body.get("model") or ""
            if alias == MISSING:
                rec.update(status=404, error="missing alias")
                gate.log(rec)
                return self._json(404, {"error": {"message": f"The model `{MISSING}` does not exist", "type": "invalid_request_error",
                                                  "code": "model_not_found"}})
            if alias == BROKEN:
                rec.update(status=503, error="broken alias")
                gate.log(rec)
                return self._json(503, {"error": {"message": "rdqa-broken: service unavailable (injected)"}})
            fault = gate.take_fault(executor)
            if fault and fault.get("mode") == "503":
                rec.update(status=503, error="fault 503")
                gate.log(rec)
                return self._json(503, {"error": {"message": "injected 503"}})
            if fault and fault.get("mode") == "delay":
                time.sleep(float(fault.get("delay", 5)))
            body["model"] = gate.real_model
            payload = json.dumps(body).encode()
            try:
                rec["queued_s"] = round(gate.acquire(), 3)
            except TimeoutError:
                rec.update(status=503, error="queue timeout")
                gate.log(rec)
                return self._json(503, {"error": {"message": "gate queue timeout"}})
            try:
                self._forward(payload, body, rec, t0, cut=bool(fault and fault.get("mode") == "cut"))
            finally:
                gate.release()
                rec["total_s"] = round(time.time() - t0, 3)
                gate.log(rec)

        def _forward(self, payload: bytes, body: dict, rec: dict, t0: float, cut: bool) -> None:
            conn = gate.upstream_conn()
            try:
                conn.request("POST", self.path, body=payload, headers={
                    "content-type": "application/json",
                    "authorization": gate.auth(),
                    "accept": self.headers.get("accept", "*/*"),
                })
                resp = conn.getresponse()
            except OSError as e:
                rec.update(status=502, error=f"upstream: {type(e).__name__}")
                conn.close()
                return self._json(502, {"error": {"message": "strata unreachable"}})
            rec["status"] = resp.status
            ctype = resp.getheader("content-type", "application/json")
            if not body.get("stream"):
                data = resp.read()
                conn.close()
                try:
                    j = json.loads(data)
                    rec["usage"] = j.get("usage")
                    ch = (j.get("choices") or [{}])[0]
                    msg = ch.get("message") or {}
                    rec["finish"] = ch.get("finish_reason")
                    rec["reasoning"] = bool(msg.get("reasoning_content"))
                    rec["tool_calls"] = len(msg.get("tool_calls") or [])
                except ValueError:
                    pass
                self.send_response(resp.status)
                self.send_header("content-type", ctype)
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_response(resp.status)
            self.send_header("content-type", ctype)
            self.send_header("cache-control", "no-cache")
            self.send_header("transfer-encoding", "chunked")
            self.end_headers()
            first = None
            nbytes = 0
            reasoning = False
            tool_calls = False
            deltas = 0
            names: list = []
            tail = b""
            try:
                while True:
                    data = resp.read1(65536) if hasattr(resp, "read1") else resp.read(4096)
                    if not data:
                        break
                    if first is None:
                        first = time.time() - t0
                    nbytes += len(data)
                    scan = tail + data
                    if b'"reasoning_content":"' in scan or b'"reasoning_content": "' in scan:
                        reasoning = True
                    if b'"tool_calls"' in scan:
                        tool_calls = True
                    if b'"usage"' in scan:
                        try:
                            for line in scan.split(b"\n"):
                                if line.startswith(b"data:") and b'"usage"' in line:
                                    u = json.loads(line[5:].strip()).get("usage")
                                    if u:
                                        rec["usage"] = u
                        except ValueError:
                            pass
                    deltas += len(CONTENT_RX.findall(data))
                    for n in TOOLNAME_RX.findall(scan):
                        n = n.decode("utf-8", "replace")
                        if n not in names:
                            names.append(n)
                    tail = scan[-256:]
                    if cut and nbytes > 400:
                        rec["error"] = "fault cut"
                        self.close_connection = True
                        return  # drop the connection mid-stream
                    self._chunk(data)
                self.wfile.write(b"0\r\n\r\n")
                self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError):
                rec["error"] = "client closed"
            finally:
                conn.close()
                rec.update(ttft_s=round(first, 3) if first is not None else None, bytes=nbytes,
                           reasoning=reasoning, tool_calls=tool_calls, content_deltas=deltas, tool_names=names)

    return H


def make_admin(gate: Gate):
    class A(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *a):
            pass

        def _json(self, code, obj):
            b = json.dumps(obj).encode()
            self.send_response(code)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(b)))
            self.end_headers()
            self.wfile.write(b)

        def do_GET(self):
            if self.path == "/__stats":
                with gate.lock:
                    return self._json(200, {"active": gate.active, "limit": gate.limit,
                                            "faults": gate.faults, "mark": gate.mark, "stats": gate.stats})
            if self.path.startswith("/__log"):
                q = dict(p.split("=", 1) for p in self.path.partition("?")[2].split("&") if "=" in p)
                since = float(q.get("since") or 0)
                ex = q.get("executor")
                with gate.lock:
                    lines = [r for r in gate.ring if r.get("t", 0) >= since and (not ex or r.get("executor") == ex)]
                return self._json(200, {"lines": lines})
            if self.path == "/__health":
                conn = gate.upstream_conn(timeout=10)
                try:
                    conn.request("GET", "/v1/models", headers={"authorization": gate.auth()})
                    r = conn.getresponse()
                    data = r.read()
                    ids = [m.get("id") for m in json.loads(data).get("data", [])] if r.status == 200 else []
                    return self._json(200, {"upstream_status": r.status, "models": ids})
                except (OSError, ValueError) as e:
                    return self._json(200, {"upstream_status": 0, "error": type(e).__name__})
                finally:
                    conn.close()
            return self._json(404, {})

        def do_POST(self):
            n = int(self.headers.get("content-length") or 0)
            try:
                d = json.loads(self.rfile.read(n) or b"{}")
            except ValueError:
                return self._json(400, {})
            with gate.lock:
                if self.path == "/__fault":
                    gate.faults.append({k: d[k] for k in ("mode", "count", "executor", "delay") if k in d})
                elif self.path == "/__concurrency":
                    gate.limit = max(1, min(2, int(d.get("value", 1))))
                elif self.path == "/__watch":
                    ex = str(d.get("executor") or "")
                    gate.watch[ex] = [str(n)[:120] for n in (d.get("needles") or [])[:10] if str(n).strip()]
                elif self.path == "/__mark":
                    gate.mark = {k: str(v) for k, v in d.items() if k in ("run", "case")}
                else:
                    return self._json(404, {})
            return self._json(200, {"ok": True})

    return A


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--key-file", required=True)
    ap.add_argument("--upstream", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--listen", action="append", required=True, help="name=port")
    ap.add_argument("--admin", type=int, default=28089)
    ap.add_argument("--concurrency", type=int, default=1)
    ap.add_argument("--log", required=True)
    ap.add_argument("--pid-file")
    a = ap.parse_args()
    with open(os.path.expanduser(a.key_file), encoding="utf-8") as f:
        key = f.read().strip()
    if not key:
        print("empty key file", file=sys.stderr)
        return 2
    gate = Gate(key, a.upstream, a.model, a.concurrency, os.path.expanduser(a.log))
    del key
    servers = []
    for spec in a.listen:
        name, port = spec.split("=", 1)
        servers.append(Server(("127.0.0.1", int(port)), make_handler(gate, name)))
    servers.append(Server(("127.0.0.1", a.admin), make_admin(gate)))
    for s in servers[:-1]:
        threading.Thread(target=s.serve_forever, daemon=True).start()
    if a.pid_file:
        with open(os.path.expanduser(a.pid_file), "w") as f:
            f.write(str(os.getpid()))
    print("gate up", [s.server_address[1] for s in servers], flush=True)
    try:
        servers[-1].serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
