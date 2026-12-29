import {
  SessionForkLocalResult,
  type SessionForkLocalResult as SessionForkLocalResultType,
} from "@hermes/protocol";
import { getGatewayClient } from "@/lib/gateway-client";
import { humanizeGatewayError, parseGatewayResult } from "@/lib/gateway-result";
import { ensureGatewayRuntime } from "@/lib/gateway-runtime";
import { wireProfile } from "@/lib/session-profile";
import type { GatewayRequestFn } from "@/stores/gateway-active-sessions";

export interface ForkLocalRequestInput {
  sessionId: string;
  requestId: string;
  profile?: string | null;
}

export function generateForkRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `fork-${crypto.randomUUID()}`;
  }
  return `fork-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/**
 * Construct strict JSON-RPC `params` for `session.fork_local`.
 * Never serializes `profile: null`, `profile: undefined`, or empty strings.
 */
export function buildForkLocalParams(input: ForkLocalRequestInput): Record<string, unknown> {
  const sessionId = input.sessionId.trim();
  const requestId = input.requestId.trim();
  if (!sessionId) throw new Error("缺少原会话 ID，无法创建桌面分支。");
  if (requestId.length < 1 || requestId.length > 240) {
    throw new Error("创建桌面分支需要 1 至 240 字符的请求号。");
  }
  const wired = wireProfile(input.profile ?? undefined);
  return {
    session_id: sessionId,
    request_id: requestId,
    ...(wired ? { profile: wired } : {}),
  };
}

function extractForkErrorMeta(error: unknown): { code?: number; reason?: string; message: string } {
  const err = error as { code?: unknown; data?: { reason?: unknown }; message?: unknown } | null;
  const message =
    typeof err?.message === "string"
      ? err.message
      : error instanceof Error
        ? error.message
        : String(error ?? "");
  const code = typeof err?.code === "number" ? err.code : undefined;
  const reason = typeof err?.data?.reason === "string" ? err.data.reason : undefined;
  return { code, reason, message };
}

export function isForkLocalUnsupportedError(error: unknown): boolean {
  const { code, message } = extractForkErrorMeta(error);
  return code === -32601 || /unknown method|method not found|-32601/i.test(message);
}

export function isForkAdmissionConflictError(error: unknown): boolean {
  const { reason, message } = extractForkErrorMeta(error);
  return reason === "admission_conflict" || /\badmission_conflict\b/i.test(message);
}

export function humanizeForkLocalError(error: unknown): string {
  if (isForkLocalUnsupportedError(error)) {
    return "当前内核版本暂不支持「在桌面分支继续」，请升级运行时后使用。";
  }
  const { code, reason } = extractForkErrorMeta(error);
  if (reason === "permission_denied") {
    return "当前凭据权限不足，无法创建桌面分支。";
  }
  if (reason === "profile_mismatch") {
    return "目标档案与当前连接不匹配，请刷新后重试。";
  }
  if (reason === "admission_conflict") {
    return "分支请求号冲突，请重新点击「在桌面分支继续」。";
  }
  if (reason === "unknown_execution") {
    return "原会话正在执行且无法确认安全复制边界，请等待本轮完成后再试。";
  }
  if (reason === "invalid_params") {
    return "当前会话不支持在桌面创建本地分支。";
  }
  if (code === 5001) {
    return "本地会话存储暂时不可用，请稍后重试。";
  }
  return humanizeGatewayError(error);
}

export async function requestForkLocalSession(
  input: ForkLocalRequestInput,
  requestFn?: GatewayRequestFn,
): Promise<SessionForkLocalResultType> {
  const params = buildForkLocalParams(input);
  if (requestFn) {
    const raw = await requestFn("session.fork_local", params, 30_000);
    return parseGatewayResult(SessionForkLocalResult, raw, "session.fork_local");
  }
  ensureGatewayRuntime();
  const raw = await getGatewayClient().request("session.fork_local", params, {
    timeoutMs: 30_000,
  });
  return parseGatewayResult(SessionForkLocalResult, raw, "session.fork_local");
}
