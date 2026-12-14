"""Minimal stdlib WebSocket client for the kernel's /api/ws JSON-RPC (Python >= 3.9, no deps).

Used on the executor side (inside the agent) to talk to the kernel the App started:
seeding data on the previous release, and API-level checks that do not need the page.
"""
from __future__ import annotations

import base64
import json
import os
import socket
import struct
import time


class WSError(Exception):
    pass


class WS:
    def __init__(self, host: str, port: int, path: str, timeout: float = 10.0):
        self.sock = socket.create_connection((host, port), timeout=timeout)
        key = base64.b64encode(os.urandom(16)).decode()
        req = (f"GET {path} HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
               f"Sec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\nOrigin: http://{host}:{port}\r\n\r\n")
        self.sock.sendall(req.encode())
        head = b""
        while b"\r\n\r\n" not in head:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise WSError("handshake: connection closed")
            head += chunk
        status = head.split(b"\r\n", 1)[0].decode(errors="replace")
        if " 101 " not in status:
            raise WSError("handshake: " + status)
        self.buf = head.split(b"\r\n\r\n", 1)[1]

    def _read(self, n: int) -> bytes:
        while len(self.buf) < n:
            chunk = self.sock.recv(65536)
            if not chunk:
                raise WSError("connection closed")
            self.buf += chunk
        out, self.buf = self.buf[:n], self.buf[n:]
        return out

    def send(self, text: str, opcode: int = 1) -> None:
        data = text.encode() if isinstance(text, str) else text
        mask = os.urandom(4)
        n = len(data)
        if n < 126:
            hdr = struct.pack("!BB", 0x80 | opcode, 0x80 | n)
        elif n < 65536:
            hdr = struct.pack("!BBH", 0x80 | opcode, 0x80 | 126, n)
        else:
            hdr = struct.pack("!BBQ", 0x80 | opcode, 0x80 | 127, n)
        self.sock.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

    def recv(self, timeout: float) -> str | None:
        """One text message, or None on timeout."""
        self.sock.settimeout(timeout)
        parts = b""
        try:
            while True:
                b1, b2 = self._read(2)
                fin, op = b1 & 0x80, b1 & 0x0F
                n = b2 & 0x7F
                if n == 126:
                    n = struct.unpack("!H", self._read(2))[0]
                elif n == 127:
                    n = struct.unpack("!Q", self._read(8))[0]
                mask = self._read(4) if b2 & 0x80 else None
                data = self._read(n)
                if mask:
                    data = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
                if op == 9:
                    self.send(data, opcode=10)
                    continue
                if op == 10:
                    continue
                if op == 8:
                    raise WSError("closed by server")
                parts += data
                if fin:
                    return parts.decode("utf-8", "replace")
        except socket.timeout:
            return None

    def close(self):
        try:
            self.send(b"", opcode=8)
        except OSError:
            pass
        self.sock.close()


class RPC:
    """JSON-RPC over /api/ws. Server requests (approvals) get `answer`."""

    def __init__(self, port: int, token: str, answer: dict | None = None):
        self.ws = None
        last = None
        for _ in range(60):
            try:
                self.ws = WS("127.0.0.1", port, f"/api/ws?token={token}")
                break
            except (OSError, WSError) as e:
                last = e
                time.sleep(1)
        if self.ws is None:
            raise WSError(f"ws connect failed: {last}")
        self.nid = 0
        self.events: list = []
        self.server_requests: list = []
        self.answer = answer or {"approved": True, "choice": "once"}

    def _pump(self, timeout: float):
        raw = self.ws.recv(timeout)
        if raw is None:
            return None
        try:
            m = json.loads(raw)
        except ValueError:
            return None
        if m.get("method") and "id" in m:  # server -> client request
            self.server_requests.append({"method": m["method"], "params": str(m.get("params"))[:300]})
            self.ws.send(json.dumps({"jsonrpc": "2.0", "id": m["id"], "result": self.answer}))
            return None
        if m.get("method") == "event":
            ev = m.get("params") or {}
            ev["_t"] = time.time()
            self.events.append(ev)
            return None
        return m

    def call(self, method: str, params: dict, timeout: float = 120):
        self.nid += 1
        i = f"q{self.nid}"
        t0 = time.time()
        self.ws.send(json.dumps({"jsonrpc": "2.0", "id": i, "method": method, "params": params}))
        while time.time() - t0 < timeout:
            m = self._pump(max(0.2, min(5, timeout - (time.time() - t0))))
            if m and m.get("id") == i:
                m["_ms"] = round((time.time() - t0) * 1000)
                return m
        raise WSError(f"{method}: no reply in {timeout}s")

    def prompt(self, sid: str, text: str, expect: str = "", timeout: float = 240) -> dict:
        n0 = len(self.events)
        t0 = time.time()
        r = self.call("prompt.submit", {"session_id": sid, "text": text}, 60)
        done = None
        first = None
        while time.time() - t0 < timeout and not done:
            self._pump(2)
            for ev in self.events[n0:]:
                if ev.get("session_id") not in (None, sid):
                    continue
                ty = ev.get("type", "")
                if first is None and ty.endswith(".delta"):
                    first = ev["_t"] - t0
                if ty in ("message.complete", "error"):
                    done = ev
        payload = json.dumps((done or {}).get("payload") or {}, ensure_ascii=False)
        deltas = sum(1 for ev in self.events[n0:] if ev.get("type") == "message.delta" and ev.get("session_id") in (None, sid))
        types = sorted({ev.get("type", "") for ev in self.events[n0:]})
        return {"ok": bool(done) and (not expect or expect in payload), "final": (done or {}).get("type"),
                "deltas": deltas, "first_s": first and round(first, 2), "total_s": round(time.time() - t0, 1),
                "rpc_error": r.get("error"), "text": payload[:1500], "event_types": types}

    def close(self):
        self.ws.close()
