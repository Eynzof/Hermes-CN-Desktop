import { GatewayRpcError } from "@/lib/gateway-client";
import { normalizeWorkspacePath } from "@/lib/workspaces";

/**
 * 对话工作目录的两条内核接口（内核 tui_gateway/contracts/sessions.py）：
 * - `session.cwd.set`：活会话、空闲时改目录；回复进行中内核拒绝（4009 session busy）。
 * - `session.workspace.move`：按存档 id 改 state.db 里的 cwd，活着的 agent 跟着换；
 *   cn.4 内核回复中也照做，所以桌面端在调用前自己先拦。
 * 目录不存在两者都回 4017。参照官方桌面版 use-cwd-actions.ts / moveSessionToProject。
 */

export type GatewayRequest = <T = unknown>(method: string, params?: Record<string, unknown>) => Promise<T>;

export type SessionWorkspaceErrorReason = "busy" | "missing" | "failed";

export class SessionWorkspaceError extends Error {
  constructor(readonly reason: SessionWorkspaceErrorReason, message: string) {
    super(message);
    this.name = "SessionWorkspaceError";
  }
}

export const CWD_BUSY_MESSAGE = "Hermes 正在回复，请先停止这次回复，再更改工作目录。";
export const MOVE_BUSY_MESSAGE = "Hermes 正在回复，请先停止这次回复，再移动这个对话。";

const SESSION_NOT_LIVE = 4001;
const SESSION_BUSY = 4009;
const SESSION_NOT_FOUND = 4007;
const CWD_MISSING = 4017;

type Action = "cwd" | "move";

function rpcCode(error: unknown): number | null {
  if (error instanceof GatewayRpcError) return error.code;
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "number" ? code : null;
}

function rpcMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error ?? "");
}

/** 内核错误 → 给用户看的中文。 */
export function describeSessionWorkspaceError(error: unknown, action: Action, cwd = ""): SessionWorkspaceError {
  if (error instanceof SessionWorkspaceError) return error;
  const code = rpcCode(error);
  const message = rpcMessage(error);
  const reason = (error as { data?: { reason?: string } } | null)?.data?.reason;
  if (code === SESSION_BUSY || reason === "session_busy" || /session busy/i.test(message)) {
    return new SessionWorkspaceError("busy", action === "cwd" ? CWD_BUSY_MESSAGE : MOVE_BUSY_MESSAGE);
  }
  if (code === CWD_MISSING || /does not exist/i.test(message)) {
    const shown = normalizeWorkspacePath(cwd);
    return new SessionWorkspaceError(
      "missing",
      shown ? `文件夹不存在：${shown}。请重新选择文件夹。` : "文件夹不存在，请重新选择文件夹。",
    );
  }
  const detail = message.trim() || "未知错误";
  return new SessionWorkspaceError(
    "failed",
    action === "cwd" ? `更改工作目录失败：${detail}` : `移动对话失败：${detail}`,
  );
}

export interface WorkspaceChangeResult {
  cwd: string;
  branch?: string | null;
}

export interface ChangeSessionCwdInput {
  cwd: string;
  /** 网关里活着的会话 id；有就走 `session.cwd.set`。 */
  runtimeSessionId?: string | null;
  /** state.db 里的存档 id；没有活会话或活会话已被回收时走 `session.workspace.move`。 */
  storedSessionId?: string | null;
  /** 对话所属档案（非当前档案时才带上）。 */
  profile?: string | null;
  /** 回复进行中：直接拒绝，不发请求。 */
  busy?: boolean;
}

/** 改一个对话的工作目录（输入框里的“更改工作目录”）。 */
export async function changeSessionWorkingDirectory(
  request: GatewayRequest,
  input: ChangeSessionCwdInput,
): Promise<WorkspaceChangeResult> {
  const cwd = input.cwd.trim();
  if (!cwd) throw new SessionWorkspaceError("failed", "请选择一个文件夹。");
  if (input.busy) throw new SessionWorkspaceError("busy", CWD_BUSY_MESSAGE);
  const runtimeId = input.runtimeSessionId?.trim();
  if (runtimeId) {
    try {
      const info = await request<{ cwd?: string; branch?: string | null }>("session.cwd.set", {
        session_id: runtimeId,
        cwd,
      });
      return { cwd: info?.cwd || cwd, branch: info?.branch ?? null };
    } catch (error) {
      // 活会话已被网关回收：退回按存档 id 改。
      if (!(rpcCode(error) === SESSION_NOT_LIVE && input.storedSessionId?.trim())) {
        throw describeSessionWorkspaceError(error, "cwd", cwd);
      }
    }
  }
  const storedId = input.storedSessionId?.trim();
  if (!storedId) throw new SessionWorkspaceError("failed", "这个对话还没保存，暂时不能更改工作目录。");
  return moveStoredSessionWorkspace(request, { sessionKey: storedId, cwd, profile: input.profile }, "cwd");
}

export interface MoveSessionInput {
  sessionKey: string;
  cwd: string;
  profile?: string | null;
  busy?: boolean;
}

/** 按存档 id 改工作目录（移到项目、项目换文件夹时迁移旧对话）。 */
export async function moveStoredSessionWorkspace(
  request: GatewayRequest,
  input: MoveSessionInput,
  action: Action = "move",
): Promise<WorkspaceChangeResult> {
  const cwd = input.cwd.trim();
  if (input.busy) {
    throw new SessionWorkspaceError("busy", action === "cwd" ? CWD_BUSY_MESSAGE : MOVE_BUSY_MESSAGE);
  }
  try {
    const result = await request<{ cwd?: string; branch?: string | null }>("session.workspace.move", {
      session_key: input.sessionKey,
      cwd,
      ...(input.profile ? { profile: input.profile } : {}),
    });
    return { cwd: result?.cwd || cwd, branch: result?.branch ?? null };
  } catch (error) {
    throw describeSessionWorkspaceError(error, action, cwd);
  }
}

export interface RelocateSessionTarget {
  sessionKey: string;
  profile?: string | null;
}

export interface RelocateOutcome {
  moved: string[];
  /** 内核里找不到的 id（多半是网关别名或已删除），本地记录照样跟着改。 */
  skipped: string[];
  failed: Array<{ sessionKey: string; message: string }>;
  cwd: string;
}

/**
 * 文件夹挪了位置：把记在旧文件夹下的对话逐个迁到新文件夹。
 * 一个失败不影响其余，结果里分开列出。
 */
export async function relocateSessionWorkspaces(
  request: GatewayRequest,
  targets: RelocateSessionTarget[],
  cwd: string,
): Promise<RelocateOutcome> {
  const outcome: RelocateOutcome = { moved: [], skipped: [], failed: [], cwd: cwd.trim() };
  const seen = new Set<string>();
  for (const target of targets) {
    const key = target.sessionKey.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    try {
      const result = await request<{ cwd?: string }>("session.workspace.move", {
        session_key: key,
        cwd: outcome.cwd,
        ...(target.profile ? { profile: target.profile } : {}),
      });
      if (result?.cwd) outcome.cwd = result.cwd;
      outcome.moved.push(key);
    } catch (error) {
      if (rpcCode(error) === SESSION_NOT_FOUND || /session not found/i.test(rpcMessage(error))) {
        outcome.skipped.push(key);
        continue;
      }
      const described = describeSessionWorkspaceError(error, "move", outcome.cwd);
      // 新文件夹本身不存在时后面的也都会失败，不必一个个试。
      if (described.reason === "missing") throw described;
      outcome.failed.push({ sessionKey: key, message: described.message });
    }
  }
  return outcome;
}
