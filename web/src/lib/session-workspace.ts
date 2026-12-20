import { GatewayRpcError } from "@/lib/gateway-client";
import { normalizeWorkspacePath } from "@/lib/workspaces";

/**
 * 对话工作目录的两条内核接口（内核 tui_gateway/contracts/sessions.py）：
 * - `session.cwd.set`：活会话、空闲时改目录；回复进行中内核拒绝（4009 session busy）。
 * - `session.workspace.move`：按存档 id 改 state.db 里的 cwd，活着的 agent 跟着换；
 *   cn.4 内核回复中也照做，所以桌面端调用前先用 `session.active_list` 查一遍，正在回复的不动。
 * 目录不存在两者都回 4017。错误一律按错误码判断，不看文字（4064 档案不存在的文字里也有
 * “does not exist”）。参照官方桌面版 use-cwd-actions.ts / moveSessionToProject。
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
const SESSION_NOT_FOUND = 4007;
const SESSION_BUSY = 4009;
const CWD_MISSING = 4017;
const PROFILE_MISSING = 4064;
/** `session.active_list` 里表示回合还没结束的状态（working：在回复；waiting：等审批 / 澄清）。 */
const BUSY_STATUSES = new Set(["working", "waiting"]);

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
  if (code === SESSION_BUSY || reason === "session_busy") {
    return new SessionWorkspaceError("busy", action === "cwd" ? CWD_BUSY_MESSAGE : MOVE_BUSY_MESSAGE);
  }
  if (code === PROFILE_MISSING) {
    return new SessionWorkspaceError("failed", "这个对话所属的档案已经不存在，没法改它的工作目录。");
  }
  if (code === SESSION_NOT_FOUND) {
    return new SessionWorkspaceError("failed", "内核里找不到这个对话（可能已删除，或不在当前档案里）。");
  }
  if (code === CWD_MISSING) {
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

/**
 * 内核里正在回复（或等审批 / 澄清）的对话的存档 id 和网关 id。
 * 老内核没有这个方法或查询失败时返回空集合，不挡操作。
 */
export async function busySessionKeys(request: GatewayRequest): Promise<Set<string>> {
  try {
    const result = await request<{ sessions?: Array<{ id?: string; session_key?: string; status?: string }> }>(
      "session.active_list",
      {},
    );
    const keys = new Set<string>();
    for (const item of result?.sessions ?? []) {
      if (!item?.status || !BUSY_STATUSES.has(item.status)) continue;
      if (item.session_key) keys.add(item.session_key);
      if (item.id) keys.add(item.id);
    }
    return keys;
  } catch {
    return new Set();
  }
}

/** 按存档 id 改工作目录（移到项目、项目换文件夹时迁移旧对话）。正在回复的先拦下。 */
export async function moveStoredSessionWorkspace(
  request: GatewayRequest,
  input: MoveSessionInput,
  action: Action = "move",
): Promise<WorkspaceChangeResult> {
  const cwd = input.cwd.trim();
  if (input.busy || (await busySessionKeys(request)).has(input.sessionKey)) {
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
  /** 存档 id。 */
  sessionKey: string;
  profile?: string | null;
  /**
   * 只在本地记录里见过、对不上存档 id 的网关 id：内核回“找不到”就算了，不当失败，
   * 也不改本地记录。
   */
  alias?: boolean;
}

export interface RelocateOutcome {
  /** 内核里已经改好的存档 id，本地记录一定要跟着改。 */
  moved: string[];
  /** 正在回复（或等审批）的，没动。 */
  busy: string[];
  /** 内核里找不到的网关别名，忽略。 */
  notFound: string[];
  failed: Array<{ sessionKey: string; message: string }>;
  /** 内核规范化后的新文件夹路径。 */
  cwd: string;
}

/**
 * 文件夹挪了位置：把记在旧文件夹下的对话逐个迁到新文件夹。
 * - 只有第一次调用就回“目录不存在”（4017）时整体中止（这时什么都没改）；
 * - 之后的任何错误（含 4017、4064 档案不存在、断线）都记进 failed，不影响其余；
 * - 正在回复的对话不动，记进 busy。
 */
export async function relocateSessionWorkspaces(
  request: GatewayRequest,
  targets: RelocateSessionTarget[],
  cwd: string,
): Promise<RelocateOutcome> {
  const outcome: RelocateOutcome = { moved: [], busy: [], notFound: [], failed: [], cwd: cwd.trim() };
  const busy = await busySessionKeys(request);
  const seen = new Set<string>();
  let attempted = false;
  for (const target of targets) {
    const key = target.sessionKey.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    if (busy.has(key)) {
      outcome.busy.push(key);
      continue;
    }
    const first = !attempted;
    attempted = true;
    try {
      const result = await request<{ cwd?: string }>("session.workspace.move", {
        session_key: key,
        cwd: outcome.cwd,
        ...(target.profile ? { profile: target.profile } : {}),
      });
      if (result?.cwd) outcome.cwd = result.cwd;
      outcome.moved.push(key);
    } catch (error) {
      const code = rpcCode(error);
      if (first && code === CWD_MISSING) throw describeSessionWorkspaceError(error, "move", outcome.cwd);
      if (code === SESSION_NOT_FOUND && target.alias) {
        outcome.notFound.push(key);
        continue;
      }
      outcome.failed.push({ sessionKey: key, message: describeSessionWorkspaceError(error, "move", outcome.cwd).message });
    }
  }
  return outcome;
}
