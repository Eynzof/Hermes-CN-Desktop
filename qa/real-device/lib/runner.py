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
        excl = getattr(ex, "case_skip", None)  # ({ids}, reason): --skip-cases, e.g. signing checks on a local build
        if excl and c.id in excl[0]:
            out.append(core.Result(c.id, ex.name, "SKIP", details={"skip": "excluded"}, summary=f"{excl[1]}（SKIP）"))
            log(f"[{ex.name}] {c.id} -> SKIP (excluded)", logfile)
            continue
        skip = getattr(ex, "page_skip", None)  # (kind, reason): a locked screen, or --no-page
        if skip and c.phase != "pkg" and not c.no_page:
            out.append(core.Result(c.id, ex.name, "SKIP", details={"skip": skip[0]},
                                   summary=f"{skip[1]}：这条要驱动页面，本轮不跑（SKIP {skip[0]}）；mac 的页面用例以 A7 为准"))
            log(f"[{ex.name}] {c.id} -> SKIP ({skip[0]})", logfile)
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
