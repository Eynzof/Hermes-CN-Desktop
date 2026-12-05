"""Seed deterministic sessions for the Desktop perf benchmark.

Run with the Core venv's interpreter and HERMES_HOME pointing at the e2e
runtime home (bench.mjs does both):

    HERMES_HOME=e2e/.runtime/hermes-home  <core>/.venv/bin/python scripts/perf/seed.py

Writes through Core's own SessionDB so the rows are exactly what
`/api/sessions/{id}/messages` serves for a real conversation:

  * one long session: 50 turns = 500 messages, 200 tool calls
    (user -> 4 x [assistant tool_call, tool result] -> final markdown answer)
  * ten short sessions used by the switch scenario, each ending with a unique
    marker the benchmark waits for.

Prints a JSON manifest (ids, titles, markers) on stdout.
"""

from __future__ import annotations

import json
import sys
import time

from hermes_state import SessionDB

LONG_TURNS = 50
TOOLS_PER_TURN = 4
SWITCH_SESSIONS = 10
SWITCH_TURNS = 6

TOOLS = [
    ("terminal", lambda t, i: {"command": f"pnpm --filter @hermes/web test -- run case-{t}-{i}"}),
    ("read_file", lambda t, i: {"path": f"web/src/components/chat/part-{t}-{i}.tsx"}),
    ("search_files", lambda t, i: {"pattern": f"useSession{t}", "path": "web/src"}),
    ("patch", lambda t, i: {"path": f"web/src/lib/module-{t}.ts", "old": "a", "new": "b"}),
]


def tool_output(name: str, turn: int, index: int) -> str:
    if name == "terminal":
        lines = [f"[{k:03d}] ✓ suite-{turn}-{index} › case {k} ({k * 3 % 17}ms)" for k in range(40)]
        return json.dumps({"output": "\n".join(lines), "exit_code": 0}, ensure_ascii=False)
    if name == "read_file":
        body = "\n".join(
            f"{k + 1:>4}|export function Part{turn}_{k}() {{ return <div className=\"row\">{k}</div>; }}"
            for k in range(60)
        )
        return json.dumps({"content": body, "total_lines": 60}, ensure_ascii=False)
    if name == "search_files":
        hits = [f"web/src/hooks/use-thing-{k}.ts:{k * 7}: const x = useSession{turn}()" for k in range(25)]
        return json.dumps({"matches": hits}, ensure_ascii=False)
    return json.dumps({"success": True, "diff": f"--- a\n+++ b\n@@ -1 +1 @@\n-a{turn}\n+b{turn}"}, ensure_ascii=False)


def final_answer(turn: int, marker: str | None = None) -> str:
    parts = [
        f"## 第 {turn + 1} 轮结论",
        "",
        "已经检查了相关模块，主要改动如下：",
        "",
        f"- 修复了 `useSession{turn}` 在切换会话时重复请求的问题；",
        "- 补充了回归测试，覆盖**空列表**、*单条记录*和超长标题三种情况；",
        "- 清理了两处未使用的导入。",
        "",
        "| 文件 | 改动 | 说明 |",
        "|---|---|---|",
        f"| `web/src/lib/module-{turn}.ts` | +12 / -4 | 合并重复分支 |",
        f"| `web/src/hooks/use-thing-{turn}.ts` | +3 / -1 | 修正依赖数组 |",
        "",
        "```ts",
        f"export function compute{turn}(items: number[]): number {{",
        "  return items.reduce((sum, value) => sum + value * 2, 0);",
        "}",
        "```",
        "",
        "测试全部通过，可以继续下一步。" * 2,
    ]
    if marker:
        parts += ["", marker]
    return "\n".join(parts)


def write_turns(db: SessionDB, sid: str, turns: int, tools_per_turn: int, t0: float, end_marker: str | None) -> int:
    ts = t0
    count = 0

    def add(**kw):
        nonlocal ts, count
        ts += 1.0
        db.append_message(sid, timestamp=ts, **kw)
        count += 1

    for turn in range(turns):
        add(role="user", content=f"请检查第 {turn + 1} 个模块，并修复发现的问题（性能基准数据 #{turn}）。")
        for i in range(tools_per_turn):
            name, args = TOOLS[i % len(TOOLS)]
            call_id = f"call_{sid[-6:]}_{turn}_{i}"
            add(
                role="assistant",
                content="",
                tool_calls=[{
                    "id": call_id,
                    "type": "function",
                    "function": {"name": name, "arguments": json.dumps(args(turn, i), ensure_ascii=False)},
                }],
                finish_reason="tool_calls",
            )
            add(role="tool", content=tool_output(name, turn, i), tool_name=name, tool_call_id=call_id)
        is_last = turn == turns - 1
        add(role="assistant", content=final_answer(turn, end_marker if is_last else None), finish_reason="stop")
    return count


def main() -> None:
    db = SessionDB()
    base = time.time() - 3 * 86400
    manifest = {"long": None, "switch": []}

    long_id = "perf_long_500"
    db.create_session(long_id, "tui", model="fake-model", cwd="/tmp/perf")
    db.set_session_title(long_id, "性能基准·长对话")
    n = write_turns(db, long_id, LONG_TURNS, TOOLS_PER_TURN, base, "PERF-LONG-END")
    manifest["long"] = {"id": long_id, "title": "性能基准·长对话", "marker": "PERF-LONG-END", "messages": n,
                        "toolCalls": LONG_TURNS * TOOLS_PER_TURN}

    for k in range(SWITCH_SESSIONS):
        sid = f"perf_switch_{k:02d}"
        title = f"性能基准·切换 {k + 1:02d}"
        marker = f"PERF-SWITCH-{k + 1:02d}-END"
        db.create_session(sid, "tui", model="fake-model", cwd="/tmp/perf")
        db.set_session_title(sid, title)
        # Later index = more recent, so they sit together near the top.
        n = write_turns(db, sid, SWITCH_TURNS, 1, base + 3600 * (k + 1), marker)
        manifest["switch"].append({"id": sid, "title": title, "marker": marker, "messages": n})

    json.dump(manifest, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
