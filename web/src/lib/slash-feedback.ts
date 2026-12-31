/**
 * Display-layer Chinese formatter for high-frequency Core slash command outputs
 * (`/usage`, `/context`, `/history`, `/tools`, `/help`, `/model`, `/status`,
 * `/undo`, `/steer`, `/review`, `/refine`, `/reload mcp`, `/skills`, `/memory`, `/config`).
 *
 * When Core already emits localized Chinese output (via `HERMES_LANGUAGE=zh`),
 * lines that do not match English templates pass through untouched.
 */

const LINE_LABEL_REPLACEMENTS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^Session Token Usage\b/i, "当前会话 Token 用量"],
  [/^Prompt tokens:\s*/i, "输入 Token："],
  [/^Input tokens:\s*/i, "输入 Token："],
  [/^Completion tokens:\s*/i, "输出 Token："],
  [/^Output tokens:\s*/i, "输出 Token："],
  [/^Reasoning tokens:\s*/i, "推理 Token："],
  [/^Total tokens:\s*/i, "总计 Token："],
  [/^Context window:\s*/i, "上下文窗口："],
  [/^Context usage:\s*/i, "上下文占用："],
  [/^Cache read(?:\s+tokens)?:\s*/i, "缓存读取："],
  [/^Cache write(?:\s+tokens)?:\s*/i, "缓存写入："],
  [/^API calls:\s*/i, "API 调用次数："],
  [/^Estimated cost:\s*/i, "预估费用："],
  [/^Current model:\s*/i, "当前模型："],
  [/^Model switched to\s+/i, "已切换模型为 "],
  [/^Available commands:\s*/i, "可用命令："],
  [/^Session:\s*/i, "会话："],
  [/^Provider:\s*/i, "服务商："],
  [/^Model:\s*/i, "模型："],
  [/^Working directory:\s*/i, "工作目录："],
  [/^Workspace:\s*/i, "工作区："],
  [/^Active profile:\s*/i, "当前档案："],
  [/^Profile:\s*/i, "档案："],
  [/^Status:\s*/i, "状态："],
  [/^Reasoning(?:\s+effort)?:\s*/i, "思考深度："],
  [/^Approval mode:\s*/i, "审批模式："],
  [/^Compression:\s*/i, "压缩统计："],
  [/^Throughput:\s*/i, "输出速度："],
  [/^No active agent\s*[—–-]+\s*send a message first\.?$/i, "当前对话尚未启动，请先发送一条消息。"],
];

function formatSlashLine(line: string): string {
  const trimmed = line.trim();
  if (!trimmed) return line;

  if (/^(?:\(\._\.\)\s*)?No active agent\s*(?:[—–-]+\s*send a message first)?\.?$/i.test(trimmed)) {
    return "当前对话尚未启动，请先发送一条消息。";
  }

  const youMsg = /^\[You #(\d+)\]\s*(.*)$/i.exec(trimmed);
  if (youMsg) {
    return `[你 #${youMsg[1]}] ${youMsg[2]}`;
  }

  const assistantMsg = /^\[(?:Assistant|Hermes) #(\d+)\]\s*(.*)$/i.exec(trimmed);
  if (assistantMsg) {
    return `[助手 #${assistantMsg[1]}] ${assistantMsg[2]}`;
  }

  if (/^No conversation history yet\.?$/i.test(trimmed)) {
    return "暂无对话历史。";
  }

  const convMatch = /^Conversation:\s*(\d+)\s+messages?(.*)$/i.exec(trimmed);
  if (convMatch) {
    const rest = convMatch[2]
      .replace(/\btokens\b/gi, "Token")
      .replace(/\bused\b/gi, "已用");
    return `当前对话：${convMatch[1]} 条消息${rest}`;
  }

  const toolsMatch = /^Available tools\s*\((\d+)\):(.*)$/i.exec(trimmed);
  if (toolsMatch) {
    return `可用工具（${toolsMatch[1]} 项）：${toolsMatch[2]}`;
  }

  const undidMatch = /^Undid\s+(\d+)\s+turns?(?:\s*[—–-]\s*(.*))?\.?$/i.exec(trimmed);
  if (undidMatch) {
    return undidMatch[2]
      ? `已撤回最近 ${undidMatch[1]} 轮对话：${undidMatch[2]}`
      : `已撤回最近 ${undidMatch[1]} 轮对话。`;
  }

  if (/^Steer queued\s*[—–-]\s*arrives after the next tool call\.?$/i.test(trimmed)) {
    return "补充指令已入队，将在下一次工具调用后送达。";
  }

  if (/invalidates the prompt cache/i.test(trimmed)) {
    return trimmed.replace(
      /invalidates the prompt cache/i,
      "会使当前提示词缓存失效",
    );
  }

  if (/^MCP servers reloaded\.?$/i.test(trimmed)) {
    return "MCP 服务配置已重新加载。";
  }

  if (/^No skills installed\.?$/i.test(trimmed)) {
    return "当前尚未安装技能。";
  }

  if (/^No memories saved yet\.?$/i.test(trimmed)) {
    return "当前尚未保存长期记忆。";
  }

  if (/^Nothing to review\.?$/i.test(trimmed)) {
    return "当前没有可审查的变更。";
  }

  if (/^Nothing to refine\.?$/i.test(trimmed)) {
    return "当前没有可优化的内容。";
  }

  const leadingSpaces = line.slice(0, line.length - line.trimStart().length);
  for (const [pattern, replacement] of LINE_LABEL_REPLACEMENTS) {
    if (pattern.test(trimmed)) {
      return leadingSpaces + trimmed.replace(pattern, replacement);
    }
  }

  return line;
}

export function formatSlashCommandOutput(rawOutput: string): string {
  const trimmed = rawOutput.trim();
  if (!trimmed) return "";
  return trimmed
    .split("\n")
    .map((line) => formatSlashLine(line))
    .join("\n");
}
