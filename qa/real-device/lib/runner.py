"""Run the selected cases on each executor (executors in parallel, cases in order)."""
from __future__ import annotations

import threading
import time

from . import core


def log(msg: str, f=None):
    line = time.strftime("%H:%M:%S ") + msg
    print(line, flush=True)
    if f:
        with open(f, "a", encoding="utf-8") as h:
            h.write(line + "\n")


def run_executor(run, ex, cases, logfile, out: list):
    for c in cases:
        if run.abort.get(ex.name):
            r = core.Result(c.id, ex.name, "NOTRUN", summary=run.abort[ex.name])
            out.append(r)
            continue
        if getattr(ex, "locked", False) and c.phase != "pkg":
            out.append(core.Result(c.id, ex.name, "NOTRUN", summary="屏幕锁定：这台机器本轮只跑不打开 App 的检查（pkg 阶段）"))
            log(f"[{ex.name}] {c.id} -> NOTRUN (screen locked)", logfile)
            continue
        log(f"[{ex.name}] {c.id} {c.title}", logfile)
        try:
            r = core.run_case(run, ex, c)
        except Exception as e:  # noqa: BLE001 - agent gone etc.
            r = core.Result(c.id, ex.name, "NOTRUN", summary=f"{type(e).__name__}: {str(e)[:200]}")
            run.abort[ex.name] = f"执行端断开：{str(e)[:120]}"
        out.append(r)
        log(f"[{ex.name}] {c.id} -> {r.status} ({r.secs}s) {r.summary[:160]}", logfile)
        # the remote mac is someone's daily machine: stop the moment real-home data moves (SOP 2.3 / ISO-04)
        if ex.name == "mb":
            try:
                chk = ex.call("iso_check", timeout=60)
                if chk.get("changed"):
                    run.abort[ex.name] = f"ISO-04：真实目录有变化 {chk['changed'][:3]}，已停止本平台"
                    log(f"[{ex.name}] ABORT {run.abort[ex.name]}", logfile)
                    ex.call("cleanup", timeout=120)
            except Exception:  # noqa: BLE001
                pass


def run_all(run, selected: dict, logfile) -> list:
    """selected: {executor_name: [Case]}"""
    results: dict = {n: [] for n in selected}
    threads = []
    for n, cases in selected.items():
        th = threading.Thread(target=run_executor, args=(run, run.execs[n], cases, logfile, results[n]), daemon=True)
        th.start()
        threads.append(th)
    for th in threads:
        th.join()
    return [r for n in selected for r in results[n]]
