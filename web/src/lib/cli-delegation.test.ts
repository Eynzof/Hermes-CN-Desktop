// CLI 委派分类器与输出解析的表驱动单测。
//
// FIXTURES 与后端共用同一份字面用例
// （Hermes-CN-Core: tests/tui_gateway/test_cli_delegation_classifier.py），
// 改动任意一侧必须同步另一侧——两边的分类语义必须一致，否则旧内核回退
// 模式下前端会与新内核事件判定不一致。
import { describe, expect, it } from "vitest";

import {
  classifyCliDelegation,
  classifyFromContext,
  extractClaudeResult,
  extractCodexResult,
  extractDshResult,
  extractGeminiResult,
  extractResult,
  parseClaudeStreamJsonLine,
  parseCodexJsonlLine,
  parseDshJsonlLine,
  parseGeminiJsonLine,
  subEventFromWire,
  timelineFromOutput,
  type CliDelegationAgent,
} from "./cli-delegation";

interface FixtureExpect {
  agent: CliDelegationAgent;
  mode: string;
  prompt: string;
  workdir?: string | null;
  flags?: Record<string, unknown>;
}

interface Fixture {
  name: string;
  command: string;
  args: Record<string, unknown>;
  expect: FixtureExpect | null;
}

const FIXTURES: Fixture[] = [
  {
    name: "claude-print-basic",
    command:
      "claude -p 'Add error handling to all API calls in src/' --allowedTools 'Read,Edit' --max-turns 10",
    args: { workdir: "/proj" },
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "Add error handling to all API calls in src/",
      workdir: "/proj",
      flags: { print: true, max_turns: 10 },
    },
  },
  {
    name: "claude-output-json",
    command: "claude -p 'Analyze auth.py for security issues' --output-format json --max-turns 5",
    args: {},
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "Analyze auth.py for security issues",
      flags: { output_format: "json", max_turns: 5 },
    },
  },
  {
    name: "claude-stream-json",
    command:
      "claude -p 'Write a summary' --output-format stream-json --verbose --include-partial-messages",
    args: { background: true },
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "Write a summary",
      flags: {
        output_format: "stream-json",
        verbose: true,
        include_partial_messages: true,
        background: true,
      },
    },
  },
  {
    name: "claude-pipe-tail",
    command: 'cat notes.md | claude -p "Summarize this document"',
    args: {},
    expect: { agent: "claude-code", mode: "print", prompt: "Summarize this document" },
  },
  {
    name: "claude-pipe-head",
    command: "claude -p 'Explain X' --output-format stream-json --verbose | jq -rj '.text'",
    args: {},
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "Explain X",
      flags: { output_format: "stream-json" },
    },
  },
  {
    name: "claude-cd-workdir",
    command: "cd /repo && claude -p 'fix tests'",
    args: {},
    expect: { agent: "claude-code", mode: "print", prompt: "fix tests", workdir: "/repo" },
  },
  {
    name: "claude-env-prefix",
    command: "ANTHROPIC_MODEL=opus claude -p hi",
    args: {},
    expect: { agent: "claude-code", mode: "print", prompt: "hi" },
  },
  {
    name: "claude-timeout-wrapper",
    command: "timeout 300 claude -p 'long task'",
    args: {},
    expect: { agent: "claude-code", mode: "print", prompt: "long task" },
  },
  {
    name: "claude-bash-lc",
    command: "bash -lc \"claude -p 'quoted task' --output-format json\"",
    args: {},
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "quoted task",
      flags: { output_format: "json" },
    },
  },
  {
    name: "claude-resume",
    command: "claude -p 'Continue the refactor' --resume abc-123 --max-turns 5",
    args: {},
    expect: {
      agent: "claude-code",
      mode: "resume",
      prompt: "Continue the refactor",
      flags: { resume_session: "abc-123" },
    },
  },
  {
    name: "claude-continue",
    command: "claude --continue -p 'keep going'",
    args: {},
    expect: { agent: "claude-code", mode: "resume", prompt: "keep going", flags: { continue: true } },
  },
  {
    name: "claude-interactive-bare",
    command: "claude",
    args: { pty: true },
    expect: { agent: "claude-code", mode: "interactive", prompt: "", flags: { pty: true } },
  },
  {
    name: "claude-redirect",
    command: "claude -p 'Start refactor' --output-format json > /tmp/session.json",
    args: {},
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "Start refactor",
      flags: { output_format: "json" },
    },
  },
  {
    name: "chained-after-build",
    command: "echo done && claude -p 'after build'",
    args: {},
    expect: { agent: "claude-code", mode: "print", prompt: "after build" },
  },
  {
    name: "codex-exec",
    command: "codex exec 'Add dark mode toggle to settings'",
    args: { pty: true },
    expect: {
      agent: "codex",
      mode: "exec",
      prompt: "Add dark mode toggle to settings",
      flags: { pty: true },
    },
  },
  {
    name: "codex-exec-background",
    command: "codex exec --full-auto 'Refactor the auth module'",
    args: { background: true, pty: true },
    expect: {
      agent: "codex",
      mode: "exec",
      prompt: "Refactor the auth module",
      flags: { full_auto: true, background: true, pty: true },
    },
  },
  {
    name: "codex-exec-json",
    command: "codex exec --json --full-auto 'task'",
    args: {},
    expect: { agent: "codex", mode: "exec", prompt: "task", flags: { json: true, full_auto: true } },
  },
  {
    name: "codex-dynamic-cd-not-reported-as-dollar",
    command: "cd $(mktemp -d) && git init -q && codex exec 'task'",
    args: {},
    expect: { agent: "codex", mode: "exec", prompt: "task", workdir: null },
  },
  {
    name: "codex-review",
    command: "codex review --base origin/main",
    args: {},
    expect: { agent: "codex", mode: "review", prompt: "" },
  },
  {
    name: "codex-cd-flag-before-subcommand",
    command: "codex -C /work exec 'task'",
    args: {},
    expect: { agent: "codex", mode: "exec", prompt: "task", workdir: "/work" },
  },
  {
    name: "codex-resume",
    command: "codex resume 019a-xyz 'continue the task'",
    args: {},
    expect: {
      agent: "codex",
      mode: "resume",
      prompt: "continue the task",
      flags: { resume_session: "019a-xyz" },
    },
  },
  {
    name: "codex-exec-effort-and-sandbox-flags",
    command:
      'codex exec -m gpt-6.3-astra --effort high --sandbox workspace-write --json -o codex_last_msg.txt "你现在是执行开发者，请完成修复"',
    args: {},
    expect: {
      agent: "codex",
      mode: "exec",
      prompt: "你现在是执行开发者，请完成修复",
      flags: { model: "gpt-6.3-astra", effort: "high", sandbox: "workspace-write", json: true },
    },
  },
  {
    name: "codex-exec-config-and-extended-value-flags",
    command:
      'codex exec -c model_reasoning_effort=high --add-dir /extra -a never --color never --enable multi_agent --disable legacy --web-search live --reasoning-summary concise --verbosity high --service-tier flex --approvals-reviewer user "fix auth bug"',
    args: {},
    expect: {
      agent: "codex",
      mode: "exec",
      prompt: "fix auth bug",
    },
  },
  {
    name: "codex-exec-equals-and-double-dash",
    command:
      'codex exec --model=gpt-6.3-astra --effort=max --config=model_reasoning_effort=max -- "--version should stay in prompt"',
    args: {},
    expect: {
      agent: "codex",
      mode: "exec",
      prompt: "--version should stay in prompt",
      flags: { model: "gpt-6.3-astra", effort: "max" },
    },
  },
  {
    name: "claude-print-effort-and-extended-value-flags",
    command:
      'claude -p --effort high --agent reviewer -n "review-run" --max-budget-usd 3.5 --tools "Read,Edit" --plugin-dir ./plugins "Audit the auth flow"',
    args: {},
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "Audit the auth flow",
      flags: { print: true, effort: "high" },
    },
  },
  {
    name: "claude-print-equals-and-double-dash",
    command: 'claude -p --effort=xhigh -- "--help is prompt text"',
    args: {},
    expect: {
      agent: "claude-code",
      mode: "print",
      prompt: "--help is prompt text",
      flags: { print: true, effort: "xhigh" },
    },
  },
  {
    name: "dsh-headless-basic",
    command:
      "dsh headless --json --permission-mode workspace-write --approval-policy never 'Add unit tests for parser'",
    args: { workdir: "/proj" },
    expect: {
      agent: "dsh",
      mode: "headless",
      prompt: "Add unit tests for parser",
      workdir: "/proj",
      flags: { json: true, permission_mode: "workspace-write", approval_policy: "never" },
    },
  },
  {
    name: "dsh-profile-headless-with-launcher-flags",
    command:
      "dsh --profile headless --patch ./model-override.yml --from-default-profile headless -C /repo --json --approval-policy never 'Summarize module boundaries'",
    args: {},
    expect: {
      agent: "dsh",
      mode: "headless",
      prompt: "Summarize module boundaries",
      workdir: "/repo",
      flags: { json: true, profile: "headless" },
    },
  },
  {
    name: "dsh-custom-profile-with-headless-subcommand",
    command: "dsh --profile deepseek-fast headless --cwd /work --json 'Fix retry loop'",
    args: {},
    expect: {
      agent: "dsh",
      mode: "headless",
      prompt: "Fix retry loop",
      workdir: "/work",
      flags: { json: true, profile: "deepseek-fast" },
    },
  },
  {
    name: "dsh-headless-resume-and-add-dir",
    command:
      "dsh headless --json --session-id session-abc --add-dir /repo/.git --approval-policy never 'Fix empty input edge case'",
    args: {},
    expect: {
      agent: "dsh",
      mode: "resume",
      prompt: "Fix empty input edge case",
      flags: { json: true, resume_session: "session-abc" },
    },
  },
  {
    name: "dsh-headless-stdin-pipe",
    command: "git diff origin/main...HEAD | dsh headless --json --approval-policy never -",
    args: {},
    expect: {
      agent: "dsh",
      mode: "headless",
      prompt: "",
      flags: { json: true },
    },
  },
  { name: "dsh-help-excluded", command: "dsh headless --help", args: {}, expect: null },
  { name: "dsh-version-excluded", command: "dsh --version", args: {}, expect: null },
  { name: "dsh-dump-config-excluded", command: "dsh headless --dump-config", args: {}, expect: null },
  {
    name: "dsh-dump-default-config-excluded",
    command: "dsh --profile headless --dump-default-config",
    args: {},
    expect: null,
  },
  { name: "dsh-plugin-excluded", command: "dsh plugin --profile headless add foo", args: {}, expect: null },
  { name: "dsh-auth-excluded", command: "dsh auth status", args: {}, expect: null },
  { name: "dsh-login-excluded", command: "dsh login", args: {}, expect: null },
  { name: "dsh-config-excluded", command: "dsh config list", args: {}, expect: null },
  {
    name: "gemini-prompt-short-flag",
    command: "gemini -p 'Explain the request lifecycle' --approval-mode plan -o json",
    args: { workdir: "/proj" },
    expect: {
      agent: "gemini",
      mode: "print",
      prompt: "Explain the request lifecycle",
      workdir: "/proj",
      flags: { print: true, approval_mode: "plan", output_format: "json" },
    },
  },
  {
    name: "gemini-value-flags-and-stream-json",
    command:
      "gemini -m gemini-2.5-pro -o stream-json --approval-mode auto_edit --include-directories ../shared --sandbox docker --prompt 'Align API types'",
    args: { background: true },
    expect: {
      agent: "gemini",
      mode: "print",
      prompt: "Align API types",
      flags: {
        print: true,
        model: "gemini-2.5-pro",
        output_format: "stream-json",
        approval_mode: "auto_edit",
        sandbox: "docker",
        background: true,
      },
    },
  },
  {
    name: "gemini-resume-with-prompt",
    command: "gemini --resume latest -p 'Now add unit tests' --approval-mode auto_edit -o json",
    args: {},
    expect: {
      agent: "gemini",
      mode: "resume",
      prompt: "Now add unit tests",
      flags: { resume_session: "latest", output_format: "json" },
    },
  },
  {
    name: "codex-global-config-before-exec-subcommand",
    command: "codex -c model_reasoning_effort=high --effort=max exec 'Fix race condition'",
    args: {},
    expect: {
      agent: "codex",
      mode: "exec",
      prompt: "Fix race condition",
      flags: { effort: "max" },
    },
  },
  {
    name: "claude-effort-before-utility-subcommand-excluded",
    command: "claude --effort high mcp list",
    args: {},
    expect: null,
  },
  { name: "dsh-web-excluded", command: "dsh web", args: {}, expect: null },
  {
    name: "dsh-web-with-from-default-headless-excluded",
    command: "dsh --profile web --from-default-profile headless",
    args: {},
    expect: null,
  },
  {
    name: "dsh-tui-with-from-default-headless-excluded",
    command: "dsh tui --from-default-profile headless",
    args: {},
    expect: null,
  },
  {
    name: "gemini-positional-prompt",
    command: "gemini --model pro --approval-mode plan 'Audit src/auth for race conditions'",
    args: {},
    expect: {
      agent: "gemini",
      mode: "print",
      prompt: "Audit src/auth for race conditions",
      flags: { model: "pro", approval_mode: "plan" },
    },
  },
  {
    name: "gemini-positional-prompt-with-boolean-sandbox",
    command: "gemini --sandbox 'Audit auth module'",
    args: {},
    expect: {
      agent: "gemini",
      mode: "print",
      prompt: "Audit auth module",
      flags: { sandbox: true },
    },
  },
  {
    name: "gemini-interactive-bare",
    command: "gemini",
    args: { pty: true },
    expect: {
      agent: "gemini",
      mode: "interactive",
      prompt: "",
      flags: { pty: true },
    },
  },
  {
    name: "gemini-short-sandbox-value-with-positional-prompt",
    command: "gemini -s docker 'Audit auth module'",
    args: {},
    expect: {
      agent: "gemini",
      mode: "print",
      prompt: "Audit auth module",
      flags: { sandbox: "docker" },
    },
  },
  {
    name: "gemini-short-sandbox-boolean-with-positional-prompt",
    command: "gemini -s 'Audit auth module'",
    args: {},
    expect: {
      agent: "gemini",
      mode: "print",
      prompt: "Audit auth module",
      flags: { sandbox: true },
    },
  },
  {
    name: "gemini-short-sandbox-value-before-utility-excluded",
    command: "gemini -s docker mcp list",
    args: {},
    expect: null,
  },
  {
    name: "gemini-delete-session-equals-excluded",
    command: "gemini --delete-session=abc123",
    args: {},
    expect: null,
  },
  {
    name: "gemini-list-sessions-equals-excluded",
    command: "gemini --list-sessions=true",
    args: {},
    expect: null,
  },
  { name: "gemini-list-sessions-excluded", command: "gemini --list-sessions", args: {}, expect: null },
  { name: "gemini-version-excluded", command: "gemini --version", args: {}, expect: null },
  { name: "gemini-help-excluded", command: "gemini --help", args: {}, expect: null },
  { name: "gemini-mcp-excluded", command: "gemini mcp list", args: {}, expect: null },
  { name: "codex-login-utility", command: "codex login", args: {}, expect: null },
  { name: "claude-version-utility", command: "claude --version", args: {}, expect: null },
  { name: "claude-mcp-utility", command: "claude mcp list", args: {}, expect: null },
  {
    name: "tmux-wrapped-excluded",
    command: "tmux send-keys -t claude-work 'cd /p && claude' Enter",
    args: {},
    expect: null,
  },
  { name: "ssh-remote-excluded", command: "ssh host claude -p x", args: {}, expect: null },
  { name: "which-claude-not-delegation", command: "which claude", args: {}, expect: null },
  {
    name: "npm-install-not-delegation",
    command: "npm install -g @anthropic-ai/claude-code",
    args: {},
    expect: null,
  },
  { name: "unrelated-command", command: "ls -la /tmp", args: {}, expect: null },
];

describe("classifyCliDelegation（与 Core 共享 fixture）", () => {
  for (const fixture of FIXTURES) {
    it(fixture.name, () => {
      const spec = classifyCliDelegation(fixture.command, fixture.args);
      if (fixture.expect === null) {
        expect(spec).toBeNull();
        return;
      }
      expect(spec).not.toBeNull();
      expect(spec!.agent).toBe(fixture.expect.agent);
      expect(spec!.mode).toBe(fixture.expect.mode);
      expect(spec!.promptExcerpt).toBe(fixture.expect.prompt);
      if (fixture.expect.workdir !== undefined) {
        expect(spec!.workdir).toBe(fixture.expect.workdir);
      }
      for (const [key, value] of Object.entries(fixture.expect.flags ?? {})) {
        expect(spec!.flags[key], `flags.${key}`).toEqual(value);
      }
    });
  }

  it("prompt 摘录单行化且截断到 200", () => {
    const prompt = `line one\nline two   with   spaces${"x".repeat(400)}`;
    const spec = classifyCliDelegation(`claude -p '${prompt}'`, {});
    expect(spec).not.toBeNull();
    expect(spec!.promptExcerpt).not.toContain("\n");
    expect(spec!.promptExcerpt.length).toBeLessThanOrEqual(200);
  });
});

describe("classifyFromContext（tool.start 截断预览的临时判定）", () => {
  it("剥掉 friendly 动词前缀 Running", () => {
    const spec = classifyFromContext("Running claude -p 'Analyze auth.py' --output-form");
    expect(spec?.agent).toBe("claude-code");
    expect(spec?.mode).toBe("print");
  });

  it("兼容旧版 terminal: 前缀与裸命令", () => {
    expect(classifyFromContext("terminal: codex exec 'task'")?.agent).toBe("codex");
    expect(classifyFromContext("codex exec 'task'")?.agent).toBe("codex");
  });

  it("非委派 context 返回 null", () => {
    expect(classifyFromContext("Running ls -la /tmp")).toBeNull();
    expect(classifyFromContext(undefined)).toBeNull();
  });
});

describe("输出归一化", () => {
  it("解析 claude stream-json 行", () => {
    expect(
      parseClaudeStreamJsonLine('{"type":"system","subtype":"init","session_id":"s-1","model":"opus"}'),
    ).toEqual([{ kind: "init", sessionId: "s-1", model: "opus" }]);

    const tool = parseClaudeStreamJsonLine(
      '{"type":"assistant","message":{"content":[{"type":"tool_use","name":"Bash","input":{}},{"type":"text","text":"running"}]}}',
    );
    expect(tool).toContainEqual({ kind: "tool_use", toolName: "Bash" });
    expect(tool).toContainEqual({ kind: "text", text: "running" });

    const result = parseClaudeStreamJsonLine(
      '{"type":"result","subtype":"success","session_id":"s-1","num_turns":3,"total_cost_usd":0.01,"is_error":false,"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":20}}',
    );
    expect(result[0]).toMatchObject({
      kind: "result",
      sessionId: "s-1",
      numTurns: 3,
      inputTokens: 10,
      outputTokens: 5,
      cacheReadInputTokens: 20,
    });

    expect(
      parseClaudeStreamJsonLine('{"type":"stream_event","event":{"delta":{"type":"text_delta","text":"h"}}}'),
    ).toEqual([]);
    expect(parseClaudeStreamJsonLine("plain text, not json")).toEqual([]);
  });

  it("解析 codex 两代 JSONL 形态", () => {
    expect(parseCodexJsonlLine('{"id":"1","msg":{"type":"agent_message","message":"done"}}')).toEqual([
      { kind: "text", text: "done" },
    ]);
    const begin = parseCodexJsonlLine(
      '{"id":"2","msg":{"type":"exec_command_begin","command":["git","status"]}}',
    );
    expect(begin[0]).toMatchObject({ kind: "tool_use", toolName: "shell", text: "git status" });

    expect(parseCodexJsonlLine('{"type":"thread.started","thread_id":"t-1","cwd":"/repo"}')).toEqual([
      { kind: "init", sessionId: "t-1", workdir: "/repo" },
    ]);
    const turn = parseCodexJsonlLine('{"type":"turn.completed","usage":{"input_tokens":10,"output_tokens":5}}');
    expect(turn[0]).toMatchObject({ kind: "result", inputTokens: 10, outputTokens: 5 });
    expect(parseCodexJsonlLine('{"type":"turn.failed"}')[0]).toMatchObject({ kind: "result", isError: true });
    expect(parseCodexJsonlLine("garbage {not json")).toEqual([]);
  });

  it("extractClaudeResult 兼容单对象与 stream 末行", () => {
    const whole = extractClaudeResult(
      '{"type":"result","subtype":"success","session_id":"s-9","num_turns":2,"total_cost_usd":0.02,"is_error":false}',
    );
    expect(whole?.sessionId).toBe("s-9");

    const stream = [
      '{"type":"system","subtype":"init","session_id":"s-9","model":"opus"}',
      '{"type":"assistant","message":{"content":[{"type":"text","text":"hi"}]}}',
      '{"type":"result","subtype":"success","session_id":"s-9","num_turns":1,"total_cost_usd":0.005,"is_error":false}',
    ].join("\n");
    expect(extractClaudeResult(stream)?.numTurns).toBe(1);
    expect(extractClaudeResult("plain text output")).toBeUndefined();
  });

  it("extractCodexResult 从 JSONL 尾部提取", () => {
    const output = [
      '{"type":"thread.started","thread_id":"t-2"}',
      '{"type":"item.completed","item":{"type":"agent_message","text":"done"}}',
      '{"type":"turn.completed","usage":{"input_tokens":3,"output_tokens":4}}',
    ].join("\n");
    expect(extractCodexResult(output)?.outputTokens).toBe(4);
    expect(extractCodexResult("no json here")).toBeUndefined();
  });

  it("extractCodexResult 从人类可读输出恢复目录、模型、会话和总 Token", () => {
    const output = [
      "OpenAI Codex v0.145.0",
      "--------",
      "workdir: /private/tmp/codex-run",
      "model: gpt-5.6-sol",
      "session id: 019fa2c2-test",
      "--------",
      "tokens used",
      "10,654",
      "你好",
    ].join("\n");
    expect(extractCodexResult(output)).toEqual({
      workdir: "/private/tmp/codex-run",
      model: "gpt-5.6-sol",
      sessionId: "019fa2c2-test",
      totalTokens: 10654,
    });
    expect(timelineFromOutput("codex", output).some((event) => event.kind === "raw")).toBe(true);
  });

  it("timelineFromOutput 整段解析并 cap", () => {
    const line = '{"type":"assistant","message":{"content":[{"type":"text","text":"t"}]}}';
    const timeline = timelineFromOutput("claude-code", Array(300).fill(line).join("\n"), 200);
    expect(timeline.length).toBeLessThanOrEqual(200);
    expect(timeline[0]).toMatchObject({ kind: "text" });
  });

  it("subEventFromWire 转换 snake_case 线上事件", () => {
    expect(
      subEventFromWire({
        kind: "result",
        session_id: "s",
        workdir: "/repo",
        num_turns: 2,
        total_tokens: 123,
      }),
    ).toMatchObject({ kind: "result", sessionId: "s", workdir: "/repo", numTurns: 2, totalTokens: 123 });
    expect(subEventFromWire({ kind: "nope" })).toBeNull();
    expect(subEventFromWire("str")).toBeNull();
  });

  it("解析 dsh --json NDJSON 行并提取结构化结果", () => {
    expect(
      parseDshJsonlLine('{"type":"session","sessionId":"session-dsh-1","cwd":"/repo","model":"deepseek-v4-pro"}'),
    ).toEqual([{ kind: "init", sessionId: "session-dsh-1", workdir: "/repo", model: "deepseek-v4-pro" }]);

    expect(
      parseDshJsonlLine('{"type":"tool_call","callId":"tc-1","tool":"edit_file","input":{"path":"src/app.ts"}}'),
    ).toEqual([{ kind: "tool_use", toolName: "edit_file", text: "src/app.ts" }]);

    expect(parseDshJsonlLine('{"type":"text","text":"Updated parser"}')).toEqual([
      { kind: "text", text: "Updated parser" },
    ]);

    const finalOk = parseDshJsonlLine(
      '{"type":"final","sessionId":"session-dsh-1","reason":{"kind":"completed"},"text":"All green"}',
    );
    expect(finalOk[0]).toMatchObject({
      kind: "result",
      sessionId: "session-dsh-1",
      subtype: "completed",
      text: "All green",
    });

    const finalErr = parseDshJsonlLine(
      '{"type":"final","sessionId":"session-dsh-1","reason":{"kind":"error"},"text":"test suite failed"}',
    );
    expect(finalErr[0]).toMatchObject({ kind: "result", isError: true, text: "test suite failed" });

    const stream = [
      '{"type":"session","sessionId":"session-dsh-1","cwd":"/repo"}',
      '{"type":"tool_call","callId":"tc-1","tool":"shell","input":{"command":"pnpm test"}}',
      '{"type":"status","phase":"step_end","turn":2,"usage":{"input_tokens":120,"output_tokens":45,"cache_read_input_tokens":30}}',
      '{"type":"final","sessionId":"session-dsh-1","reason":{"kind":"completed"},"text":"Done"}',
    ].join("\n");

    expect(extractDshResult(stream)).toMatchObject({
      sessionId: "session-dsh-1",
      workdir: "/repo",
      numTurns: 2,
      inputTokens: 120,
      outputTokens: 45,
      cacheReadInputTokens: 30,
      text: "Done",
    });
    expect(extractResult("dsh", stream)?.sessionId).toBe("session-dsh-1");
    expect(timelineFromOutput("dsh", stream).some((event) => event.kind === "tool_use")).toBe(true);
  });

  it("解析 gemini -o stream-json 与 -o json 输出", () => {
    expect(
      parseGeminiJsonLine('{"type":"init","session_id":"gem-1","model":"gemini-2.5-pro"}'),
    ).toEqual([{ kind: "init", sessionId: "gem-1", model: "gemini-2.5-pro" }]);

    expect(
      parseGeminiJsonLine('{"type":"message","role":"assistant","content":"Checking routes","delta":true}'),
    ).toEqual([{ kind: "text", text: "Checking routes" }]);
    expect(
      parseGeminiJsonLine('{"type":"message","role":"user","content":"echoed prompt"}'),
    ).toEqual([]);

    expect(
      parseGeminiJsonLine('{"type":"tool_use","tool_name":"read_file","parameters":{"path":"src/server.ts"}}'),
    ).toEqual([{ kind: "tool_use", toolName: "read_file", text: "src/server.ts" }]);

    const stream = [
      '{"type":"init","session_id":"gem-1","model":"gemini-2.5-pro"}',
      '{"type":"tool_use","tool_name":"read_file","parameters":{"path":"src/server.ts"}}',
      '{"type":"message","role":"assistant","content":"Done analyzing"}',
      '{"type":"result","status":"success","stats":{"input_tokens":200,"output_tokens":60,"cached":40,"total_tokens":260}}',
    ].join("\n");

    expect(extractGeminiResult(stream)).toMatchObject({
      sessionId: "gem-1",
      model: "gemini-2.5-pro",
      subtype: "success",
      inputTokens: 200,
      outputTokens: 60,
      cachedInputTokens: 40,
      totalTokens: 260,
    });
    expect(timelineFromOutput("gemini", stream).some((event) => event.kind === "tool_use")).toBe(true);

    const singleJson = JSON.stringify(
      {
        session_id: "gem-json-2",
        response: "GEMINI_SMOKE_OK",
        stats: {
          models: {
            "gemini-2.5-pro": {
              tokens: { prompt: 80, candidates: 20, total: 100, cached: 10 },
            },
          },
        },
      },
      null,
      2,
    );
    expect(extractGeminiResult(singleJson)).toMatchObject({
      sessionId: "gem-json-2",
      model: "gemini-2.5-pro",
      text: "GEMINI_SMOKE_OK",
      inputTokens: 80,
      outputTokens: 20,
      cachedInputTokens: 10,
      totalTokens: 100,
    });
    const streamWithResponseTokens = [
      '{"type":"init","session_id":"gem-s-2","model":"gemini-2.5-flash"}',
      '{"type":"result","status":"success","stats":{"prompt_tokens":50,"response_tokens":10,"total_tokens":60}}',
    ].join("\n");
    expect(extractGeminiResult(streamWithResponseTokens)).toMatchObject({
      sessionId: "gem-s-2",
      model: "gemini-2.5-flash",
      inputTokens: 50,
      outputTokens: 10,
      totalTokens: 60,
    });
    expect(extractResult("gemini", singleJson)?.sessionId).toBe("gem-json-2");
  });
});
