// CLI 委派类型与输出归一化（Claude Code / Codex / DeepSeek Harness / Gemini CLI）。
// 镜像 Core `tui_gateway/cli_delegation.py` 的解析与结构化结果提取逻辑。

export type CliDelegationAgent = "claude-code" | "codex" | "dsh" | "gemini";

export const CLI_AGENT_LABELS: Record<CliDelegationAgent, string> = {
  "claude-code": "Claude Code",
  codex: "Codex",
  dsh: "DeepSeek Harness",
  gemini: "Gemini CLI",
};

export interface CliDelegationSpec {
  agent: CliDelegationAgent;
  mode: string; // print | exec | headless | review | resume | interactive
  promptExcerpt: string;
  workdir: string | null;
  flags: Record<string, unknown>;
}

export interface CliDelegationSubEvent {
  kind: "init" | "text" | "tool_use" | "result" | "raw";
  text?: string;
  toolName?: string;
  sessionId?: string;
  model?: string;
  workdir?: string;
  numTurns?: number;
  subtype?: string;
  isError?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  totalTokens?: number;
}

export interface CliDelegationResult {
  sessionId?: string;
  model?: string;
  workdir?: string;
  numTurns?: number;
  subtype?: string;
  isError?: boolean;
  text?: string;
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  cacheReadInputTokens?: number;
  totalTokens?: number;
}

const EVENT_TEXT_CAP = 300;

export const oneline = (text: string, cap: number) => text.replace(/\s+/g, " ").trim().slice(0, cap);

const clip = (value: unknown, cap = EVENT_TEXT_CAP) => oneline(String(value ?? ""), cap);

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function loadJsonLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(trimmed));
  } catch {
    return null;
  }
}

function tryParseWholeJsonObject(output: string): Record<string, unknown> | null {
  const text = output.trim();
  if (!text.startsWith("{")) return null;
  try {
    return asRecord(JSON.parse(text));
  } catch {
    return null;
  }
}

const numOrUndef = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const strOrUndef = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function summarizeToolInput(input: unknown): string | undefined {
  if (typeof input === "string" && input.trim()) return clip(input);
  const rec = asRecord(input);
  if (!rec) return undefined;
  for (const key of ["command", "cmd", "path", "file_path", "file", "query", "pattern", "url"]) {
    const val = rec[key];
    if (typeof val === "string" && val.trim()) return clip(val);
    if (Array.isArray(val) && val.length) return clip(val.map(String).join(" "));
  }
  return undefined;
}

function extractErrorMessage(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) return clip(value);
  const rec = asRecord(value);
  if (!rec) return undefined;
  for (const key of ["message", "error", "detail", "reason"]) {
    if (typeof rec[key] === "string" && (rec[key] as string).trim()) return clip(rec[key]);
  }
  return undefined;
}

function extractUsageTokens(usage: Record<string, unknown> | null): Partial<CliDelegationResult> {
  if (!usage) return {};
  const inputTokens =
    numOrUndef(usage.input_tokens) ??
    numOrUndef(usage.inputTokens) ??
    numOrUndef(usage.prompt_tokens) ??
    numOrUndef(usage.promptTokens) ??
    numOrUndef(usage.prompt);
  const outputTokens =
    numOrUndef(usage.output_tokens) ??
    numOrUndef(usage.outputTokens) ??
    numOrUndef(usage.completion_tokens) ??
    numOrUndef(usage.completionTokens) ??
    numOrUndef(usage.response_tokens) ??
    numOrUndef(usage.responseTokens) ??
    numOrUndef(usage.candidates);
  const cachedInputTokens =
    numOrUndef(usage.cached_input_tokens) ??
    numOrUndef(usage.cachedInputTokens) ??
    numOrUndef(usage.cached);
  const cacheCreationInputTokens =
    numOrUndef(usage.cache_creation_input_tokens) ??
    numOrUndef(usage.cacheCreationInputTokens);
  const cacheReadInputTokens =
    numOrUndef(usage.cache_read_input_tokens) ??
    numOrUndef(usage.cacheReadInputTokens);
  const totalTokens =
    numOrUndef(usage.total_tokens) ??
    numOrUndef(usage.totalTokens) ??
    numOrUndef(usage.total);
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
    ...(cacheCreationInputTokens !== undefined ? { cacheCreationInputTokens } : {}),
    ...(cacheReadInputTokens !== undefined ? { cacheReadInputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
  };
}

function extractGeminiStats(stats: Record<string, unknown> | null): {
  model?: string;
  tokens: Partial<CliDelegationResult>;
} {
  if (!stats) return { tokens: {} };
  const flat = extractUsageTokens(stats);
  if (Object.values(flat).some((v) => v !== undefined)) {
    return { model: strOrUndef(stats.model), tokens: flat };
  }
  const models = asRecord(stats.models);
  if (!models) return { tokens: {} };

  let firstModel: string | undefined;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedInputTokens = 0;
  let totalTokens = 0;
  let hasInput = false;
  let hasOutput = false;
  let hasCached = false;
  let hasTotal = false;

  for (const [modelName, rawEntry] of Object.entries(models)) {
    if (!firstModel && modelName) firstModel = modelName;
    const entry = asRecord(rawEntry);
    const tokenObj = asRecord(entry?.tokens) ?? entry;
    const parsed = extractUsageTokens(tokenObj);
    if (parsed.inputTokens !== undefined) {
      inputTokens += parsed.inputTokens;
      hasInput = true;
    }
    if (parsed.outputTokens !== undefined) {
      outputTokens += parsed.outputTokens;
      hasOutput = true;
    }
    if (parsed.cachedInputTokens !== undefined) {
      cachedInputTokens += parsed.cachedInputTokens;
      hasCached = true;
    }
    if (parsed.totalTokens !== undefined) {
      totalTokens += parsed.totalTokens;
      hasTotal = true;
    }
  }

  return {
    model: firstModel,
    tokens: {
      ...(hasInput ? { inputTokens } : {}),
      ...(hasOutput ? { outputTokens } : {}),
      ...(hasCached ? { cachedInputTokens } : {}),
      ...(hasTotal ? { totalTokens } : {}),
    },
  };
}

export function parseClaudeStreamJsonLine(line: string): CliDelegationSubEvent[] {
  const obj = loadJsonLine(line);
  if (!obj) return [];
  const type = obj.type;
  if (type === "system" && obj.subtype === "init") {
    const sessionId = strOrUndef(obj.session_id);
    const model = strOrUndef(obj.model);
    const workdir = strOrUndef(obj.cwd) ?? strOrUndef(obj.workdir);
    return [{
      kind: "init",
      ...(sessionId ? { sessionId } : {}),
      ...(model ? { model } : {}),
      ...(workdir ? { workdir } : {}),
    }];
  }
  if (type === "assistant") {
    const message = asRecord(obj.message);
    const content = Array.isArray(message?.content) ? message.content : [];
    const events: CliDelegationSubEvent[] = [];
    const texts: string[] = [];
    for (const part of content) {
      const rec = asRecord(part);
      if (!rec) continue;
      if (rec.type === "tool_use") {
        events.push({ kind: "tool_use", toolName: clip(rec.name, 80) });
      } else if (rec.type === "text" && rec.text) {
        texts.push(String(rec.text));
      }
    }
    if (texts.length) events.push({ kind: "text", text: clip(texts.join("")) });
    return events;
  }
  if (type === "result") {
    const usage = asRecord(obj.usage);
    return [{
      kind: "result",
      sessionId: strOrUndef(obj.session_id),
      model: strOrUndef(obj.model),
      workdir: strOrUndef(obj.cwd) ?? strOrUndef(obj.workdir),
      numTurns: numOrUndef(obj.num_turns),
      subtype: strOrUndef(obj.subtype),
      isError: obj.is_error === true ? true : undefined,
      inputTokens: numOrUndef(usage?.input_tokens),
      outputTokens: numOrUndef(usage?.output_tokens),
      cacheCreationInputTokens: numOrUndef(usage?.cache_creation_input_tokens),
      cacheReadInputTokens: numOrUndef(usage?.cache_read_input_tokens),
    }];
  }
  return [];
}

export function parseCodexJsonlLine(line: string): CliDelegationSubEvent[] {
  const obj = loadJsonLine(line);
  if (!obj) return [];

  const msg = asRecord(obj.msg);
  if (msg) {
    const mtype = msg.type;
    if (mtype === "session_configured") {
      const sessionId = strOrUndef(msg.session_id);
      const model = strOrUndef(msg.model);
      const workdir = strOrUndef(msg.cwd) ?? strOrUndef(msg.workdir);
      return [{
        kind: "init",
        ...(sessionId ? { sessionId } : {}),
        ...(model ? { model } : {}),
        ...(workdir ? { workdir } : {}),
      }];
    }
    if (mtype === "agent_message" && msg.message) {
      return [{ kind: "text", text: clip(msg.message) }];
    }
    if (mtype === "exec_command_begin") {
      const cmd = Array.isArray(msg.command) ? msg.command.map(String).join(" ") : msg.command;
      return [{ kind: "tool_use", toolName: "shell", text: clip(cmd) }];
    }
    if (mtype === "task_complete") {
      return [{ kind: "result", text: clip(msg.last_agent_message) }];
    }
    return [];
  }

  const otype = obj.type;
  if (otype === "thread.started") {
    const sessionId = strOrUndef(obj.thread_id);
    const model = strOrUndef(obj.model);
    const workdir = strOrUndef(obj.cwd) ?? strOrUndef(obj.workdir);
    return [{
      kind: "init",
      ...(sessionId ? { sessionId } : {}),
      ...(model ? { model } : {}),
      ...(workdir ? { workdir } : {}),
    }];
  }
  if (otype === "item.completed") {
    const item = asRecord(obj.item);
    if (!item) return [];
    const itype = item.type ?? item.item_type;
    if (itype === "agent_message" && item.text) {
      return [{ kind: "text", text: clip(item.text) }];
    }
    if (itype === "command_execution") {
      return [{ kind: "tool_use", toolName: "shell", text: clip(item.command) }];
    }
    return [];
  }
  if (otype === "turn.completed") {
    const usage = asRecord(obj.usage);
    return [{
      kind: "result",
      inputTokens: numOrUndef(usage?.input_tokens),
      outputTokens: numOrUndef(usage?.output_tokens),
      cachedInputTokens: numOrUndef(usage?.cached_input_tokens),
    }];
  }
  if (otype === "turn.failed") return [{ kind: "result", isError: true }];
  if (otype === "error" && obj.message) {
    return [{ kind: "text", text: clip(obj.message), isError: true }];
  }
  return [];
}

/** 解析 DeepSeek Harness (`dsh headless --json`) NDJSON 行。 */
export function parseDshJsonlLine(line: string): CliDelegationSubEvent[] {
  const obj = loadJsonLine(line);
  if (!obj) return [];
  const type = obj.type;

  if (type === "session") {
    const sessionId = strOrUndef(obj.sessionId) ?? strOrUndef(obj.session_id);
    const model = strOrUndef(obj.model);
    const workdir = strOrUndef(obj.cwd) ?? strOrUndef(obj.workdir);
    return [{
      kind: "init",
      ...(sessionId ? { sessionId } : {}),
      ...(model ? { model } : {}),
      ...(workdir ? { workdir } : {}),
    }];
  }
  if (type === "tool_call") {
    const toolName = clip(obj.tool ?? obj.name ?? "tool", 80);
    const detail = summarizeToolInput(obj.input);
    return [{ kind: "tool_use", toolName, ...(detail ? { text: detail } : {}) }];
  }
  if (type === "text" && obj.text) {
    return [{ kind: "text", text: clip(obj.text) }];
  }
  if (type === "tool_result") {
    if (obj.status === "error") {
      const errMsg = extractErrorMessage(obj.error) ?? strOrUndef(obj.result);
      if (errMsg) return [{ kind: "text", text: clip(errMsg), isError: true }];
    }
    return [];
  }
  if (type === "final") {
    const reasonRec = asRecord(obj.reason);
    const reasonKind = typeof obj.reason === "string" ? obj.reason : strOrUndef(reasonRec?.kind);
    const isError =
      obj.is_error === true ||
      (reasonKind !== undefined && reasonKind !== "completed" && reasonKind !== "success");
    const tokens = extractUsageTokens(asRecord(obj.usage));
    return [{
      kind: "result",
      sessionId: strOrUndef(obj.sessionId) ?? strOrUndef(obj.session_id),
      model: strOrUndef(obj.model),
      workdir: strOrUndef(obj.cwd) ?? strOrUndef(obj.workdir),
      subtype: reasonKind,
      isError: isError ? true : undefined,
      text: obj.text ? clip(obj.text) : extractErrorMessage(obj.reason),
      ...tokens,
    }];
  }
  if (type === "error") {
    const msg = extractErrorMessage(obj) ?? extractErrorMessage(obj.error);
    return [{ kind: "result", isError: true, ...(msg ? { text: msg } : {}) }];
  }
  return [];
}

/** 解析 Gemini CLI (`gemini -o stream-json` / `-o json`) 单行 JSON 事件。 */
export function parseGeminiJsonLine(line: string): CliDelegationSubEvent[] {
  const obj = loadJsonLine(line);
  if (!obj) return [];
  const type = obj.type;

  if (type === "init") {
    const sessionId = strOrUndef(obj.session_id) ?? strOrUndef(obj.sessionId);
    const model = strOrUndef(obj.model);
    const workdir = strOrUndef(obj.cwd) ?? strOrUndef(obj.workdir);
    return [{
      kind: "init",
      ...(sessionId ? { sessionId } : {}),
      ...(model ? { model } : {}),
      ...(workdir ? { workdir } : {}),
    }];
  }
  if (type === "message") {
    if (obj.role === "user") return [];
    const content = strOrUndef(obj.content) ?? strOrUndef(obj.text);
    if (content) return [{ kind: "text", text: clip(content) }];
    return [];
  }
  if (type === "tool_use") {
    const toolName = clip(obj.tool_name ?? obj.name ?? "tool", 80);
    const detail = summarizeToolInput(obj.parameters ?? obj.input ?? obj.args);
    return [{ kind: "tool_use", toolName, ...(detail ? { text: detail } : {}) }];
  }
  if (type === "tool_result") {
    if (obj.status === "error") {
      const errMsg = extractErrorMessage(obj.error) ?? strOrUndef(obj.output);
      if (errMsg) return [{ kind: "text", text: clip(errMsg), isError: true }];
    }
    return [];
  }
  if (type === "error") {
    const msg = extractErrorMessage(obj) ?? extractErrorMessage(obj.error);
    if (msg) return [{ kind: "text", text: msg, isError: true }];
    return [];
  }
  if (type === "result") {
    const status = strOrUndef(obj.status) ?? strOrUndef(obj.subtype);
    const isError = obj.is_error === true || status === "error" || status === "failed";
    const stats = extractGeminiStats(asRecord(obj.stats) ?? asRecord(obj.usage));
    const errMsg = extractErrorMessage(obj.error);
    const responseText = strOrUndef(obj.response) ?? strOrUndef(obj.text);
    return [{
      kind: "result",
      sessionId: strOrUndef(obj.session_id) ?? strOrUndef(obj.sessionId),
      model: strOrUndef(obj.model) ?? stats.model,
      workdir: strOrUndef(obj.cwd) ?? strOrUndef(obj.workdir),
      subtype: status,
      isError: isError ? true : undefined,
      text: errMsg ?? (responseText ? clip(responseText) : undefined),
      ...stats.tokens,
    }];
  }
  return [];
}

export function normalizeOutputLine(agent: CliDelegationAgent, line: string): CliDelegationSubEvent[] {
  let events: CliDelegationSubEvent[];
  if (agent === "claude-code") events = parseClaudeStreamJsonLine(line);
  else if (agent === "codex") events = parseCodexJsonlLine(line);
  else if (agent === "dsh") events = parseDshJsonlLine(line);
  else events = parseGeminiJsonLine(line);
  if (events.length) return events;
  if (!loadJsonLine(line) && clip(line)) return [{ kind: "raw", text: clip(line) }];
  return [];
}

/** 把整段输出（前台结果 / 历史重载）解析为时间线子事件，cap 条数。 */
export function timelineFromOutput(
  agent: CliDelegationAgent,
  output: string,
  cap = 200,
): CliDelegationSubEvent[] {
  if (!output) return [];
  if (agent === "gemini") {
    const whole = tryParseWholeJsonObject(output);
    if (whole && !("type" in whole) && ("response" in whole || "stats" in whole || "error" in whole)) {
      const parsed = extractGeminiResult(output);
      if (parsed) return [{ kind: "result", ...parsed }];
    }
  }
  const events: CliDelegationSubEvent[] = [];
  for (const line of output.split("\n")) {
    if (events.length >= cap) break;
    events.push(...normalizeOutputLine(agent, line));
  }
  return events.slice(0, cap);
}

/** Core delegation.cli.output 事件里的归一化子事件是 snake_case，转成本地形态。 */
export function subEventFromWire(raw: unknown): CliDelegationSubEvent | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const kind = rec.kind;
  if (kind !== "init" && kind !== "text" && kind !== "tool_use" && kind !== "result" && kind !== "raw") {
    return null;
  }
  return {
    kind,
    text: strOrUndef(rec.text),
    toolName: strOrUndef(rec.tool_name),
    sessionId: strOrUndef(rec.session_id),
    model: strOrUndef(rec.model),
    workdir: strOrUndef(rec.workdir),
    numTurns: numOrUndef(rec.num_turns),
    subtype: strOrUndef(rec.subtype),
    isError: rec.is_error === true ? true : undefined,
    inputTokens: numOrUndef(rec.input_tokens),
    outputTokens: numOrUndef(rec.output_tokens),
    cachedInputTokens: numOrUndef(rec.cached_input_tokens),
    cacheCreationInputTokens: numOrUndef(rec.cache_creation_input_tokens),
    cacheReadInputTokens: numOrUndef(rec.cache_read_input_tokens),
    totalTokens: numOrUndef(rec.total_tokens),
  };
}

export function resultFromWire(raw: unknown): CliDelegationResult | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const result: CliDelegationResult = {
    sessionId: strOrUndef(rec.session_id),
    model: strOrUndef(rec.model),
    workdir: strOrUndef(rec.workdir),
    numTurns: numOrUndef(rec.num_turns),
    subtype: strOrUndef(rec.subtype),
    isError: rec.is_error === true ? true : undefined,
    text: strOrUndef(rec.text),
    inputTokens: numOrUndef(rec.input_tokens),
    outputTokens: numOrUndef(rec.output_tokens),
    cachedInputTokens: numOrUndef(rec.cached_input_tokens),
    cacheCreationInputTokens: numOrUndef(rec.cache_creation_input_tokens),
    cacheReadInputTokens: numOrUndef(rec.cache_read_input_tokens),
    totalTokens: numOrUndef(rec.total_tokens),
  };
  return Object.values(result).some((v) => v !== undefined) ? result : undefined;
}

export function extractClaudeResult(output: string): CliDelegationResult | undefined {
  if (!output) return undefined;
  let lines = output.split("\n").slice(-400);
  const whole = tryParseWholeJsonObject(output);
  if (whole && (whole.type === "result" || "session_id" in whole)) {
    lines = [JSON.stringify(whole)];
  }
  const result: CliDelegationResult = {};
  for (const line of lines) {
    for (const event of parseClaudeStreamJsonLine(line)) {
      if (event.kind !== "init" && event.kind !== "result") continue;
      const { kind: _kind, toolName: _toolName, ...fields } = event;
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) Object.assign(result, { [key]: value });
      }
    }
  }
  return Object.values(result).some((value) => value !== undefined) ? result : undefined;
}

export function extractCodexResult(output: string): CliDelegationResult | undefined {
  if (!output) return undefined;
  const result: CliDelegationResult = {};
  for (const line of output.split("\n").slice(-400)) {
    for (const event of parseCodexJsonlLine(line)) {
      if (event.kind !== "init" && event.kind !== "result") continue;
      const { kind: _kind, toolName: _toolName, ...fields } = event;
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) Object.assign(result, { [key]: value });
      }
    }
  }

  const humanFields: Array<[keyof CliDelegationResult, RegExp]> = [
    ["workdir", /^workdir:\s*(.+?)\s*$/im],
    ["model", /^model:\s*(.+?)\s*$/im],
    ["sessionId", /^session id:\s*(\S+)\s*$/im],
  ];
  for (const [key, pattern] of humanFields) {
    const match = output.match(pattern);
    if (match?.[1]) Object.assign(result, { [key]: match[1].trim() });
  }
  const totalTokens = output.match(/^tokens used\s*\r?\n\s*([0-9][0-9,]*)\s*$/im)?.[1];
  if (totalTokens) {
    const parsed = Number.parseInt(totalTokens.replaceAll(",", ""), 10);
    if (Number.isFinite(parsed)) result.totalTokens = parsed;
  }
  return Object.values(result).some((value) => value !== undefined) ? result : undefined;
}

export function extractDshResult(output: string): CliDelegationResult | undefined {
  if (!output) return undefined;
  const result: CliDelegationResult = {};
  let stepInput = 0;
  let stepOutput = 0;
  let stepCached = 0;
  let stepCacheCreate = 0;
  let stepCacheRead = 0;
  let stepTotal = 0;
  let hasStepInput = false;
  let hasStepOutput = false;
  let hasStepCached = false;
  let hasStepCacheCreate = false;
  let hasStepCacheRead = false;
  let hasStepTotal = false;

  for (const line of output.split("\n").slice(-400)) {
    const obj = loadJsonLine(line);
    if (obj?.type === "status") {
      const turn = numOrUndef(obj.step) ?? numOrUndef(obj.turn);
      if (turn !== undefined && (result.numTurns === undefined || turn > result.numTurns)) {
        result.numTurns = turn;
      }
      const usage = extractUsageTokens(asRecord(obj.usage));
      if (obj.phase === "turn_end") {
        Object.assign(result, usage);
      } else {
        if (usage.inputTokens !== undefined) {
          stepInput += usage.inputTokens;
          hasStepInput = true;
        }
        if (usage.outputTokens !== undefined) {
          stepOutput += usage.outputTokens;
          hasStepOutput = true;
        }
        if (usage.cachedInputTokens !== undefined) {
          stepCached += usage.cachedInputTokens;
          hasStepCached = true;
        }
        if (usage.cacheCreationInputTokens !== undefined) {
          stepCacheCreate += usage.cacheCreationInputTokens;
          hasStepCacheCreate = true;
        }
        if (usage.cacheReadInputTokens !== undefined) {
          stepCacheRead += usage.cacheReadInputTokens;
          hasStepCacheRead = true;
        }
        if (usage.totalTokens !== undefined) {
          stepTotal += usage.totalTokens;
          hasStepTotal = true;
        }
      }
    }
    for (const event of parseDshJsonlLine(line)) {
      if (event.kind !== "init" && event.kind !== "result") continue;
      const { kind: _kind, toolName: _toolName, ...fields } = event;
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) Object.assign(result, { [key]: value });
      }
    }
  }

  if (result.inputTokens === undefined && hasStepInput) result.inputTokens = stepInput;
  if (result.outputTokens === undefined && hasStepOutput) result.outputTokens = stepOutput;
  if (result.cachedInputTokens === undefined && hasStepCached) result.cachedInputTokens = stepCached;
  if (result.cacheCreationInputTokens === undefined && hasStepCacheCreate) {
    result.cacheCreationInputTokens = stepCacheCreate;
  }
  if (result.cacheReadInputTokens === undefined && hasStepCacheRead) {
    result.cacheReadInputTokens = stepCacheRead;
  }
  if (result.totalTokens === undefined && hasStepTotal) result.totalTokens = stepTotal;

  return Object.values(result).some((value) => value !== undefined) ? result : undefined;
}

export function extractGeminiResult(output: string): CliDelegationResult | undefined {
  if (!output) return undefined;
  const whole = tryParseWholeJsonObject(output);
  if (
    whole &&
    !("type" in whole) &&
    ("response" in whole || "stats" in whole || "session_id" in whole || "sessionId" in whole || "error" in whole)
  ) {
    const stats = extractGeminiStats(asRecord(whole.stats) ?? asRecord(whole.usage));
    const errMsg = extractErrorMessage(whole.error);
    const responseText = strOrUndef(whole.response);
    const result: CliDelegationResult = {
      sessionId: strOrUndef(whole.session_id) ?? strOrUndef(whole.sessionId),
      model: strOrUndef(whole.model) ?? stats.model,
      workdir: strOrUndef(whole.cwd) ?? strOrUndef(whole.workdir),
      isError: errMsg ? true : undefined,
      text: errMsg ?? (responseText ? clip(responseText) : undefined),
      ...stats.tokens,
    };
    return Object.values(result).some((value) => value !== undefined) ? result : undefined;
  }

  const lines = whole ? [JSON.stringify(whole)] : output.split("\n").slice(-400);
  const result: CliDelegationResult = {};
  for (const line of lines) {
    for (const event of parseGeminiJsonLine(line)) {
      if (event.kind !== "init" && event.kind !== "result") continue;
      const { kind: _kind, toolName: _toolName, ...fields } = event;
      for (const [key, value] of Object.entries(fields)) {
        if (value !== undefined) Object.assign(result, { [key]: value });
      }
    }
  }
  return Object.values(result).some((value) => value !== undefined) ? result : undefined;
}

export function extractResult(agent: CliDelegationAgent, output: string): CliDelegationResult | undefined {
  if (agent === "claude-code") return extractClaudeResult(output);
  if (agent === "codex") return extractCodexResult(output);
  if (agent === "dsh") return extractDshResult(output);
  return extractGeminiResult(output);
}
