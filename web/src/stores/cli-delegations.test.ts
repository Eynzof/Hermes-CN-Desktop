import { createStore } from "jotai";
import { describe, expect, it } from "vitest";

import { applyGatewayEventAtom } from "./chat";
import { classifyCliDelegation, tokenizeShellCommand } from "../lib/cli-delegation";
import type { GatewayEvent } from "@hermes/protocol";

import {
  activeCliDelegationCount,
  clearFinishedCliDelegationsAtom,
  cliDelegationsBySessionAtom,
  entryFromHistoryToolPart,
  routeCliDelegationGatewayEventAtom,
} from "./cli-delegations";

const SID = "sess-1";

const ev = (type: string, payload: Record<string, unknown>): GatewayEvent =>
  ({ type, session_id: SID, payload }) as GatewayEvent;

const resultLine =
  '{"type":"result","subtype":"success","session_id":"cc-1","num_turns":3,"total_cost_usd":0.02,"is_error":false}';

function makeStore() {
  const store = createStore();
  const route = (event: GatewayEvent, now = 1000) =>
    store.set(routeCliDelegationGatewayEventAtom, event, now);
  const list = () => store.get(cliDelegationsBySessionAtom)[SID] ?? [];
  return { route, list };
}

describe("事件源路径（新内核 delegation.cli.*）", () => {
  it("started → output → completed 全链路", () => {
    const { route, list } = makeStore();
    route(
      ev("delegation.cli.started", {
        delegation_id: "call-1",
        tool_id: "call-1",
        agent: "claude-code",
        mode: "print",
        execution: "background",
        command_redacted: "claude -p 'Summarize' --output-format stream-json",
        prompt_excerpt: "Summarize",
        workdir: "/repo",
        flags: { background: true, output_format: "stream-json" },
      }),
    );
    expect(list()).toHaveLength(1);
    expect(list()[0]).toMatchObject({
      id: "call-1",
      agent: "claude-code",
      origin: "events",
      execution: "background",
      status: "running",
      promptExcerpt: "Summarize",
      workdir: "/repo",
    });

    route(
      ev("delegation.cli.output", {
        delegation_id: "call-1",
        chunk: "hello ",
        truncated: false,
        events: [{ kind: "text", text: "hello" }],
      }),
    );
    route(
      ev("delegation.cli.output", {
        delegation_id: "call-1",
        chunk: "world",
        truncated: false,
        events: [{ kind: "tool_use", tool_name: "Bash" }],
      }),
    );
    expect(list()[0]!.outputTail).toBe("hello world");
    expect(list()[0]!.timeline).toEqual([
      { kind: "text", text: "hello" },
      expect.objectContaining({ kind: "tool_use", toolName: "Bash" }),
    ]);

    route(
      ev("delegation.cli.completed", {
        delegation_id: "call-1",
        agent: "claude-code",
        execution: "background",
        status: "completed",
        exit_code: 0,
        duration_s: 12.5,
        output_tail: "final tail",
        result: { session_id: "cc-1", num_turns: 3, input_tokens: 120, output_tokens: 30 },
      }),
      2000,
    );
    expect(list()[0]).toMatchObject({
      status: "completed",
      exitCode: 0,
      durationS: 12.5,
      outputTail: "final tail",
      completedAt: 2000,
      result: { sessionId: "cc-1", numTurns: 3, inputTokens: 120, outputTokens: 30 },
    });
  });

  it("started 升级同 id 的 fallback 临时条目并保留 startedAt", () => {
    const { route, list } = makeStore();
    route(
      ev("tool.start", { tool_id: "call-2", name: "terminal", context: "Running claude -p 'do it'" }),
      500,
    );
    expect(list()[0]).toMatchObject({ id: "call-2", origin: "fallback", startedAt: 500 });

    route(
      ev("delegation.cli.started", {
        delegation_id: "call-2",
        agent: "claude-code",
        mode: "print",
        execution: "foreground",
        prompt_excerpt: "do it",
      }),
      600,
    );
    expect(list()).toHaveLength(1);
    expect(list()[0]).toMatchObject({ origin: "events", startedAt: 500, promptExcerpt: "do it" });
  });

  it("原生终态丢失时由 tool.complete 收口，不再永久转圈", () => {
    const { route, list } = makeStore();
    route(ev("delegation.cli.started", { delegation_id: "call-3", agent: "codex", execution: "foreground" }));
    route(
      ev("tool.complete", {
        tool_id: "call-3",
        name: "terminal",
        args: { command: "codex exec 'x'" },
        result: {
          output: "workdir: /repo\nmodel: gpt-5.6-sol\ntokens used\n1,024\ndone",
          exit_code: 0,
        },
      }),
    );
    expect(list()[0]).toMatchObject({
      status: "completed",
      origin: "events",
      workdir: "/repo",
      result: { model: "gpt-5.6-sol", totalTokens: 1024 },
    });
  });

  it("原生 completed 已到达时忽略晚到的 tool.complete", () => {
    const { route, list } = makeStore();
    route(ev("delegation.cli.started", { delegation_id: "call-3b", agent: "codex", execution: "foreground" }));
    route(ev("delegation.cli.completed", {
      delegation_id: "call-3b",
      status: "completed",
      output_tail: "native",
      result: { total_tokens: 42 },
    }));
    route(ev("tool.complete", {
      tool_id: "call-3b",
      name: "terminal",
      args: { command: "codex exec 'x'" },
      result: { output: "fallback", exit_code: 0 },
    }));
    expect(list()[0]).toMatchObject({
      status: "completed",
      outputTail: "native",
      result: { totalTokens: 42 },
    });
  });

  it("原生后台的启动 tool.complete 不会提前标记结束", () => {
    const { route, list } = makeStore();
    route(ev("delegation.cli.started", {
      delegation_id: "call-3c",
      agent: "claude-code",
      execution: "background",
    }));
    route(ev("tool.complete", {
      tool_id: "call-3c",
      name: "terminal",
      args: { command: "claude -p x", background: true },
      result: { output: "Background process started", session_id: "proc-1", exit_code: 0 },
    }));
    expect(list()[0]!.status).toBe("running");
  });

  it("支持 dsh 与 gemini 原生 delegation.cli.* 全生命周期", () => {
    const { route, list } = makeStore();
    for (const [id, agent, mode, excerpt, model] of [
      ["call-dsh", "dsh", "headless", "修复 parser 单测", "deepseek-v4-pro"],
      ["call-gem", "gemini", "print", "审查 API 路由", "gemini-2.5-pro"],
    ] as const) {
      route(
        ev("delegation.cli.started", {
          delegation_id: id,
          tool_id: id,
          agent,
          mode,
          execution: "foreground",
          prompt_excerpt: excerpt,
          workdir: "/repo",
          flags: { model },
        }),
        1000,
      );
      route(
        ev("delegation.cli.output", {
          delegation_id: id,
          chunk: `running ${agent}\n`,
          events: [
            { kind: "init", session_id: `${id}-sess`, model, workdir: "/repo" },
            { kind: "tool_use", tool_name: "read_file", text: "src/index.ts" },
          ],
        }),
        1500,
      );
      route(
        ev("delegation.cli.completed", {
          delegation_id: id,
          agent,
          execution: "foreground",
          status: "completed",
          exit_code: 0,
          duration_s: 3.2,
          output_tail: "done",
          result: { session_id: `${id}-sess`, model, total_tokens: 512 },
        }),
        4200,
      );
    }

    expect(list()).toHaveLength(2);
    expect(list()[0]).toMatchObject({
      id: "call-dsh",
      agent: "dsh",
      status: "completed",
      promptExcerpt: "修复 parser 单测",
      result: { sessionId: "call-dsh-sess", model: "deepseek-v4-pro", totalTokens: 512 },
    });
    expect(list()[1]).toMatchObject({
      id: "call-gem",
      agent: "gemini",
      status: "completed",
      promptExcerpt: "审查 API 路由",
      result: { sessionId: "call-gem-sess", model: "gemini-2.5-pro", totalTokens: 512 },
    });
  });
});

describe("回退路径（旧内核）", () => {
  it("前台：tool.start 临时判定 → tool.complete 权威终态并解析 stream-json", () => {
    const { route, list } = makeStore();
    route(
      ev("tool.start", {
        tool_id: "call-4",
        name: "terminal",
        context: "Running claude -p 'Analyze auth.py' --output-format st",
      }),
    );
    expect(list()[0]).toMatchObject({ status: "running", origin: "fallback", agent: "claude-code" });

    route(
      ev("tool.complete", {
        tool_id: "call-4",
        name: "terminal",
        duration_s: 8.2,
        args: { command: "claude -p 'Analyze auth.py' --output-format stream-json --verbose" },
        result: { output: `{"type":"system","subtype":"init","session_id":"cc-1"}\n${resultLine}`, exit_code: 0 },
      }),
    );
    expect(list()[0]).toMatchObject({
      status: "completed",
      durationS: 8.2,
      exitCode: 0,
      result: expect.objectContaining({ sessionId: "cc-1", numTurns: 3 }),
    });
    expect(list()[0]!.timeline.some((e) => e.kind === "result")).toBe(true);
  });

  it("误报删除：complete 的全量命令判定不是委派", () => {
    const { route, list } = makeStore();
    route(
      ev("tool.start", { tool_id: "call-5", name: "terminal", context: "Running claude --version" }),
    );
    // context 截断可能导致临时误判——这里手工构造一个更极端的：context 判成委派
    route(
      ev("tool.start", { tool_id: "call-5b", name: "terminal", context: "Running claude -p x" }),
    );
    route(
      ev("tool.complete", {
        tool_id: "call-5b",
        name: "terminal",
        args: { command: "claude --version" },
        result: { output: "2.1.212", exit_code: 0 },
      }),
    );
    expect(list().some((item) => item.id === "call-5b")).toBe(false);
  });

  it("后台委派标 detached（旧内核不跟踪）", () => {
    const { route, list } = makeStore();
    route(
      ev("tool.complete", {
        tool_id: "call-6",
        name: "terminal",
        args: { command: "codex exec --full-auto 'refactor'", background: true, pty: true },
        result: { output: "Background process started", session_id: "proc_1", exit_code: 0 },
      }),
    );
    expect(list()[0]).toMatchObject({ status: "detached", execution: "background", agent: "codex" });
    expect(activeCliDelegationCount(list())).toBe(0);
  });

  it("无 tool.start 时 complete 直接落成完成态；失败映射 failed", () => {
    const { route, list } = makeStore();
    route(
      ev("tool.complete", {
        tool_id: "call-7",
        name: "terminal",
        args: { command: "claude -p 'quick'" },
        result: { output: "boom", exit_code: 1, error: "exit 1" },
      }),
    );
    expect(list()[0]).toMatchObject({ status: "failed", exitCode: 1, errorText: "exit 1" });
  });

  it("Canonical tool.complete 字符串型 result + is_error=true 准确落入 failed 并保留错误详情", () => {
    const { route, list } = makeStore();
    const errText = "pty requires background=true in headless mode";
    route(
      ev("tool.complete", {
        tool_id: "call-canon-err",
        name: "terminal",
        args: {
          command: 'codex exec -m gpt-6.3-astra --effort high --sandbox workspace-write "修复登录问题"',
          pty: true,
        },
        is_error: true,
        result: JSON.stringify({ error: errText }),
      }),
    );
    expect(list()[0]).toMatchObject({
      id: "call-canon-err",
      agent: "codex",
      status: "failed",
      promptExcerpt: "修复登录问题",
      errorText: errText,
    });

    route(
      ev("tool.complete", {
        tool_id: "call-canon-exit",
        name: "terminal",
        args: { command: "dsh headless --json 'run tests'" },
        is_error: true,
        result: JSON.stringify({ output: "failed test", exit_code: 1 }),
      }),
    );
    expect(list()[1]).toMatchObject({
      id: "call-canon-exit",
      agent: "dsh",
      status: "failed",
      exitCode: 1,
    });

    route(
      ev("tool.complete", {
        tool_id: "call-canon-status",
        name: "terminal",
        args: { command: "gemini -p 'check repo' -o json" },
        result: JSON.stringify({ status: "error", message: "missing GEMINI_API_KEY" }),
      }),
    );
    expect(list()[2]).toMatchObject({
      id: "call-canon-status",
      agent: "gemini",
      status: "failed",
      errorText: "missing GEMINI_API_KEY",
    });

    route(
      ev("tool.complete", {
        tool_id: "call-canon-blank-err",
        name: "terminal",
        args: { command: "codex exec 'check whitespace error'" },
        result: JSON.stringify({ output: "ok", error: "   ", exit_code: 0 }),
      }),
    );
    expect(list()[3]).toMatchObject({
      id: "call-canon-blank-err",
      agent: "codex",
      status: "completed",
      exitCode: 0,
    });
    expect(list()[3]!.errorText).toBeUndefined();
  });

  it("message.start 不清空（后台委派跨回合存续）", () => {
    const { route, list } = makeStore();
    route(
      ev("tool.complete", {
        tool_id: "call-8",
        name: "terminal",
        args: { command: "codex exec 'x'", background: true },
        result: { output: "Background process started", session_id: "proc_2", exit_code: 0 },
      }),
    );
    route(ev("message.start", {}));
    expect(list()).toHaveLength(1);
  });

  it("clearFinishedCliDelegationsAtom 清掉终态与 detached，保留 running", () => {
    const store = createStore();
    const route = (event: GatewayEvent, now = 1000) =>
      store.set(routeCliDelegationGatewayEventAtom, event, now);
    route(ev("delegation.cli.started", { delegation_id: "run-1", agent: "claude-code", execution: "background" }));
    route(ev("delegation.cli.started", { delegation_id: "done-1", agent: "codex", execution: "foreground" }));
    route(ev("delegation.cli.completed", { delegation_id: "done-1", status: "completed" }));

    store.set(clearFinishedCliDelegationsAtom, [SID, undefined]);
    expect(store.get(cliDelegationsBySessionAtom)[SID]!.map((e) => e.id)).toEqual(["run-1"]);
  });

  it("每会话 cap 20 条", () => {
    const { route, list } = makeStore();
    for (let i = 0; i < 25; i += 1) {
      route(
        ev("tool.complete", {
          tool_id: `call-cap-${i}`,
          name: "terminal",
          args: { command: `claude -p 'task ${i}'` },
          result: { output: "ok", exit_code: 0 },
        }),
      );
    }
    expect(list()).toHaveLength(20);
    expect(list()[0]!.id).toBe("call-cap-5");
  });
});

describe("历史重载恢复", () => {
  it("terminal + 委派命令 + stream-json 输出 → 完成态条目", () => {
    const entry = entryFromHistoryToolPart({
      toolCallId: "hist-1",
      name: "terminal",
      state: "done",
      input: { command: "claude -p 'Analyze' --output-format stream-json" },
      output: { output: resultLine, exit_code: 0 },
      startedAt: 100,
      completedAt: 200,
    });
    expect(entry).toMatchObject({
      id: "hist-1",
      agent: "claude-code",
      status: "completed",
      result: expect.objectContaining({ sessionId: "cc-1" }),
    });
  });

  it("非委派或非 terminal → null", () => {
    expect(
      entryFromHistoryToolPart({ toolCallId: "h2", name: "terminal", state: "done", input: { command: "ls" } }),
    ).toBeNull();
    expect(
      entryFromHistoryToolPart({ toolCallId: "h3", name: "read_file", state: "done", input: { path: "/x" } }),
    ).toBeNull();
  });

  it("后台委派历史 → detached", () => {
    const entry = entryFromHistoryToolPart({
      toolCallId: "h4",
      name: "terminal",
      state: "done",
      input: { command: "codex exec --json 'x'", background: true },
      output: { output: "Background process started", session_id: "proc_9" },
    });
    expect(entry).toMatchObject({ status: "detached", execution: "background" });
  });

  it("历史工具结果包含 JSON 字符串 error 或非零退出码时准确恢复为 failed", () => {
    const errText = "pty requires background=true in headless mode";
    const entry = entryFromHistoryToolPart({
      toolCallId: "h-err-str",
      name: "terminal",
      state: "done",
      input: { command: "codex exec --effort high 'fix bug'", pty: true },
      output: JSON.stringify({ error: errText }),
    });
    expect(entry).toMatchObject({
      id: "h-err-str",
      agent: "codex",
      status: "failed",
      promptExcerpt: "fix bug",
      errorText: errText,
    });

    const exitEntry = entryFromHistoryToolPart({
      toolCallId: "h-err-exit",
      name: "terminal",
      state: "done",
      input: { command: "gemini -p 'audit code' -o json" },
      output: JSON.stringify({ output: "auth failed", exit_code: 41 }),
    });
    expect(exitEntry).toMatchObject({
      id: "h-err-exit",
      agent: "gemini",
      status: "failed",
      exitCode: 41,
    });
  });
});

it("clears completed delegations only in the selected profile", () => {
  const store = createStore();
  for (const profile of ["work", "other"]) {
    const payload = { delegation_id: "shared", agent: "codex" };
    for (const kind of ["started", "completed"]) {
      store.set(routeCliDelegationGatewayEventAtom, { ...ev(`delegation.cli.${kind}`, payload), profile });
    }
  }
  store.set(clearFinishedCliDelegationsAtom, [SID], "work");
  expect(store.get(cliDelegationsBySessionAtom)[SID]).toMatchObject([
    { id: "shared", profile: "other", status: "completed" },
  ]);
});

describe("Windows CLI launchers", () => {
  it.each([
    "\\\\server\\share\\codex.cmd", "\\tools\\codex.cmd", "node_modules\\.bin\\codex.cmd",
  ])("keeps unquoted Windows separators in %s and preserves prompt escapes", (path) => {
    const command = path + ' exec "fix \\"it\\""';
    expect(tokenizeShellCommand(command)).toEqual([path, "exec", 'fix "it"']);
    expect(classifyCliDelegation(command)).toMatchObject({ agent: "codex", promptExcerpt: 'fix "it"' });
    expect(classifyCliDelegation(path + " login")).toBeNull();
  });

  it("retains POSIX escaping for unquoted and quoted arguments", () => {
    expect(tokenizeShellCommand('codex exec foo\\ bar\\|x \\"hi\\" "say \\"hi\\""')).toEqual([
      "codex", "exec", "foo bar|x", '"hi"', 'say "hi"',
    ]);
  });

  it("keeps a launcher fallback live after a native delegation on the same unlabelled stream", () => {
    const store = createStore();
    const send = (event: GatewayEvent) => store.set(applyGatewayEventAtom, event, false, "work");
    send(ev("delegation.cli.started", { delegation_id: "native", agent: "codex" }));
    send(ev("tool.start", { name: "terminal", tool_id: "win", context: "Running codex.cmd exec demo" }));
    expect(store.get(cliDelegationsBySessionAtom)[SID]).toMatchObject([
      { id: "native", profile: "work", origin: "events" },
      { id: "win", profile: "work", origin: "fallback", status: "running" },
    ]);
    send(ev("delegation.cli.started", { delegation_id: "win", agent: "codex" }));
    expect(store.get(cliDelegationsBySessionAtom)[SID]).toHaveLength(2);
    expect(store.get(cliDelegationsBySessionAtom)[SID]?.[1]?.origin).toBe("events");
  });

  it.each([
    ["claude", "CLAUDE.EXE", "-p test", "auth status"],
    ["codex", "codex.cmd", "exec test", "login"],
    ["dsh", "dsh.exe", "headless test", "headless --help"],
    ["gemini", "GeMiNi.CmD", "-p test", "--version"],
  ])("recognizes %s in start, completion, and history without accepting maintenance commands", (base, exe, args, maintenance) => {
    const command = `${exe} ${args}`;
    const spec = classifyCliDelegation(`${base} ${args}`);
    expect(spec).not.toBeNull();
    expect(classifyCliDelegation(command)).toEqual(spec);
    expect(classifyCliDelegation(`"C:\\Program Files\\${exe}" ${args}`)).toEqual(spec);
    expect(classifyCliDelegation(`C:\\tools\\${exe} ${args}`)).toEqual(spec);
    expect(classifyCliDelegation(`${exe} ${maintenance}`)).toBeNull();
    expect(classifyCliDelegation(`${exe}.bak ${args}`)).toBeNull();

    const { route, list } = makeStore();
    const tool = { name: "terminal", tool_id: "win" };
    route(ev("tool.start", { ...tool, context: `Running ${command}` }));
    expect(list()[0]).toMatchObject({ agent: spec!.agent, status: "running" });
    route(ev("tool.complete", { ...tool, args: { command }, result: { output: "done", exit_code: 0 } }));
    expect(list()[0]).toMatchObject({ agent: spec!.agent, status: "completed", command });
    const part = { name: "terminal", toolCallId: "win", state: "done" };
    expect(entryFromHistoryToolPart({ ...part, input: { command } })).toMatchObject({ agent: spec!.agent, command });
    expect(entryFromHistoryToolPart({ ...part, input: { command: `${exe} ${maintenance}` } })).toBeNull();
  });
});
