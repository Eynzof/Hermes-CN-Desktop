// CLI 委派识别与输出解析（Claude Code / Codex / DeepSeek Harness / Gemini CLI）。
//
// 与后端 Hermes-CN-Core `tui_gateway/cli_delegation.py`（P-047 / P-212）保持同一套
// 分类语义：新内核由后端发 delegation.cli.* 事件，本模块是回退路径
// （对 tool.start 的 args/context / tool.complete 的 args.command 做命令识别）
// 与历史重载恢复的唯一实现。分类规则改动必须双仓同步——共享 fixture 见
// cli-delegation.test.ts（与 Core tests/tui_gateway/test_cli_delegation_classifier.py
// 字面一致）。

import {
  CLI_AGENT_LABELS,
  extractClaudeResult,
  extractCodexResult,
  extractDshResult,
  extractGeminiResult,
  extractResult,
  normalizeOutputLine,
  oneline,
  parseClaudeStreamJsonLine,
  parseCodexJsonlLine,
  parseDshJsonlLine,
  parseGeminiJsonLine,
  resultFromWire,
  subEventFromWire,
  timelineFromOutput,
  type CliDelegationAgent,
  type CliDelegationResult,
  type CliDelegationSpec,
  type CliDelegationSubEvent,
} from "./cli-delegation-output";

export {
  CLI_AGENT_LABELS,
  extractClaudeResult,
  extractCodexResult,
  extractDshResult,
  extractGeminiResult,
  extractResult,
  normalizeOutputLine,
  parseClaudeStreamJsonLine,
  parseCodexJsonlLine,
  parseDshJsonlLine,
  parseGeminiJsonLine,
  resultFromWire,
  subEventFromWire,
  timelineFromOutput,
  type CliDelegationAgent,
  type CliDelegationResult,
  type CliDelegationSpec,
  type CliDelegationSubEvent,
};

const PROMPT_EXCERPT_CAP = 200;

const EXCLUDED_LEADERS = new Set(["tmux", "ssh", "scp", "mosh"]);
const TRANSPARENT_WRAPPERS = new Set(["nohup", "time", "caffeinate", "stdbuf", "nice", "timeout", "env"]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);

const CLAUDE_UTILITY_SUBCOMMANDS = new Set([
  "auth", "login", "logout", "doctor", "update", "upgrade", "install", "uninstall",
  "config", "mcp", "migrate-installer", "setup-token", "plugin", "plugins",
  "auto-mode", "agents", "logs", "stop", "kill", "rm", "purge", "gateway", "import",
]);
const CODEX_DELEGATION_SUBCOMMANDS = new Set(["exec", "e", "review", "resume"]);
const CODEX_UTILITY_SUBCOMMANDS = new Set([
  "login", "logout", "auth", "mcp", "proto", "completion", "debug",
  "apply", "sandbox", "cloud", "features", "doctor", "env", "update", "plugin", "help",
  "app", "app-server", "remote-control", "agents", "queue", "archive", "unarchive", "delete", "exec-server",
]);
const DSH_UTILITY_SUBCOMMANDS = new Set([
  "plugin", "plugins", "auth", "login", "logout", "config", "doctor",
  "update", "upgrade", "install", "uninstall", "mcp", "web", "acp", "desktop",
  "sdk", "sdk-preset", "sdk-minimal", "cua-mcp", "help",
]);
const GEMINI_UTILITY_SUBCOMMANDS = new Set([
  "mcp", "extensions", "extension", "auth", "login", "logout",
  "config", "hooks", "skills", "update", "doctor", "install", "uninstall", "help",
]);

const VERSION_HELP_FLAGS = new Set(["--version", "-v", "--help", "-h", "-V"]);
const GEMINI_EXCLUDED_FLAGS = new Set([
  "--list-sessions", "--delete-session", "--list-extensions", "--show-memory-usage",
]);

const CLAUDE_VALUE_FLAGS = new Set([
  "--output-format", "--input-format", "--max-turns", "--model",
  "--resume", "-r", "--session-id", "--allowedTools", "--allowed-tools",
  "--disallowedTools", "--disallowed-tools", "--append-system-prompt",
  "--append-system-prompt-file", "--system-prompt", "--system-prompt-file",
  "--json-schema", "--add-dir", "--mcp-config", "--permission-mode",
  "--permission-prompt-tool", "--permission-prompts", "--settings",
  "--setting-sources", "--agents", "--agent", "--fallback-model", "--betas",
  "--effort", "-n", "--name", "--max-budget-usd", "--tools",
  "--plugin-dir", "--plugin-url", "--debug-file", "--teammate-mode",
  "--autocompact", "--environment", "--file", "--remote-control-session-name-prefix",
  "--system-prompt-snapshot",
]);
const CODEX_VALUE_FLAGS = new Set([
  "--model", "-m", "--sandbox", "-s", "--cd", "-C",
  "--output-last-message", "-o", "--output-schema", "--profile", "-p",
  "--image", "-i", "--base", "--effort", "-c", "--config",
  "--add-dir", "-a", "--ask-for-approval", "--color",
  "--enable", "--disable", "--web-search", "--reasoning-summary",
  "--verbosity", "--service-tier", "--approvals-reviewer",
  "--local-provider", "--remote", "--remote-auth-token-env", "--env",
  "--thread-source", "--cyber-access-program", "--commit", "--title",
]);
const DSH_LAUNCHER_VALUE_FLAGS = new Set([
  "--profile", "-p", "--patch", "--from-default-profile", "-C", "--cwd", "--cd",
]);
const DSH_VALUE_FLAGS = new Set([
  ...DSH_LAUNCHER_VALUE_FLAGS,
  "--session-id", "--permission-mode", "--approval-policy", "--add-dir",
  "--model", "-m", "--effort", "--max-turns", "--output-format", "-o",
]);
const GEMINI_VALUE_FLAGS = new Set([
  "-p", "--prompt", "-m", "--model", "-o", "--output-format",
  "--approval-mode", "--include-directories",
  "-r", "--resume", "-i", "--prompt-interactive",
  "--allowed-mcp-server-names", "--allowed-tools", "-e", "--extensions",
  "--policy", "--admin-policy", "--session-id", "-C", "--cwd",
]);
const GEMINI_SANDBOX_VALUES = new Set([
  "true", "false", "1", "0", "docker", "podman", "seatbelt", "sandbox-exec", "none", "auto", "default",
]);
const isGeminiSandboxValue = (value: string) => GEMINI_SANDBOX_VALUES.has(value.toLowerCase());
const GEMINI_OPTIONAL_VALUE_FLAGS: ReadonlyMap<string, (value: string) => boolean> = new Map([
  ["--sandbox", isGeminiSandboxValue],
  ["-s", isGeminiSandboxValue],
]);

const PUNCT = "|&;()<>";
const ENV_ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
const MAX_SHELL_RECURSION = 3;

const staticWorkdir = (value: unknown): string | null => {
  const text = typeof value === "string" ? value.trim() : "";
  return text && !text.includes("$") && !text.includes("`") ? text : null;
};

const CLI_NAME = /^(claude|codex|dsh|gemini)(?:\.(?:cmd|exe))?$/i;

const basename = (token: string) => {
  const parts = token.trim().split(/[\\/]/);
  const name = parts[parts.length - 1] ?? token;
  const cli = CLI_NAME.exec(name);
  return cli ? cli[1]!.toLowerCase() : name;
};

/** POSIX-ish 分词：单双引号、反斜杠转义，`|&;()<>` 连续串作为独立 token。 */
export function tokenizeShellCommand(command: string): string[] {
  const tokens: string[] = [];
  // Match an entire unquoted path at a token boundary. UNC, root-relative
  // and relative paths all need their separators before POSIX unescaping.
  const windowsPath = /[^\s"'|&;()<>]*\\([^\\\s"'|&;()<>]+)(?=$|[\s|&;()<>])/y;
  let current = "";
  let hasCurrent = false;
  const push = () => {
    if (hasCurrent) {
      tokens.push(current);
      current = "";
      hasCurrent = false;
    }
  };
  let i = 0;
  const n = command.length;
  while (i < n) {
    const ch = command[i]!;
    if (!hasCurrent) {
      windowsPath.lastIndex = i;
      const path = windowsPath.exec(command);
      if (path && CLI_NAME.test(path[1]!)) {
        tokens.push(path[0]);
        i = windowsPath.lastIndex;
        continue;
      }
    }
    if (ch === "'") {
      const end = command.indexOf("'", i + 1);
      if (end < 0) {
        current += command.slice(i + 1);
        hasCurrent = true;
        i = n;
        break;
      }
      current += command.slice(i + 1, end);
      hasCurrent = true;
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      let j = i + 1;
      let buf = "";
      while (j < n) {
        const c = command[j]!;
        if (c === "\\" && j + 1 < n && (command[j + 1] === '"' || command[j + 1] === "\\")) {
          buf += command[j + 1]!;
          j += 2;
          continue;
        }
        if (c === '"') break;
        buf += c;
        j += 1;
      }
      current += buf;
      hasCurrent = true;
      i = j < n ? j + 1 : n;
      continue;
    }
    // Unquoted Windows paths use backslashes as directory separators.
    if (ch === "\\" && i + 1 < n && !/^(?:[a-z]:|\.{1,2})(?:\\|$)/i.test(current)) {
      current += command[i + 1]!;
      hasCurrent = true;
      i += 2;
      continue;
    }
    if (/\s/.test(ch)) {
      push();
      i += 1;
      continue;
    }
    if (PUNCT.includes(ch)) {
      push();
      let j = i;
      while (j < n && PUNCT.includes(command[j]!)) j += 1;
      tokens.push(command.slice(i, j));
      i = j;
      continue;
    }
    current += ch;
    hasCurrent = true;
    i += 1;
  }
  push();
  return tokens;
}

const isPunctToken = (tok: string) => tok.length > 0 && [...tok].every((ch) => PUNCT.includes(ch));

function splitSegments(tokens: string[]): string[][] {
  const segments: string[][] = [];
  let current: string[] = [];
  for (const tok of tokens) {
    if (isPunctToken(tok)) {
      if (current.length) {
        segments.push(current);
        current = [];
      }
      continue;
    }
    current.push(tok);
  }
  if (current.length) segments.push(current);
  return segments;
}

function stripWrappers(words: string[]): string[] {
  let i = 0;
  const n = words.length;
  while (i < n) {
    const w = words[i]!;
    if (ENV_ASSIGN_RE.test(w)) {
      i += 1;
      continue;
    }
    const base = basename(w);
    if (base === "env") {
      i += 1;
      while (i < n && ENV_ASSIGN_RE.test(words[i]!)) i += 1;
      continue;
    }
    if (base === "timeout") {
      i += 1;
      while (i < n && words[i]!.startsWith("-")) {
        i += ["-k", "--kill-after", "-s", "--signal"].includes(words[i]!) ? 2 : 1;
      }
      if (i < n) i += 1; // DURATION
      continue;
    }
    if (base === "nice") {
      i += 1;
      if (i < n && words[i] === "-n") i += 2;
      continue;
    }
    if (base === "stdbuf") {
      i += 1;
      while (i < n && words[i]!.startsWith("-")) i += 1;
      continue;
    }
    if (TRANSPARENT_WRAPPERS.has(base)) {
      i += 1;
      continue;
    }
    break;
  }
  return words.slice(i);
}

/** 仅扫描 `--` 终结符之前的 flag，避免把 prompt 内容里的 `--help` / `--version` 误当选项。 */
function preDoubleDashTokens(rest: string[]): string[] {
  const dd = rest.indexOf("--");
  return dd >= 0 ? rest.slice(0, dd) : rest;
}

function parseFlagWalk(
  rest: string[],
  valueFlags: ReadonlySet<string>,
  optionalValueFlags?: ReadonlyMap<string, (value: string) => boolean>,
): { values: Map<string, string>; positionals: string[]; flagsSeen: Set<string> } {
  const values = new Map<string, string>();
  const positionals: string[] = [];
  const flagsSeen = new Set<string>();
  let i = 0;
  let afterDoubleDash = false;
  while (i < rest.length) {
    const tok = rest[i]!;
    if (afterDoubleDash) {
      positionals.push(tok);
      i += 1;
      continue;
    }
    if (tok === "--") {
      afterDoubleDash = true;
      i += 1;
      continue;
    }
    if (valueFlags.has(tok)) {
      flagsSeen.add(tok);
      if (i + 1 < rest.length && !rest[i + 1]!.startsWith("-")) {
        values.set(tok, rest[i + 1]!);
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    const optionalPredicate = optionalValueFlags?.get(tok);
    if (optionalPredicate) {
      flagsSeen.add(tok);
      if (i + 1 < rest.length && !rest[i + 1]!.startsWith("-") && optionalPredicate(rest[i + 1]!)) {
        values.set(tok, rest[i + 1]!);
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    if (tok.startsWith("-") && tok.includes("=")) {
      const eq = tok.indexOf("=");
      const name = tok.slice(0, eq);
      flagsSeen.add(name);
      if (valueFlags.has(name) || optionalValueFlags?.has(name)) {
        values.set(name, tok.slice(eq + 1));
      }
      i += 1;
      continue;
    }
    if (tok.startsWith("-") && tok !== "-") {
      flagsSeen.add(tok);
      i += 1;
      continue;
    }
    positionals.push(tok);
    i += 1;
  }
  return { values, positionals, flagsSeen };
}

function findFirstPositionalIndex(
  rest: string[],
  valueFlags: ReadonlySet<string>,
  optionalValueFlags?: ReadonlyMap<string, (value: string) => boolean>,
): number {
  let idx = 0;
  while (idx < rest.length) {
    const tok = rest[idx]!;
    if (tok === "--") return -1;
    if (tok.startsWith("-") && tok !== "-") {
      const optionalPredicate = optionalValueFlags?.get(tok);
      if (valueFlags.has(tok) && idx + 1 < rest.length && !rest[idx + 1]!.startsWith("-")) {
        idx += 2;
      } else if (
        optionalPredicate &&
        idx + 1 < rest.length &&
        !rest[idx + 1]!.startsWith("-") &&
        optionalPredicate(rest[idx + 1]!)
      ) {
        idx += 2;
      } else {
        idx += 1;
      }
      continue;
    }
    return idx;
  }
  return -1;
}

type TerminalArgs = Record<string, unknown> | undefined;

function classifyClaude(words: string[], args: TerminalArgs): CliDelegationSpec | null {
  const rest = words.slice(1);
  const preTokens = new Set(preDoubleDashTokens(rest));
  for (const flag of VERSION_HELP_FLAGS) if (preTokens.has(flag)) return null;

  const printMode = preTokens.has("-p") || preTokens.has("--print");
  if (!printMode) {
    // 首个位置参数若是运维子命令（claude mcp list / claude update …）→ 非委派。
    // print 模式下位置参数是 prompt（`claude -p mcp` 是提示词），不做此判定。
    const firstIdx = findFirstPositionalIndex(rest, CLAUDE_VALUE_FLAGS);
    if (firstIdx >= 0 && CLAUDE_UTILITY_SUBCOMMANDS.has(rest[firstIdx]!)) return null;
  }

  const { values, positionals, flagsSeen } = parseFlagWalk(rest, CLAUDE_VALUE_FLAGS);
  const continueMode = flagsSeen.has("-c") || flagsSeen.has("--continue");
  const resumeId = values.get("--resume") ?? values.get("-r");
  const resumeMode = continueMode || resumeId !== undefined || flagsSeen.has("--resume") || flagsSeen.has("-r");

  const flags: Record<string, unknown> = {
    background: Boolean(args?.background),
    pty: Boolean(args?.pty),
  };
  if (printMode) flags.print = true;
  const outputFormat = values.get("--output-format");
  if (outputFormat) flags.output_format = outputFormat;
  const model = values.get("--model");
  if (model) flags.model = model;
  const effort = values.get("--effort");
  if (effort) flags.effort = effort;
  const maxTurns = values.get("--max-turns");
  if (maxTurns !== undefined) {
    const parsed = Number.parseInt(maxTurns, 10);
    if (Number.isFinite(parsed)) flags.max_turns = parsed;
  }
  if (resumeId) flags.resume_session = resumeId;
  if (continueMode) flags.continue = true;
  if (flagsSeen.has("--include-partial-messages")) flags.include_partial_messages = true;
  if (flagsSeen.has("--verbose")) flags.verbose = true;
  if (flagsSeen.has("--dangerously-skip-permissions")) flags.dangerously_skip_permissions = true;

  const prompt = positionals[0] === "-" ? "" : (positionals[0] ?? "");
  const mode = resumeMode ? "resume" : printMode ? "print" : "interactive";
  return {
    agent: "claude-code",
    mode,
    promptExcerpt: oneline(prompt, PROMPT_EXCERPT_CAP),
    workdir: null,
    flags,
  };
}

function classifyCodex(words: string[], args: TerminalArgs): CliDelegationSpec | null {
  const rest = words.slice(1);
  const preTokens = new Set(preDoubleDashTokens(rest));
  for (const flag of VERSION_HELP_FLAGS) if (preTokens.has(flag)) return null;

  let subcommand = "";
  let subIndex = -1;
  const firstIdx = findFirstPositionalIndex(rest, CODEX_VALUE_FLAGS);
  if (firstIdx >= 0) {
    const tok = rest[firstIdx]!;
    if (CODEX_UTILITY_SUBCOMMANDS.has(tok)) return null;
    if (CODEX_DELEGATION_SUBCOMMANDS.has(tok)) {
      subcommand = tok === "e" ? "exec" : tok;
      subIndex = firstIdx;
    }
  }

  const scan = subIndex >= 0 ? [...rest.slice(0, subIndex), ...rest.slice(subIndex + 1)] : rest;
  const { values, positionals, flagsSeen } = parseFlagWalk(scan, CODEX_VALUE_FLAGS);

  const flags: Record<string, unknown> = {
    background: Boolean(args?.background),
    pty: Boolean(args?.pty),
  };
  if (flagsSeen.has("--json")) flags.json = true;
  if (flagsSeen.has("--full-auto")) flags.full_auto = true;
  if (flagsSeen.has("--yolo") || flagsSeen.has("--dangerously-bypass-approvals-and-sandbox")) flags.yolo = true;
  const sandbox = values.get("--sandbox") ?? values.get("-s");
  if (sandbox) flags.sandbox = sandbox;
  const model = values.get("--model") ?? values.get("-m");
  if (model) flags.model = model;
  const effort = values.get("--effort");
  if (effort) flags.effort = effort;

  const workdir = staticWorkdir(values.get("--cd") ?? values.get("-C"));
  let prompt = positionals[0] === "-" ? "" : (positionals[0] ?? "");
  const mode = subcommand || "interactive";
  if (mode === "resume") {
    if (positionals.length) {
      flags.resume_session = positionals[0];
      prompt = positionals[1] === "-" ? "" : (positionals[1] ?? "");
    }
  }
  return {
    agent: "codex",
    mode,
    promptExcerpt: oneline(prompt, PROMPT_EXCERPT_CAP),
    workdir,
    flags,
  };
}

function classifyDsh(words: string[], args: TerminalArgs): CliDelegationSpec | null {
  const rest = words.slice(1);
  const preList = preDoubleDashTokens(rest);
  for (const tok of preList) {
    if (VERSION_HELP_FLAGS.has(tok) || tok.startsWith("--dump-")) return null;
  }

  const firstIdx = findFirstPositionalIndex(rest, DSH_LAUNCHER_VALUE_FLAGS);
  let headlessIndex = -1;
  if (firstIdx >= 0) {
    const firstPos = rest[firstIdx]!;
    if (DSH_UTILITY_SUBCOMMANDS.has(firstPos)) return null;
    if (firstPos === "headless") headlessIndex = firstIdx;
  }

  const scan = headlessIndex >= 0
    ? [...rest.slice(0, headlessIndex), ...rest.slice(headlessIndex + 1)]
    : rest;
  const { values, positionals, flagsSeen } = parseFlagWalk(scan, DSH_VALUE_FLAGS);

  const profile = values.get("--profile") ?? values.get("-p");
  const isHeadless = headlessIndex >= 0 || profile === "headless";
  if (!isHeadless) return null;

  const resumeId = values.get("--session-id");
  const flags: Record<string, unknown> = {
    background: Boolean(args?.background),
    pty: Boolean(args?.pty),
  };
  if (flagsSeen.has("--json")) flags.json = true;
  if (profile) flags.profile = profile;
  const model = values.get("--model") ?? values.get("-m");
  if (model) flags.model = model;
  const permissionMode = values.get("--permission-mode");
  if (permissionMode) flags.permission_mode = permissionMode;
  const approvalPolicy = values.get("--approval-policy");
  if (approvalPolicy) flags.approval_policy = approvalPolicy;
  if (resumeId) flags.resume_session = resumeId;

  const workdir = staticWorkdir(values.get("--cwd") ?? values.get("-C") ?? values.get("--cd"));
  const promptWords = positionals.length === 1 && positionals[0] === "-" ? [] : positionals;
  const prompt = promptWords.join(" ");
  const mode = resumeId ? "resume" : "headless";

  return {
    agent: "dsh",
    mode,
    promptExcerpt: oneline(prompt, PROMPT_EXCERPT_CAP),
    workdir,
    flags,
  };
}

function classifyGemini(words: string[], args: TerminalArgs): CliDelegationSpec | null {
  const rest = words.slice(1);
  const { values, positionals, flagsSeen } = parseFlagWalk(
    rest,
    GEMINI_VALUE_FLAGS,
    GEMINI_OPTIONAL_VALUE_FLAGS,
  );
  for (const flag of VERSION_HELP_FLAGS) if (flagsSeen.has(flag)) return null;
  for (const flag of GEMINI_EXCLUDED_FLAGS) if (flagsSeen.has(flag)) return null;

  const printMode = flagsSeen.has("-p") || flagsSeen.has("--prompt");
  if (!printMode) {
    const firstIdx = findFirstPositionalIndex(rest, GEMINI_VALUE_FLAGS, GEMINI_OPTIONAL_VALUE_FLAGS);
    if (firstIdx >= 0 && GEMINI_UTILITY_SUBCOMMANDS.has(rest[firstIdx]!)) return null;
  }

  const resumeId = values.get("--resume") ?? values.get("-r");
  const resumeMode = resumeId !== undefined || flagsSeen.has("--resume") || flagsSeen.has("-r");

  const flags: Record<string, unknown> = {
    background: Boolean(args?.background),
    pty: Boolean(args?.pty),
  };
  if (printMode) flags.print = true;
  const model = values.get("--model") ?? values.get("-m");
  if (model) flags.model = model;
  const outputFormat = values.get("--output-format") ?? values.get("-o");
  if (outputFormat) flags.output_format = outputFormat;
  const approvalMode = values.get("--approval-mode");
  if (approvalMode) flags.approval_mode = approvalMode;
  if (flagsSeen.has("-y") || flagsSeen.has("--yolo") || approvalMode === "yolo") flags.yolo = true;
  const sandboxVal = values.get("--sandbox") ?? values.get("-s");
  if (sandboxVal) flags.sandbox = sandboxVal;
  else if (flagsSeen.has("--sandbox") || flagsSeen.has("-s")) flags.sandbox = true;
  if (resumeId) flags.resume_session = resumeId;

  const rawPrompt = values.get("--prompt") ?? values.get("-p") ?? positionals[0] ?? "";
  const prompt = rawPrompt === "-" ? "" : rawPrompt;
  const mode = resumeMode ? "resume" : printMode || Boolean(prompt) ? "print" : "interactive";
  const workdir = staticWorkdir(values.get("--cwd") ?? values.get("-C"));

  return {
    agent: "gemini",
    mode,
    promptExcerpt: oneline(prompt, PROMPT_EXCERPT_CAP),
    workdir,
    flags,
  };
}

function classifySegment(words: string[], args: TerminalArgs, depth: number): CliDelegationSpec | null {
  const stripped = stripWrappers(words);
  if (!stripped.length) return null;
  const base = basename(stripped[0]!);
  if (EXCLUDED_LEADERS.has(base)) return null;
  if (SHELLS.has(base)) {
    if (depth >= MAX_SHELL_RECURSION) return null;
    for (let idx = 1; idx < stripped.length; idx += 1) {
      const tok = stripped[idx]!;
      if (/^-[A-Za-z]*c[A-Za-z]*$/.test(tok) && idx + 1 < stripped.length) {
        return classifyCommand(stripped[idx + 1]!, args, depth + 1);
      }
      if (!tok.startsWith("-")) break;
    }
    return null;
  }
  if (base === "claude") return classifyClaude(stripped, args);
  if (base === "codex") return classifyCodex(stripped, args);
  if (base === "dsh") return classifyDsh(stripped, args);
  if (base === "gemini") return classifyGemini(stripped, args);
  return null;
}

function classifyCommand(command: string, args: TerminalArgs, depth = 0): CliDelegationSpec | null {
  const segments = splitSegments(tokenizeShellCommand(command));
  let pendingWorkdir: string | null = null;
  for (const seg of segments) {
    const stripped = stripWrappers(seg);
    if (stripped.length >= 2 && basename(stripped[0]!) === "cd") {
      pendingWorkdir = stripped[1]!;
      continue;
    }
    const spec = classifySegment(seg, args, depth);
    if (spec) {
      const argsWorkdir = staticWorkdir(args?.workdir);
      const workdir = argsWorkdir ?? spec.workdir ?? staticWorkdir(pendingWorkdir);
      return workdir === spec.workdir ? spec : { ...spec, workdir };
    }
  }
  return null;
}

/** 判定 terminal 命令是否为一次外部编程 Agent 委派；识别不到返回 null。 */
export function classifyCliDelegation(
  command: string | undefined,
  args?: Record<string, unknown>,
): CliDelegationSpec | null {
  if (!command || !/claude|codex|dsh|gemini/i.test(command)) return null;
  return classifyCommand(command, args, 0);
}

// tool.start 的 context 形态：friendly 模式 "Running <cmd…80字符>"、关闭时裸
// 命令预览、旧版 "terminal: <cmd>"。剥前缀后走同一分类器；因截断只做临时判定，
// tool.complete 的全量 args.command 才是权威。
const CONTEXT_PREFIXES = [/^Running\s+/, /^terminal:\s*/i];

export function classifyFromContext(
  context: string | undefined,
  args?: Record<string, unknown>,
): CliDelegationSpec | null {
  if (!context) return null;
  let command = context;
  for (const prefix of CONTEXT_PREFIXES) command = command.replace(prefix, "");
  return classifyCliDelegation(command.trim(), args);
}
