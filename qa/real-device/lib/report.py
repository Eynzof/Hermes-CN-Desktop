"""results.json and report.zh.md (format fixed by SOP §5), with comparison against a baseline run."""
from __future__ import annotations

import json
import time
from pathlib import Path

from . import core

PLAT_LABEL = {"a7": "mac", "mb": "mac", "win": "win"}
# A run can be kept apart from the machine's normal results (own column), e.g. the mac x64 build under Rosetta
# (a7-x64, mb-x64) or a local build (a7-local). Such an executor is compared with the same machine's baseline.
VARIANT: tuple | None = None   # (tag, label) set by `run --variant`


def base_name(ex: str) -> str:
    return ex.split("-", 1)[0]


def _plat(ex: str) -> str:
    return PLAT_LABEL.get(base_name(ex), ex)


def _variant(results: dict, tag: str, label: str | None = None) -> None:
    """Rename this run's mac executors to <name>-<tag>; label defaults to the x64 wording."""
    ren = {n: f"{n}-{tag}" for n, e in results["executors"].items() if e.get("platform") == "mac"}
    for n, x in list(results["executors"].items()):
        if n in ren:
            lab = label
            if not lab:
                lab = x["label"].replace("mac arm64", "mac x64", 1)
                lab = lab.replace("（", "（Rosetta，", 1) if "（" in lab else lab + "（Rosetta）"
            elif len(ren) > 1:
                lab = f"{lab}（{n}）"
            results["executors"][ren[n]] = dict(x, label=lab, variant=tag)
            del results["executors"][n]
    for r in results["results"]:
        r["executor"] = ren.get(r["executor"], r["executor"])
    results["hygiene"] = {ren.get(n, n): h for n, h in (results.get("hygiene") or {}).items()}
    results["variant"] = tag


def write_results(run, results: list, extra: dict) -> Path:
    out = {
        "run_id": run.id, "package": run.pkg.version, "desktop_sha": run.pkg.desktop_sha,
        "runtime": run.pkg.fragment("mac").get("bundledRuntimeVersion") or run.pkg.fragment("win").get("bundledRuntimeVersion"),
        "prev": run.prev_pkg.version if run.prev_pkg else None, "tier": run.tier,
        "executors": {n: {"label": e.label, "platform": e.platform} for n, e in run.execs.items()},
        "started": run.started, "ended": time.time(), "ui_dist_sha256": run.dist_hash,
        "results": [r.__dict__ for r in results], **extra,
    }
    out = json.loads(json.dumps(out, ensure_ascii=False, default=str))
    from . import pkgs
    if VARIANT:
        _variant(out, *VARIANT)
    elif pkgs.MAC_ARCH == "x64":
        _variant(out, "x64")
    p = run.evidence / "results.json"
    p.write_text(json.dumps(out, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
    return p


def merge(runs: list, name: str | None = None) -> dict | None:
    """One result set from several runs of the same package (e.g. one run per machine). A later run's result for
    the same case on the same executor replaces the earlier one, unless it is only a SKIP/NOTRUN; `sources` says
    where each came from."""
    runs = [r for r in runs if r]
    if not runs:
        return None
    if len(runs) == 1 and not name:
        return runs[0]
    pkgs_ = {r["package"] for r in runs}
    if len(pkgs_) > 1:
        raise SystemExit(f"runs are of different packages: {sorted(pkgs_)}")
    out = dict(runs[0])
    out["run_id"] = name or "+".join(r["run_id"] for r in runs)
    out["executors"], out["hygiene"], res = {}, {}, {}
    for r in runs:
        out["executors"].update(r["executors"])
        for n, h in (r.get("hygiene") or {}).items():
            out["hygiene"][n] = f"{h}（{r['run_id']}）"
        for x in r["results"]:
            k = (x["id"], x["executor"])
            prev = res.get(k)
            # a targeted re-run that skipped a case (its prerequisite was not in that run) keeps the earlier result
            if prev and x["status"] in ("SKIP", "NOTRUN") and prev["status"] not in ("SKIP", "NOTRUN"):
                continue
            res[k] = dict(x, run_id=r["run_id"])
    out["results"] = list(res.values())
    out["started"] = min(r["started"] for r in runs)
    out["ended"] = max(r["ended"] for r in runs)
    out["sources"] = [{"run_id": r["run_id"], "executors": list(r["executors"]), "tier": r["tier"]} for r in runs]
    out["tier"] = max((r["tier"] for r in runs), key=lambda t: core.TIERS.get(t, 0))
    return out


def relabel_known(res: dict, known) -> list:
    """FAIL -> KNOWN where the current known-issues list (for this package version) covers it. Returns the relabelled."""
    plat = {n: e.get("platform") for n, e in res["executors"].items()}
    out = []
    for r in res["results"]:
        if r["status"] != "FAIL":
            continue
        k = known.match(r["id"], plat.get(r["executor"], ""), res["package"], res.get("runtime"))
        if k:
            r["status"] = "KNOWN"
            r.setdefault("details", {})["known"] = dict(k, relabelled=True)
            out.append(f"{r['id']}（{r['executor']}）")
    if out:
        res["relabelled_known"] = out
    return out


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
        *([f"- 合并自：" + "；".join(f"{x['run_id']}（{'、'.join(x['executors'])}）" for x in res["sources"])] if res.get("sources") else []),
        *([f"- 出报告时按当前 known-issues.json 改记为 KNOWN：{'、'.join(res['relabelled_known'])}"] if res.get("relabelled_known") else []),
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
    if res.get("notes"):
        lines += ["", "## 说明", "", res["notes"]]
    lines += ["", "## 和上一轮比", ""]
    if baseline:
        # same executor if the baseline ran on it; otherwise the baseline's run on the same platform
        base_ex = {r["executor"] for r in baseline["results"]}

        def base_of(ex):
            for cand in (ex, base_name(ex)):
                if cand and cand in base_ex:
                    return cand
            return _plat(ex)
        old = {}
        for r in baseline["results"]:
            old[(r["id"], r["executor"])] = r
            old.setdefault((r["id"], _plat(r["executor"])), r)
        pairs = [(r["id"], r["executor"], r, old.get((r["id"], base_of(r["executor"])))) for r in rs]
        ok = ("PASS", "FLAKE-M", "KNOWN")
        newly = [f"{i}（{e}）" for i, e, r, o in pairs if r["status"] == "FAIL" and (o or {}).get("status") in ("PASS", "FLAKE-M")]
        fixed = [f"{i}（{e}）" for i, e, r, o in pairs if r["status"] in ("PASS", "FLAKE-M") and (o or {}).get("status") in ("FAIL", "KNOWN")]
        still = [f"{i}（{e}）" for i, e, r, o in pairs if r["status"] == "FAIL" and (o or {}).get("status") == "FAIL"]
        covered = {base_of(r["executor"]) for r in rs}
        have = {(r["id"], base_of(r["executor"])) for r in rs} | {(r["id"], _plat(r["executor"])) for r in rs}
        gone = [f"{r['id']}（{r['executor']}）" for r in baseline["results"]
                if (r["id"], r["executor"] if r["executor"] in covered else _plat(r["executor"])) not in have]
        slow = [f"{i}（{e}）{o['secs']}→{r['secs']}s" for i, e, r, o in pairs
                if o and o["status"] in ok and r["status"] in ok and o["secs"] > 5 and r["secs"] > o["secs"] * 1.5]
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
        notes = "；".join(f"{n}: {r['summary']}" for n, r in by[i].items() if r.get("summary"))[:300]
        lines.append(f"| {i} | {c.tier if c else '?'} | {c.title if c else ''} | " + " | ".join(cells) + f" | {notes.replace('|', '/')} |")
    pr = perf_rows(res, baseline)
    lines += ["", "## 性能（PERF-01）", ""]
    if pr:
        lines += ["| 指标 | 平台 | 本轮 | 上一轮 | |", "|---|---|---|---|---|"]
        for x in pr:
            lines.append(f"| {x['label']}（{x['case']}） | {execs.get(x['executor'], {}).get('label', x['executor'])} | {x['now']}s | "
                         f"{str(x['old']) + 's' if x['old'] is not None else '—'} | {'🟡 慢 50% 以上' if x['slow'] else ''} |")
    else:
        lines.append("本轮没有可汇总的耗时。")
    hyg = res.get("hygiene", {})
    lines += ["", "## 环境卫生", ""]
    for n, h in hyg.items():
        lines.append(f"- {execs.get(n, {}).get('label', n)}：{h}")
    lines += ["", "## 人工清单", "", "M-01～M-08：待人工执行", ""]
    return "\n".join(lines)


# PERF-01: timings other cases already record (case id, detail key, label). Slower than the baseline by more
# than 50% is marked yellow and listed.
PERF = [("INS-01", "input_s", "首启到能输入"), ("INS-04", "input_s", "热启到能输入"), ("INS-03", "first_s", "平台列表首次加载"),
        ("CHAT-01", "reply_s", "首条回复（整条）"), ("GW-01", "since_launch_s", "启动后网关自动 running"),
        ("GW-03", "secs", "强杀网关后看门狗拉起"), ("GW-06", "api_back_s", "强杀内核后接口恢复")]


def perf_rows(res: dict, baseline: dict | None) -> list:
    def val(rs, cid, key, ex):
        r = next((x for x in rs if x["id"] == cid and x["executor"] == ex), None)
        v = ((r or {}).get("details") or {}).get(key)
        return v if isinstance(v, (int, float)) else None
    out = []
    exs = sorted({r["executor"] for r in res["results"]})
    for cid, key, label in PERF:
        for ex in exs:
            now = val(res["results"], cid, key, ex)
            if now is None:
                continue
            old = val(baseline["results"], cid, key, ex if any(r["executor"] == ex for r in baseline["results"]) else base_name(ex)) if baseline else None
            slow = old is not None and old > 0 and now > old * 1.5 and now - old > 1
            out.append({"label": label, "case": cid, "executor": ex, "now": now, "old": old, "slow": slow})
    return out


def _ev(r) -> str:
    p = r.get("evidence") or ""
    return "/".join(p.split("/")[-3:]) if p else ""
