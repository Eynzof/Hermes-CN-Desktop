"""JSON-lines RPC to an executor agent running as a (possibly ssh-wrapped) subprocess."""
from __future__ import annotations

import itertools
import json
import queue
import subprocess
import threading
import time
from pathlib import Path


class AgentError(RuntimeError):
    pass


class Agent:
    def __init__(self, name: str, argv: list, log_path: Path):
        self.name = name
        self.argv = argv
        log_path.parent.mkdir(parents=True, exist_ok=True)
        self.log = open(log_path, "a", encoding="utf-8", buffering=1)
        self.p = subprocess.Popen(argv, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self.log,
                                  text=True, encoding="utf-8", bufsize=1)
        self.q: "queue.Queue[str]" = queue.Queue()
        self.ids = itertools.count(1)
        self.lock = threading.Lock()
        threading.Thread(target=self._reader, daemon=True).start()

    def _reader(self):
        for line in self.p.stdout:
            self.q.put(line)
        self.q.put("")  # EOF marker

    def call(self, op: str, timeout: float = 120.0, **args):
        with self.lock:
            i = next(self.ids)
            msg = json.dumps({"id": i, "op": op, "args": args}, ensure_ascii=False)
            self.log.write(f"{time.strftime('%H:%M:%S')} > {op} {json.dumps(args, ensure_ascii=False)[:300]}\n")
            try:
                self.p.stdin.write(msg + "\n")
                self.p.stdin.flush()
            except (BrokenPipeError, OSError) as e:
                raise AgentError(f"{self.name}: agent gone ({e})")
            end = time.time() + timeout
            while True:
                left = end - time.time()
                if left <= 0:
                    raise AgentError(f"{self.name}: {op} timed out after {timeout}s")
                try:
                    line = self.q.get(timeout=left)
                except queue.Empty:
                    continue
                if line == "":
                    raise AgentError(f"{self.name}: agent exited (rc={self.p.poll()})")
                try:
                    resp = json.loads(line)
                except ValueError:
                    self.log.write("junk: " + line[:300])
                    continue
                if resp.get("id") != i:
                    continue  # late answer to a call that already timed out
                self.log.write(f"{time.strftime('%H:%M:%S')} < {op} ok={resp.get('ok')} {resp.get('ms')}ms"
                               f"{' ' + str(resp.get('err'))[:300] if not resp.get('ok') else ''}\n")
                if not resp.get("ok"):
                    raise AgentError(f"{self.name}: {op}: {resp.get('err')}")
                return resp.get("r")

    def close(self, timeout: float = 60.0):
        try:
            if self.p.poll() is None:
                self.call("bye", timeout=timeout)
        except AgentError:
            pass
        try:
            self.p.stdin.close()
        except OSError:
            pass
        try:
            self.p.wait(15)
        except subprocess.TimeoutExpired:
            self.p.kill()
