/**
 * Friendly parsing for gateway RPC results.
 *
 * `parseGatewayResult` keeps strong typing while converting parse failures into
 * user-readable Chinese messages (recording raw details to `debugBus`).
 * `humanizeGatewayError` delegates to the domain-split error normalizer so no
 * raw ZodError, English transport error, or canonical refusal code leaks to users.
 */
import { debugBus } from "./debug-bus";
import {
  classifyOperationError,
  isSafeChineseUserCopy,
  stripAuthSessionExpiredPrefix,
} from "./error-normalizer";

/** Error carrying a user-facing (Chinese) message; raw cause is in debugBus. */
export class GatewayResultError extends Error {
  readonly method: string;

  constructor(message: string, method: string, options?: { cause?: unknown }) {
    super(message);
    this.name = "GatewayResultError";
    this.method = method;
    if (options?.cause !== undefined) {
      (this as { cause?: unknown }).cause = options.cause;
    }
  }
}

interface ZodLikeError {
  name: string;
  issues: unknown[];
  message: string;
}

function isZodError(error: unknown): error is ZodLikeError {
  return (
    !!error &&
    typeof error === "object" &&
    (error as { name?: unknown }).name === "ZodError" &&
    Array.isArray((error as { issues?: unknown }).issues)
  );
}

function genericResultMessage(): string {
  return "内核返回了无法识别的响应，可能是版本不一致或连接异常。请重试，仍然失败的话请重启 Hermes。";
}

/**
 * Validate a gateway RPC result against `schema`. On failure, records a redacted
 * debug summary (including `method` and `issues`) and throws a user-friendly
 * {@link GatewayResultError}.
 */
export function parseGatewayResult<T>(
  schema: { parse: (value: unknown) => T },
  raw: unknown,
  method: string,
): T {
  try {
    return schema.parse(raw);
  } catch (error) {
    debugBus.push({
      type: "gateway",
      level: "error",
      summary: `RPC ${method} 响应解析失败`,
      payload: {
        method,
        raw,
        issues: isZodError(error) ? error.issues : undefined,
      },
    });
    throw new GatewayResultError(genericResultMessage(), method, { cause: error });
  }
}

/**
 * Convert any gateway/transport error into a user-facing Chinese string.
 * Fails closed to Chinese on unmatched English errors while recording diagnostics in `debugBus`.
 */
export function humanizeGatewayError(error: unknown): string {
  if (error instanceof GatewayResultError) return error.message;

  if (isZodError(error)) {
    debugBus.push({
      type: "gateway",
      level: "error",
      summary: "Gateway 响应解析失败（ZodError）",
      payload: { issues: error.issues },
    });
    return "内核返回了无法识别的响应。请重试，仍然失败的话请重启 Hermes。";
  }

  const raw = error instanceof Error ? error.message : String(error ?? "");
  const { authExpired, text: message } = stripAuthSessionExpiredPrefix(raw);
  if (authExpired) {
    return "远程登录状态已过期，请前往「高级 → 引擎与连接 → 连接与访问」重新登录。";
  }
  if (!message) return "发生错误，请重试。";

  const lower = message.toLowerCase();
  const turnTimeout = /turn timed out after (\d+)s of inactivity/i.exec(message);
  if (turnTimeout) {
    return `本轮回复已连续 ${turnTimeout[1]} 秒无进展，已自动超时停止。`;
  }
  if (lower.includes("timeout") || lower.includes("timed out") || message.includes("超时")) {
    return "请求超时，请重试。若使用本地模型服务（如 LM Studio、Ollama），请确认服务已启动、模型已加载，且上下文窗口足够大。";
  }
  if (lower.includes("websocket not connected") || lower.includes("gateway not connected")) {
    return "尚未连接到内核，请等待连接恢复后重试。";
  }
  if (lower.includes("websocket connection failed")) {
    return "无法连接到内核服务，请确认内置内核正常运行后重试。";
  }
  if (
    lower.includes("connection closed") ||
    lower.includes("connection lost") ||
    lower.includes("websocket closed") ||
    lower.includes("gateway link closed") ||
    lower.includes("disconnect")
  ) {
    return "与内核的连接已断开，正在重新连接。";
  }
  if (
    lower.includes("session busy") ||
    lower.includes("already running a turn") ||
    lower.includes("gateway is running a turn in this chat")
  ) {
    return "当前对话正在处理上一条消息，请稍候或先停止当前回复。";
  }
  if (lower.includes("session not found") || /找不到.*会话|未找到.*会话|会话不存在/.test(message)) {
    return "找不到该对话，可能已被删除或内核已重启。";
  }
  if (lower.includes("backend is retiring")) {
    return "内核正在重启或切换中，请稍后重试。";
  }
  if (lower.includes("subagent still running")) {
    return "仍有子任务正在运行，请等待完成或先停止后再操作。";
  }
  if (lower.includes("session store is corrupt")) {
    return "对话数据库文件受损，请备份数据目录并排查本地存储状态。";
  }
  if (lower.includes("session store is busy")) {
    return "对话存储正忙，请稍等片刻后重试。";
  }
  if (lower.includes("session storage is unavailable") || message.includes("会话存储暂时不可用")) {
    return "无法写入对话存储，请检查磁盘空间与目录权限。";
  }
  if (lower.includes("still starting the agent")) {
    return "内核正在初始化中（加载工具与模型配置），请稍候再试。";
  }
  if (
    lower.includes("no api key configured") ||
    lower.includes("launch_credentials_unavailable") ||
    /请使用\s*\/login\s*重新登录|无法再使用它开始时的\s*API\s*密钥/.test(message)
  ) {
    return "尚未配置可用的模型访问凭证，请前往「配置 → 模型」检查 API Key 或重新登录。";
  }
  if (lower.includes("nothing to branch")) {
    return "当前对话还没有消息，请先发送一条消息后再分叉。";
  }
  if (lower.includes("fast mode is not available")) {
    return "请先选择模型后再切换快速模式。";
  }

  // Delegate structured RPC/IPC/HTTP/transport/canonical refusal errors and fail closed to Chinese.
  const normalized = classifyOperationError(error, {
    domain: "connection",
    fallbackTitle: "操作未完成，请重试。",
  });
  if (normalized.title && isSafeChineseUserCopy(normalized.title)) {
    if (
      normalized.code === "model_resolution_failed" &&
      normalized.hint &&
      isSafeChineseUserCopy(normalized.hint)
    ) {
      return `${normalized.title}：${normalized.hint}`;
    }
    return normalized.title;
  }
  return "操作未完成，请重试。";
}
