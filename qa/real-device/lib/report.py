"""results.json and report.zh.md (format fixed by SOP §5), with comparison against a baseline run."""
from __future__ import annotations

import json
import time
from pathlib import Path

from . import core

PLAT_LABEL = {"a7": "mac", "mb": "mac", "win": "win"}


def write_results(run, results: list, extra: dict) -> Path:
    out = {
        "run_id": run.id, "package": run.pkg.version, "desktop_sha": run.pkg.desktop_sha,
        "runtime": run.pkg.fragment("mac").get("bundledRuntimeVersion") or run.pkg.fragment("win").get("bundledRuntimeVersion"),
        "prev": run.prev_pkg.version if run.prev_pkg else None, "tier": run.tier,
        "executors": {n: {"label": e.label, "platform": e.platform} for n, e in run.execs.items()},
        "started": run.started, "ended": time.time(), "ui_dist_sha256": run.dist_hash,
        "results": [r.__dict__ for r in results], **extra,
    }
    p = run.evidence / "results.json"
    p.write_text(json.dumps(out, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    return p


def _cell(r) -> str:
    if r is None:
        return "—"
    s = r["status"]
    if s == "FLAKE-M":
        s = "PASS（重试）"
    return s


def render(res: dict, baseline: dict | None = None) -> str:
    rs = res["results"]
    execs = res["executors"]
    by = {}
    for r in rs:
        by.setdefault(r["id"], {})[r["executor"]] = r
    ids = sorted(by, key=lambda i: (core.TIERS.get(core.CASES[i].tier, 9) if i in core.CASES else 9, i))
    gate_req = sum((r.get("details") or {}).get("gate", {}).get("requests", 0) for r in rs)
    gate_err = sum((r.get("details") or {}).get("gate", {}).get("errors", 0) for r in rs)
    bad = [r for r in rs if r["status"] in ("FAIL", "NOTRUN")]
    p0_bad = [r for r in bad if r["id"] in core.CASES and core.CASES[r["id"]].tier == "P0"]
    verdict = "准入" if not bad else "不准入"
    why = "请求的级别全部 PASS/KNOWN" if not bad else f"{len(bad)} 条 FAIL/NOTRUN（其中 P0 {len(p0_bad)} 条）"
    mins = round((res["ended"] - res["started"]) / 60)
    lines = [
        f"# 真机测试报告 {res['run_id']}", "",
        f"- 安装包：{res['package']}（desktopSha {res['desktop_sha'][:8]}，内核 {res['runtime']}）；包 sha256 见各平台 PKG-01/env.json",
        f"- 对比基线：{baseline['run_id'] + '（' + baseline['package'] + '）' if baseline else '无（第一轮）'}",
        f"- 级别：{res['tier']}；平台：" + "、".join(f"{v['label']}" for v in execs.values()),
        f"- 模型：Strata（经宿主机网关，别名 rdqa-strata）；本轮请求 {gate_req} 次，失败 {gate_err} 次",
        f"- 界面：注入驱动，界面由同一 desktopSha 构建（dist sha256 {res.get('ui_dist_sha256', '')[:12]}）",
        f"- 开始/结束：{time.strftime('%m-%d %H:%M', time.localtime(res['started']))} ～ {time.strftime('%H:%M', time.localtime(res['ended']))}，用时 {mins} 分钟",
        f"- 结论：**{verdict}**（{why}）", "",
        "## 汇总", "", "| 平台 | PASS | FAIL | KNOWN | FLAKE-M→PASS | SKIP | NOTRUN |", "|---|---|---|---|---|---|---|",
    ]
    for n, e in execs.items():
        mine = [r for r in rs if r["executor"] == n]
        c = {s: sum(1 for r in mine if r["status"] == s) for s in core.STATUSES}
        lines.append(f"| {e['label']} | {c['PASS']} | {c['FAIL']} | {c['KNOWN']} | {c['FLAKE-M']} | {c['SKIP']} | {c['NOTRUN']} |")
    lines += ["", "## 和上一轮比", ""]
    if baseline:
        old = {(r["id"], PLAT_LABEL.get(r["executor"], r["executor"])): r for r in baseline["results"]}
        new = {(r["id"], PLAT_LABEL.get(r["executor"], r["executor"])): r for r in rs}
        ok = ("PASS", "FLAKE-M", "KNOWN")
        newly = [f"{i}（{p}）" for (i, p), r in new.items() if r["status"] == "FAIL" and old.get((i, p), {}).get("status") in ("PASS", "FLAKE-M")]
        fixed = [f"{i}（{p}）" for (i, p), r in new.items() if r["status"] in ("PASS", "FLAKE-M") and old.get((i, p), {}).get("status") in ("FAIL", "KNOWN")]
        still = [f"{i}（{p}）" for (i, p), r in new.items() if r["status"] == "FAIL" and old.get((i, p), {}).get("status") == "FAIL"]
        gone = [f"{i}（{p}）" for (i, p) in old if (i, p) not in new]
        slow = [f"{i}（{p}）{old[(i, p)]['secs']}→{r['secs']}s" for (i, p), r in new.items()
                if (i, p) in old and old[(i, p)]["status"] in ok and r["status"] in ok and old[(i, p)]["secs"] > 5 and r["secs"] > old[(i, p)]["secs"] * 1.5]
        lines += ["| 变化 | 用例 |", "|---|---|", f"| 新失败 | {'、'.join(newly) or '无'} |", f"| 已修好 | {'、'.join(fixed) or '无'} |",
                  f"| 仍失败 | {'、'.join(still) or '无'} |", f"| 本轮没跑 | {'、'.join(gone) or '无'} |", f"| 变慢超过 50% | {'、'.join(slow) or '无'} |"]
    else:
        lines.append("第一轮，没有基线。")
    lines += ["", "## 失败和已知问题", ""]
    probs = [r for r in rs if r["status"] in ("FAIL", "KNOWN", "NOTRUN")]
    if not probs:
        lines.append("无。")
    for r in probs:
        k = (r.get("details") or {}).get("known")
        lines.append(f"- **{r['id']}**（{execs[r['executor']]['label']}，{r['status']}）：{r['summary']}" +
                     (f"；已知问题 {k.get('issue')}" if k else "") + f"。证据：`{_ev(r)}`")
    lines += ["", "## 全部用例", "", "| 编号 | 级 | 用例 | " + " | ".join(e["label"] for e in execs.values()) + " | 说明 |",
              "|---|---|---|" + "---|" * len(execs) + "---|"]
    for i in ids:
        c = core.CASES.get(i)
        cells = [_cell(by[i].get(n)) for n in execs]
        notes = "；".join(f"{execs[n]['label'].split(' ')[0]}: {r['summary']}" for n, r in by[i].items() if r.get("summary"))[:300]
        lines.append(f"| {i} | {c.tier if c else '?'} | {c.title if c else ''} | " + " | ".join(cells) + f" | {notes.replace('|', '/')} |")
    hyg = res.get("hygiene", {})
    lines += ["", "## 环境卫生", ""]
    for n, h in hyg.items():
        lines.append(f"- {execs.get(n, {}).get('label', n)}：{h}")
    lines += ["", "## 人工清单", "", "M-01～M-08：待人工执行", ""]
    return "\n".join(lines)


def _ev(r) -> str:
    p = r.get("evidence") or ""
    return "/".join(p.split("/")[-3:]) if p else ""
