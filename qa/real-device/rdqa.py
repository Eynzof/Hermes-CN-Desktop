#!/usr/bin/env python3
"""Hermes CN Desktop real-device QA. Runs on the controller (a mac); drives it, a remote mac and a Windows machine.

  rdqa.py run    --pkg 1.0.0-qa.3 --tier P0 --target a7|mb|win|all [--cases 'GW-*,CRON-02'] [--from 0.9.7]
  rdqa.py report <run-id>[,<run-id>...] [--against <run-id>[,...]] [--name <id>] [--publish]
  rdqa.py clean  <run-id>
  rdqa.py doctor
  rdqa.py cases  [--markdown]

Exit codes: 0 all requested cases PASS/KNOWN, 1 FAIL or NOTRUN, 2 environment problem (nothing ran).
"""
from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import cases  # noqa: E402,F401  (registers cases)
from lib import core, execs, pkgs, report, runctx, runner  # noqa: E402
from lib.site import SITE  # noqa: E402

RUNS = Path.home() / SITE["mac_base"] / "runs"
HOST_RUNS = SITE["host_work"] + "/rdqa/runs"
NOTES = Path(SITE["notes_dir"]) if SITE.get("notes_dir") else None


def ensure_admin_tunnel():
    """The controller reads the gate's admin port (and A7 uses its gate port) through one ssh -L."""
    if execs._port_open(execs.GATE_ADMIN) and execs._port_open(execs.GATE["a7"]):
        return None
    p = subprocess.Popen(execs.SSH + ["-o", "ExitOnForwardFailure=yes", "-N",
                                      "-L", f"{execs.GATE['a7']}:127.0.0.1:{execs.GATE['a7']}",
                                      "-L", f"{execs.GATE_ADMIN}:127.0.0.1:{execs.GATE_ADMIN}", execs.HOST],
                         stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(20):
        if execs._port_open(execs.GATE_ADMIN):
            return p
        time.sleep(0.5)
    p.terminate()
    raise SystemExit("cannot open the tunnel to the gate on the host")


def preflight() -> dict:
    try:
        h = core.gate_admin("/__health", timeout=20)
    except OSError as e:
        return {"ok": False, "why": f"gate admin unreachable: {e}"}
    return {"ok": h.get("upstream_status") == 200, "health": h}


def cmd_run(a) -> int:
    if a.mac_arch != "arm64":
        pkgs.set_mac_arch(a.mac_arch)
    if a.variant:
        report.VARIANT = (a.variant, a.variant_label)
    pkg = pkgs.Package(a.pkg)
    prev_v = a.prev or json.loads((HERE / "expect/1.0.json").read_text())["prev_release"]
    try:
        prev = pkgs.Package(prev_v) if prev_v != "none" else None
    except SystemExit:
        prev = None
    targets = {"all": ["mb", "win"], "mac": ["mb"]}.get(a.target, a.target.split(","))
    run_id = a.run_id or time.strftime("%Y%m%d-%H%M") + f"-{pkg.version}-{a.tier}-{'+'.join(targets)}"
    ev = RUNS / run_id
    ev.mkdir(parents=True, exist_ok=True)
    logf = ev / "run.log"
    tunnel = ensure_admin_tunnel()
    pf = preflight()
    runner.log(f"run {run_id}: pkg {pkg.version} prev {prev.version if prev else None} tier {a.tier} targets {targets}", logf)
    if not pf["ok"]:
        runner.log(f"environment problem: {pf}", logf)
        return 2
    patterns = [p.strip() for p in a.cases.split(",")] if a.cases else None
    dist_host = pkgs.ensure_dist(pkg.desktop_sha)
    run = runctx.Run(run_id, pkg, a.tier, ev, prev_pkg=prev)
    selected = {}
    for t in targets:
        ex = execs.EXECUTORS[t](run_id, ev / t)
        (ev / t).mkdir(parents=True, exist_ok=True)
        if a.when_locked:
            execs.SITE.setdefault(t, {})["when_locked"] = a.when_locked
        runner.log(f"[{t}] deploy", logf)
        try:
            ex.deploy(pkg, dist_host, pkg.desktop_sha, prev)
            ex.start()
            if a.skip_cases:
                ex.case_skip = ({x.strip() for x in a.skip_cases.split(",")}, a.skip_reason or "本轮按 --skip-cases 不跑")
            if a.no_page and not getattr(ex, "page_skip", None):
                ex.page_skip = ("no-page", f"{t} 本轮按 --no-page 只跑不驱动页面的检查")
        except Exception as e:  # noqa: BLE001
            busy = isinstance(e, execs.Busy)
            runner.log(f"[{t}] {'machine busy' if busy else 'blocked' if isinstance(e, execs.Blocked) else 'start failed'}: {e}", logf)
            for other in [ex] + list(run.execs.values()):
                try:
                    other.teardown()
                except Exception as e2:  # noqa: BLE001
                    runner.log(f"[{other.name}] teardown: {e2}", logf)
            if tunnel:
                tunnel.terminate()
            return 3 if busy else 2
        runner.log(f"[{t}] agent up: {ex.info}", logf)
        run.add_executor(ex)
        selected[t] = core.select(a.tier, ex.platform, patterns, only=a.only)
    hygiene = {}
    try:
        results = runner.run_all(run, selected, logf)
    finally:
        for n, ex in run.execs.items():
            try:
                c = ex.call("cleanup", timeout=180)
                left = ex.call("procs", timeout=60)
                ld = ex.call("launchd", timeout=60) if ex.platform == "mac" else []
                hygiene[n] = (f"收尾清理：杀掉 {len(c.get('killed') or [])} 个残留进程，删掉 launchd 条目 {c.get('launchd_removed') or []}；"
                              f"清理后本轮进程 {len(left)} 个、launchd 条目 {len(ld)} 个")
            except Exception as e:  # noqa: BLE001
                hygiene[n] = f"收尾清理出错：{e}"
            if ex.platform == "mac" and not a.no_prune:
                keep = int(execs.SITE.get(n, {}).get("keep_runs", 2))
                try:
                    pr = ex.call("prune", keep=keep, timeout=900)
                    hygiene[n] += "；" + _prune_line(pr)
                except Exception as e:  # noqa: BLE001
                    hygiene[n] += f"；清理更早的运行目录出错：{e}"
            ex.teardown()
        if tunnel:
            tunnel.terminate()
    extra = {"hygiene": hygiene, "targets": targets}
    p = report.write_results(run, results, extra)
    res = json.loads(p.read_text())
    base = _load(a.against) if a.against else None
    md = report.render(res, base)
    (ev / "report.zh.md").write_text(md, encoding="utf-8")
    _publish(run_id, ev)
    runner.log(f"report: {ev / 'report.zh.md'}", logf)
    bad = [r for r in results if r.status in ("FAIL", "NOTRUN")]
    return 1 if bad else 0


def _load(run_id):
    p = RUNS / run_id / "results.json"
    return json.loads(p.read_text()) if p.exists() else None


def _publish(run_id, ev: Path):
    """Evidence to the host; report copy to the shared notes folder."""
    try:
        data = subprocess.run(["tar", "-C", str(ev.parent), "-cf", "-", run_id], capture_output=True, check=True).stdout
        subprocess.run(execs.SSH + [execs.HOST, f"mkdir -p {HOST_RUNS} && tar -C {HOST_RUNS} -xf -"], input=data, check=True,
                       capture_output=True, timeout=600)
    except Exception as e:  # noqa: BLE001
        print("publish to host failed:", e)
    try:
        if NOTES:
            NOTES.mkdir(parents=True, exist_ok=True)
            shutil.copy(ev / "report.zh.md", NOTES / f"{run_id}.zh.md")
    except OSError as e:
        print("copy report failed:", e)


def cmd_report(a) -> int:
    """One run, or several runs merged (e.g. one per machine) into a report named --name."""
    ids = [x.strip() for x in a.run_id.split(",") if x.strip()]
    missing = [i for i in ids if not _load(i)]
    if missing:
        raise SystemExit("no results.json for " + ", ".join(missing))
    res = report.merge([_load(i) for i in ids], a.name if len(ids) > 1 or a.name else None)
    if a.relabel_known:
        report.relabel_known(res, core.Known(HERE / "known-issues.json"))
    for spec in a.notrun_reason or []:
        ex, _, why = spec.partition("=")
        n = 0
        for r in res["results"]:
            if r["executor"] == ex and r["status"] == "NOTRUN":
                r["summary"] = f"{why}（当时记录：{r['summary']}）"
                n += 1
        res.setdefault("notrun_reasons", {})[ex] = why
        if not n:
            raise SystemExit(f"--notrun-reason {ex}: no NOTRUN result on that executor")
    if a.notes:
        res["notes"] = Path(a.notes).read_text(encoding="utf-8").strip()
    for spec in a.label or []:
        ex, _, lab = spec.partition("=")
        if ex not in res["executors"]:
            raise SystemExit(f"--label {ex}: no such executor in these runs ({', '.join(res['executors'])})")
        res["executors"][ex]["label"] = lab
    base = report.merge([_load(i) for i in a.against.split(",")], "+".join(a.against.split(","))) if a.against else None
    md = report.render(res, base)
    out = RUNS / (a.name or ids[0])
    out.mkdir(parents=True, exist_ok=True)
    if len(ids) > 1 or a.name:
        (out / "results.json").write_text(json.dumps(res, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    (out / "report.zh.md").write_text(md, encoding="utf-8")
    if a.publish and NOTES:
        NOTES.mkdir(parents=True, exist_ok=True)
        shutil.copy(out / "report.zh.md", NOTES / f"{a.name or ids[0]}.zh.md")
    print(md)
    return 0


def cmd_cases(a) -> int:
    rows = sorted(core.CASES.values(), key=lambda c: (core.TIERS[c.tier], c.id))
    if a.markdown:
        print("| 编号 | 级别 | 平台 | 自动化 | 用例 | 回归 |\n|---|---|---|---|---|---|")
        for c in rows:
            print(f"| {c.id} | {c.tier} | {dict(both='双').get(c.plat, c.plat)} | {c.auto} | {c.title} | {c.regress} |")
    else:
        for c in rows:
            print(f"{c.id:8} {c.tier} {c.plat:5} {c.phase:8} {c.title}")
    print(f"\n{len(rows)} cases: " + ", ".join(f"{t} {sum(1 for c in rows if c.tier == t)}" for t in core.TIERS))
    return 0


def cmd_doctor(a) -> int:
    tunnel = ensure_admin_tunnel()
    out = {"gate": preflight()}
    try:
        out["host"] = execs.host("uptime", timeout=20).strip()
        out["mb_idle_s"] = execs.host(f"{execs.MB_SSH} {execs.MB_ADDR} 'ioreg -c IOHIDSystem | awk \"/HIDIdleTime/ {{print int(\\$NF/1000000000); exit}}\"'",
                                    timeout=40, check=False).strip() or "unreachable"
        w = execs.Win("doctor", RUNS)
        out["win"] = w.ps("[Console]::OutputEncoding=[Text.Encoding]::UTF8; query session", timeout=40, check=False).strip()[:300] or "unreachable"
    except Exception as e:  # noqa: BLE001
        out["error"] = str(e)
    print(json.dumps(out, ensure_ascii=False, indent=1))
    if tunnel:
        tunnel.terminate()
    return 0 if out["gate"]["ok"] else 2


def _prune_line(pr: dict) -> str:
    busy = f"，{len(pr['busy'])} 轮可能在用没动" if pr.get("busy") else ""
    left = sum(len(x.get("left") or []) for x in pr.get("pruned", []))
    left = f"，{left} 个目录没删掉" if left else ""
    return (f"更早的运行目录：{len(pr['pruned'])} 轮{'可' if pr.get('dry') else ''}删掉 App 和内核副本，"
            f"{'约可' if pr.get('dry') else ''}释放 {pr['freed_bytes'] / 2**30:.1f} GB（保留最近 {pr['keep']} 轮完整{busy}{left}），"
            f"剩余 {pr['free_bytes'] / 2**30:.1f} GB")


def cmd_prune(a) -> int:
    sys.path.insert(0, str(HERE / "mac"))
    import macapp  # noqa: E402
    keep = a.keep if a.keep is not None else int(execs.SITE.get("a7", {}).get("keep_runs", 2))
    pr = macapp.prune_runs(Path.home() / execs.MAC_BASE, "", keep, dry=a.dry_run)
    for x in pr["pruned"]:
        print(f"{'would prune' if a.dry_run else 'pruned'} {x['run']}: {x['parts']} dirs, {x['bytes'] / 2**30:.2f} GB"
              + (f", left {x['left']}" if x["left"] else ""))
    for x in pr["busy"]:
        print(f"skipped (maybe in use) {x['run']}: pids {x['pids']}, logs idle {x['idle_s']}s")
    print("kept whole:", ", ".join(pr["kept"]) or "-")
    print(_prune_line(pr))
    return 0


def cmd_clean(a) -> int:
    d = RUNS / a.run_id
    print("evidence stays on the host under", HOST_RUNS, "; removing local run dirs for", a.run_id)
    shutil.rmtree(Path.home() / execs.MAC_BASE / a.run_id, ignore_errors=True)
    if d.exists() and a.evidence:
        shutil.rmtree(d)
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("run")
    r.add_argument("--pkg", required=True)
    r.add_argument("--tier", default="P0", choices=list(core.TIERS))
    r.add_argument("--target", default="a7")
    r.add_argument("--cases")
    r.add_argument("--only", action="store_true", help="run only --cases (debugging; not a valid gate run)")
    r.add_argument("--from", dest="prev")
    r.add_argument("--against")
    r.add_argument("--run-id")
    r.add_argument("--no-page", action="store_true",
                   help="run only the cases that never drive the App's page (pkg phase and no_page cases) whatever the "
                        "screen state; the rest SKIP (e.g. the MacBook when only its non-page checks are agreed)")
    r.add_argument("--mac-arch", choices=["arm64", "x64"], default="arm64",
                   help="mac package to test: x64 runs the x86_64 build under Rosetta (needs Rosetta on the machine); "
                        "its results are reported under a7-x64 / mb-x64, apart from arm64")
    r.add_argument("--variant", help="report this run's mac results under <executor>-<VARIANT> (own column, compared with "
                                     "the machine's baseline), e.g. local for a local build that is not a CI package")
    r.add_argument("--variant-label", help="platform label of that column")
    r.add_argument("--skip-cases", help="case ids to record as SKIP without running (comma-separated)")
    r.add_argument("--skip-reason", help="why --skip-cases are skipped (goes into the report)")
    r.add_argument("--no-prune", action="store_true",
                   help="after the run, leave older run dirs on the mac executors alone (default: drop their App and "
                        "kernel copies, keeping the newest keep_runs runs whole)")
    r.add_argument("--when-locked", choices=["refuse", "no-page"],
                   help="mac executor with a locked screen: refuse to start (default), or run only the cases that never "
                        "drive the App's page (pkg phase and no_page cases such as LIFE-01, ISO-04); the rest SKIP")
    p = sub.add_parser("report")
    p.add_argument("run_id", help="run id, or several comma-separated (merged; later runs win for the same case and executor)")
    p.add_argument("--against", help="baseline run id(s), comma-separated")
    p.add_argument("--name", help="id for the merged report (its results.json and report.zh.md go to runs/<name>/)")
    p.add_argument("--publish", action="store_true", help="also copy the report to the shared notes folder")
    p.add_argument("--notrun-reason", action="append", metavar="EXECUTOR=TEXT",
                   help="why that executor's NOTRUN cases did not run (replaces the raw error in the report; kept in summary)")
    p.add_argument("--notes", metavar="FILE", help="markdown shown as a 说明 section near the top of the report")
    p.add_argument("--label", action="append", metavar="EXECUTOR=TEXT", help="platform label of a column in this report")
    p.add_argument("--relabel-known", action="store_true",
                   help="apply the current known-issues.json to FAIL results (runs made before an entry was approved)")
    c = sub.add_parser("clean")
    c.add_argument("run_id")
    c.add_argument("--evidence", action="store_true")
    pr = sub.add_parser("prune", help="on this machine (A7): drop the App and kernel copies of older run dirs")
    pr.add_argument("--keep", type=int, help="newest runs to keep whole (default: site a7.keep_runs, 2)")
    pr.add_argument("--dry-run", action="store_true", help="only list what would go")
    sub.add_parser("doctor")
    k = sub.add_parser("cases")
    k.add_argument("--markdown", action="store_true")
    a = ap.parse_args()
    sys.exit({"run": cmd_run, "report": cmd_report, "clean": cmd_clean, "prune": cmd_prune, "doctor": cmd_doctor, "cases": cmd_cases}[a.cmd](a))


if __name__ == "__main__":
    main()
