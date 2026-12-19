/**
 * Reconnect-driven session re-attach.
 *
 * The desktop gateway (Hermes dashboard) has NO socket-level replay/resume and
 * NO server-side event buffer: when the event stream drops (laptop sleep/wake,
 * dashboard restart, flaky network) the backend session keeps running but is
 * orphaned from the dead transport and gets reaped after a grace window.
 * Recovery is purely application-level — after the transport reconnects we must
 * re-issue `session.resume` so the server re-pins the live turn to the new
 * socket and the remaining deltas stream onto the SAME assistant message.
 *
 * Without this, a mid-turn drop loses the reply (the classic "回复要切走再切回来
 * 才看得见" / frozen "连接已断开" symptom). This mirrors the official desktop's
 * use-gateway-boot + use-session-actions behavior.
 *
 * Kept as a pure, dependency-injected function so it is unit-testable without
 * the jotai store / gateway-client singletons. See
 * docs/gateway-connection-overhaul.md (C2).
 */
export interface ReconnectResumeResult {
  session_id: string;
  resumed?: string;
  pending_clarify?: unknown;
  running?: unknown;
  turn_started_at?: unknown;
}

/**
 * session.resume 报告回合仍在进行时，返回 Core 记录的回合开始时间（秒），
 * 否则 undefined。刷新 / 重连后靠它把运行时标回「进行中」。
 */
export function runningTurnStartedAt(result: Pick<ReconnectResumeResult, "session_id" | "running" | "turn_started_at">): number | undefined {
  return result.running === true && typeof result.turn_started_at === "number" ? result.turn_started_at : undefined;
}

export interface ReattachAfterReconnectDeps {
  /** The currently active gateway session id, or null/undefined if none is open. */
  getActiveSessionId: () => string | null | undefined;
  /** Map a (possibly stale) gateway session id to its persistent session id. */
  resolvePersistentId: (sessionId: string) => string;
  /**
   * 这个对话属于哪个档案。同一个持久 id 可能在几个档案里（导入备份），要按断开前连着的网关会话找。
   * 只算一次：resume 用它，onResumed 给新网关会话记的也是它，两处必须一致。
   */
  resolveOwner?: (activeSessionId: string, persistentId: string) => string | undefined;
  /** Issue `session.resume` for the given persistent id. */
  resume: (persistentId: string, owner: string | undefined) => Promise<ReconnectResumeResult>;
  /**
   * Called on success with the (possibly new) gateway id + the persistent id.
   * `turnStartedAt` is set (Core seconds) when the resumed session still has a
   * turn in flight.
   */
  onResumed: (
    gatewaySessionId: string,
    persistentId: string,
    pendingClarify: unknown,
    turnStartedAt: number | undefined,
    owner: string | undefined,
  ) => void;
  /** Called when resume rejects or yields no session (session gone) so the caller can surface an error. */
  onResumeFailed: (error: unknown) => void;
  /**
   * Core 明确回答「这个会话现在没有回合在跑」（`running: false`）时调用，在 onResumed 之后。
   * 断开或窗口收起期间结束的回合，结束事件页面没收到，运行时还停在「进行中」（F-19）；
   * 调用方据此收尾。`previousGatewaySessionId` 是 resume 之前的网关会话 id，可能和新的不同。
   * 老内核不返回 running 字段时不调用，保持原来的行为。
   */
  onTurnNotRunning?: (previousGatewaySessionId: string, gatewaySessionId: string) => void;
}

/** Only explicit server-side absence is terminal; timeouts are recoverable. */
export function isDefinitiveMissingSessionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /(?:session|conversation).*(?:not found|does not exist|unknown|gone|reaped)/i.test(message)
    || /(?:not found|does not exist|unknown|gone|reaped).*(?:session|conversation)/i.test(message);
}

export async function reattachAfterReconnect(deps: ReattachAfterReconnectDeps): Promise<void> {
  const activeSessionId = deps.getActiveSessionId();
  // Nothing open to re-pin — a fresh connect with no session is a no-op.
  if (!activeSessionId) return;

  const persistentId = deps.resolvePersistentId(activeSessionId);
  const owner = deps.resolveOwner?.(activeSessionId, persistentId);
  try {
    const result = await deps.resume(persistentId, owner);
    // A new conversation may have been activated while resume was in flight.
    if (deps.getActiveSessionId() !== activeSessionId) return;
    if (!result?.session_id) {
      deps.onResumeFailed(new Error("session.resume returned no session_id"));
      return;
    }
    deps.onResumed(result.session_id, result.resumed ?? persistentId, result.pending_clarify, runningTurnStartedAt(result), owner);
    if (result.running === false) deps.onTurnNotRunning?.(activeSessionId, result.session_id);
  } catch (error) {
    if (deps.getActiveSessionId() !== activeSessionId) return;
    deps.onResumeFailed(error);
  }
}
