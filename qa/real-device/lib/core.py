"""Case registry, per-case context, runner and result model."""
from __future__ import annotations

import json
import re
import threading
import time
import traceback
import urllib.request
from dataclasses import dataclass, field
from pathlib import Path

from . import redact

TIERS = {"P0": 0, "P1": 1, "P2": 2}
STATUSES = ("PASS", "FAIL", "KNOWN", "FLAKE-M", "SKIP", "NOTRUN")


class Fail(Exception):
    pass


class Flake(Exception):
    """The model did not do what the prompt asked (no tool call, no marker)."""


class Skip(Exception):
    pass


@dataclass
class Case:
    id: str
    tier: str
    plat: str          # both | mac | win | ctl (controller-side, once per platform)
    auto: str          # A | S
    title: str
    phase: str         # ordering group, see PHASES
    order: int
    timeout: float
    fn: object = None
    regress: str = ""
    no_page: bool = False  # never drives the App's page: still runs on a mac whose screen is locked


CASES: dict = {}
PHASES = ["pkg", "install", "main", "gateway", "life", "upgrade", "final"]


def case(id, tier, title, plat="both", auto="A", phase="main", order=50, timeout=600, regress="", no_page=False):
    def deco(fn):
        CASES[id] = Case(id, tier, plat, auto, title, phase, order, timeout, fn, regress, no_page)
        return fn
    return deco


def select(tier: str, platform: str, patterns: list | None = None, only: bool = False) -> list:
    out = []
    for c in CASES.values():
        if only:
            if c.plat in ("both", "ctl", platform) and any(re.fullmatch(p.replace("*", ".*"), c.id) for p in patterns or []):
                out.append(c)
            continue
        if TIERS[c.tier] > TIERS[tier] and not patterns:
            continue
        if c.plat not in ("both", "ctl", platform):
            continue
        if patterns and not any(re.fullmatch(p.replace("*", ".*"), c.id) for p in patterns):
            # explicit patterns add to the tier selection
            if TIERS[c.tier] > TIERS[tier]:
                continue
        out.append(c)
    return sorted(out, key=lambda c: (PHASES.index(c.phase), c.order, c.id))


@dataclass
class Result:
    id: str
    executor: str
    status: str = "NOTRUN"
    secs: float = 0
    summary: str = ""
    details: dict = field(default_factory=dict)
    evidence: str = ""
    attempts: int = 0


class T:
    """What a case function receives."""

    def __init__(self, run, ex, case: Case, ev_dir: Path):
        self.run = run
        self.ex = ex
        self.case = case
        self.ev_dir = ev_dir
        self.details: dict = {}
        self.t0 = time.time()
        self.watching = False
        self.plat = ex.platform
        self.expect = run.expect
        self.state = run.state[ex.name]
        self.app = run.apps[ex.name]

    # ---- agent shortcuts
    def call(self, op, timeout=120.0, **a):
        return self.ex.call(op, timeout=timeout, **a)

    def js(self, code: str, timeout: float = 60.0):
        r = self.ex.call("js", timeout=timeout + 15, code=code, t=timeout)
        if not r.get("ok"):
            raise Fail(f"page script failed: {str(r.get('err'))[:300]}")
        return r.get("value")

    def ui(self, fn: str, *args, timeout: float = 60.0):
        lib = self.run.ui_js
        code = (lib + "\nreturn await window.__rdqaUI[" + json.dumps(fn) + "](..." + json.dumps(list(args), ensure_ascii=False) + ");")
        return self.js(code, timeout)

    def api(self, path, method=None, body=None, timeout=20, auth=True, token=None):
        return self.ex.call("api", timeout=timeout + 10, path=path, method=method, body=body, t=timeout, auth=auth, token=token)

    # ---- result helpers
    def note(self, **kw):
        self.details.update(kw)

    def check(self, cond, msg: str, **kw):
        if kw:
            self.details.update(kw)
        if not cond:
            raise Fail(msg)

    def flake(self, msg):
        raise Flake(msg)

    def skip(self, msg):
        raise Skip(msg)

    def save(self, name: str, obj) -> Path:
        self.ev_dir.mkdir(parents=True, exist_ok=True)
        p = self.ev_dir / name
        data = obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False, indent=1, default=str)
        p.write_text(redact.text(data, self.run.secrets()), encoding="utf-8")
        return p

    def shot(self, name: str = "screen") -> str | None:
        """Save a PNG of the App window to the evidence dir, where the site config enables screenshots
        (`screenshots: true`, a7 only; never on someone's daily machine). Best effort: returns the file name or None."""
        from lib.site import SITE
        if not SITE.get(self.ex.name, {}).get("screenshots") or self.plat != "mac":
            return None
        try:
            r = self.ex.call("screenshot", timeout=40)
        except Exception:  # noqa: BLE001
            return None
        if not r.get("ok"):
            self.details.setdefault("screenshot_err", r.get("err"))
            return None
        import base64
        self.ev_dir.mkdir(parents=True, exist_ok=True)
        fn = f"{name}.png"
        (self.ev_dir / fn).write_bytes(base64.b64decode(r["png"]))
        return fn

    def marker(self, prefix="RDQA") -> str:
        import secrets
        return f"{prefix}-{secrets.token_hex(3).upper()}"

    def gate(self, since: float | None = None) -> list:
        return self.run.gate_log(self.ex.name, since if since is not None else self.t0)

    def watch(self, needles: list) -> None:
        """Have the gate log, for each later request of this executor, whether each needle occurs in it
        (messages and offered tools; never the text itself). Cleared when the case ends."""
        self.watching = True
        self.run.gate_watch(self.ex.name, list(needles))


def run_case(run, ex, c: Case) -> Result:
    res = Result(c.id, ex.name)
    ev = run.evidence / ex.name / c.id
    t0 = time.time()
    auto0 = _autostart(ex)
    if auto0 is not None and c.phase == "upgrade" and any(not v["ours"] for v in auto0["tasks"].values()):
        others = [n for n, v in auto0["tasks"].items() if not v["ours"]]
        res.status, res.summary = "SKIP", (f"机器上已有不属于本测试的 {others}：上一版内核没有控制台时会默认装同名登录自启任务，"
                                           "可能改动它，这条不跑")
        res.secs, res.evidence = 0.0, str(ev)
        ev.mkdir(parents=True, exist_ok=True)
        (ev / "result.json").write_text(json.dumps(res.__dict__, ensure_ascii=False, indent=1, default=str), encoding="utf-8")
        return res
    for attempt in (1, 2):
        res.attempts = attempt
        t = T(run, ex, c, ev)
        try:
            run.gate_mark(c.id)
            c.fn(t)
            res.status = "PASS" if attempt == 1 else "FLAKE-M"
            res.summary = t.details.pop("summary", "") or ("模型第一次没照做，新会话重试后通过" if attempt == 2 else "")
            break
        except Flake as e:
            res.details["flake_" + str(attempt)] = str(e)
            if attempt == 2:
                res.status, res.summary = "FAIL", f"模型两次都没照做：{e}"
            continue
        except Skip as e:
            res.status, res.summary = "SKIP", str(e)
            break
        except Fail as e:
            res.status, res.summary = "FAIL", str(e)
            shot = t.shot("fail")
            if shot:
                t.details["screenshot"] = shot
            break
        except Exception as e:  # noqa: BLE001 - harness or product exception
            if "agent gone" in str(e) or "agent exited" in str(e):
                raise  # the executor is lost: the runner marks this and the rest NOTRUN
            res.status, res.summary = "FAIL", f"{type(e).__name__}: {e}"
            res.details["traceback"] = traceback.format_exc()[-2000:]
            shot = t.shot("fail")
            if shot:
                t.details["screenshot"] = shot
            break
        finally:
            res.details.update(t.details)
            if t.watching:
                run.gate_watch(ex.name, [])
    res.secs = round(time.time() - t0, 1)
    auto1 = _autostart(ex) if auto0 is not None else None
    if auto1 is not None:
        new_tasks = sorted(set(auto1["tasks"]) - set(auto0["tasks"]))
        new_startup = sorted(set(auto1["startup"]) - set(auto0["startup"]))
        if new_tasks or new_startup:
            rm = {}
            try:
                rm = ex.call("autostart_remove", timeout=120, names=new_tasks) if new_tasks else {}
            except Exception as e:  # noqa: BLE001
                rm = {"error": str(e)}
            res.details["autostart_created"] = {"tasks": {n: auto1["tasks"][n] for n in new_tasks}, "startup": new_startup,
                                                "removed_by_test": rm}
            what = "、".join(new_tasks + [Path(x).name for x in new_startup])
            if c.phase == "upgrade":
                # the previous release's kernel did it: an observation about it, not a verdict on this package
                res.details["observation"] = f"上一版运行期间新建了登录自启项 {what}（已由测试删除）"
            elif res.status in ("PASS", "FLAKE-M"):
                res.status, res.summary = "FAIL", f"本用例期间新建了登录自启项 {what}（已由测试删除）；{res.summary}"
    try:
        res.details["gate"] = summarize_gate(run.gate_log(ex.name, t0))
        if res.details["gate"]["requests"]:
            (ev).mkdir(parents=True, exist_ok=True)
            (ev / "gate.jsonl").write_text("\n".join(json.dumps(x, ensure_ascii=False) for x in run.gate_log(ex.name, t0)), encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass
    k = run.known.match(c.id, ex.platform, run.pkg.version, run.runtime_version()) if res.status == "FAIL" else None
    if k:
        res.status = "KNOWN"
        res.details["known"] = k
    ev.mkdir(parents=True, exist_ok=True)
    res.evidence = str(ev)
    (ev / "result.json").write_text(redact.text(json.dumps(res.__dict__, ensure_ascii=False, indent=1, default=str),
                                                run.secrets()), encoding="utf-8")
    return res


def _autostart(ex):
    """Windows only: logon-persistence snapshot around each case (None elsewhere or if the agent can't tell)."""
    if getattr(ex, "platform", "") != "win":
        return None
    try:
        return ex.call("autostart", timeout=120)
    except Exception:  # noqa: BLE001
        return None


def summarize_gate(lines: list) -> dict:
    out = {"requests": len(lines), "errors": sum(1 for x in lines if (x.get("status") or 0) >= 400 or x.get("error")),
           "tokens": sum(int((x.get("usage") or {}).get("total_tokens") or 0) for x in lines)}
    eff = sorted({str(x.get("reasoning_effort")) for x in lines if "reasoning_effort" in x})
    if eff:
        out["reasoning_effort"] = eff
    models = sorted({str(x.get("model")) for x in lines})
    if models:
        out["models"] = models
    return out


class Known:
    def __init__(self, path: Path):
        self.items = json.loads(path.read_text(encoding="utf-8")).get("items", []) if path.exists() else []

    @staticmethod
    def _ver(v: str):
        """1.0.0-qa.3 < 1.0.0-qa.4 < 1.0.0: prereleases order by their number and come before the release."""
        core_, _, pre = v.partition("-")
        nums = tuple(int(x) for x in re.findall(r"\d+", core_)[:3])
        pn = re.findall(r"\d+", pre)
        return nums + ((0, int(pn[-1]) if pn else 0) if pre else (1, 0))

    def match(self, cid: str, plat: str, version: str, runtime: str | None = None):
        for k in self.items:
            if k.get("case") != cid or k.get("platform", "both") not in ("both", plat):
                continue
            until = k.get("until")
            if until and self._ver(version) >= self._ver(until) and version != k.get("version_seen"):
                return None  # expired -> stays FAIL
            # a kernel (Core) issue: known while the bundled kernel is this one or older; the next kernel version ends it
            through = k.get("runtime_through")
            if through and runtime and self._ver(runtime) > self._ver(through):
                return None
            return {"issue": k.get("issue"), "note": k.get("note"), "until": until or (f"内核 {through} 之后" if through else None)}
        return None


def gate_admin(path: str, body=None, timeout=10):
    url = "http://127.0.0.1:28089" + path
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method="POST" if data else "GET")
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(req, timeout=timeout) as r:
        return json.loads(r.read())


class Lock:
    """One run at a time (per controller)."""

    def __init__(self, path: Path):
        self.path = path

    def __enter__(self):
        if self.path.exists():
            old = self.path.read_text().strip()
            raise SystemExit(f"another rdqa run holds {self.path}: {old} (remove it if that run is dead)")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.path.write_text(f"{time.strftime('%F %T')} pid={__import__('os').getpid()}")
        return self

    def __exit__(self, *a):
        try:
            self.path.unlink()
        except FileNotFoundError:
            pass


_lock = threading.Lock()
