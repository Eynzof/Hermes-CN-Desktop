import type { RollbackRestoreResult } from "@hermes/protocol";
import type { ComposerModelSelection } from "@/components/chat/composer-types";
import { isSkipHistoryRewindUnsupportedError } from "@/lib/rollback-rpc";
import { extractRouteMismatch, RouteMismatchError } from "@/lib/session-route";
import { PostRewindSubmitError } from "@/lib/session-rewind-rpc";
import type { ActiveRouteMismatch, RecordSessionRouteInput } from "@/stores/session-route";

export interface ConfirmedWriteRoute {
  sessionId: string;
  expectedRoute?: string;
  model?: string;
  provider?: string;
}

export function makeActionSubmissionId(prefix: "edit" | "regen"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function resolveActionRouteForWrite(params: {
  confirmRouteForWrite?: () => Promise<ConfirmedWriteRoute>;
  ensureGatewaySession: () => Promise<string>;
  expectedRouteToken?: string;
  currentModelSelection?: ComposerModelSelection | null;
}): Promise<ConfirmedWriteRoute> {
  if (params.confirmRouteForWrite) {
    const confirmed = await params.confirmRouteForWrite();
    return {
      sessionId: confirmed.sessionId,
      expectedRoute: confirmed.expectedRoute,
      model: confirmed.model ?? params.currentModelSelection?.model,
      provider: confirmed.provider ?? params.currentModelSelection?.provider,
    };
  }
  return {
    sessionId: await params.ensureGatewaySession(),
    expectedRoute: params.expectedRouteToken,
    model: params.currentModelSelection?.model,
    provider: params.currentModelSelection?.provider,
  };
}

export function recordActionRouteMismatch(params: {
  error: unknown;
  profile: string;
  sessionId: string;
  restSessionId?: string;
  taskId?: string;
  expectedModel?: string;
  expectedProvider?: string;
  expectedToken?: string;
  actionKind: "edit" | "regenerate" | "send";
  submissionId?: string;
  submittedText?: string;
  editParams?: ActiveRouteMismatch["editParams"];
  regenerateParams?: ActiveRouteMismatch["regenerateParams"];
  recordSessionRoute: (input: RecordSessionRouteInput) => void;
  setRouteMismatch: (mismatch: ActiveRouteMismatch) => void;
}): boolean {
  const mismatch = extractRouteMismatch(params.error);
  if (!mismatch) return false;
  const errExpected =
    params.error instanceof RouteMismatchError ? params.error.expectedSelection : undefined;
  const rewindCompleted = params.error instanceof PostRewindSubmitError;
  const submittedText =
    params.error instanceof PostRewindSubmitError
      ? params.error.submittedText
      : params.submittedText;
  params.recordSessionRoute({
    profile: params.profile,
    sessionIds: [params.sessionId, params.restSessionId, params.taskId],
    route: mismatch.actualRoute,
    fromWireRouteView: Boolean(mismatch.actualRoute.token),
    origin: "route_mismatch",
  });
  params.setRouteMismatch({
    profile: params.profile,
    sessionId: params.restSessionId ?? params.taskId ?? params.sessionId,
    expectedModel: errExpected?.model ?? params.expectedModel,
    expectedProvider: errExpected?.provider ?? params.expectedProvider,
    expectedToken: mismatch.expectedToken ?? params.expectedToken,
    actualRoute: mismatch.actualRoute,
    actionKind: params.actionKind,
    rewindCompleted,
    submittedText,
    submissionId: params.submissionId,
    ...(params.editParams ? { editParams: params.editParams } : {}),
    ...(params.regenerateParams
      ? {
          regenerateParams: {
            ...params.regenerateParams,
            targetText: submittedText ?? params.regenerateParams.targetText,
          },
        }
      : {}),
    createdAt: Date.now(),
  });
  return true;
}

export async function restoreBoundCheckpointBeforeHistory(params: {
  sessionId: string;
  checkpointHash: string;
  ownerProfile?: string;
  rollbackRestore: (
    sessionId: string,
    opts: { hash: string; all: boolean; skipHistoryRewind: boolean; profile?: string },
  ) => Promise<RollbackRestoreResult>;
  appendNotice: (notice: {
    sessionId: string;
    text: string;
    level: "info" | "warning" | "error" | "system";
    action?: { kind: "open_checkpoints"; label: string; focusHash?: string };
  }) => void;
}): Promise<{ ok: true; result: RollbackRestoreResult } | { ok: false }> {
  const { sessionId, checkpointHash, ownerProfile, rollbackRestore, appendNotice } = params;
  try {
    const result = await rollbackRestore(sessionId, {
      hash: checkpointHash,
      all: false,
      skipHistoryRewind: true,
      profile: ownerProfile,
    });
    if (!result.success) {
      appendNotice({
        sessionId,
        text: `磁盘文件恢复失败，已中止对话回溯：${result.error || "内核拒绝了文件恢复"}`,
        level: "error",
        action: { kind: "open_checkpoints", label: "查看文件检查点 →", focusHash: checkpointHash },
      });
      return { ok: false };
    }
    return { ok: true, result };
  } catch (error) {
    const fallbackMsg = error instanceof Error && error.message ? error.message : "请稍后重试";
    if (isSkipHistoryRewindUnsupportedError(error)) {
      appendNotice({
        sessionId,
        text:
          "当前连接的 Hermes 内核暂不支持「对话 + 文件」联动恢复（不支持 skip_history_rewind），已中止对话回溯以防误删历史。请改选「仅回溯对话」，再通过文件检查点抽屉手动恢复文件。",
        level: "warning",
        action: { kind: "open_checkpoints", label: "打开文件检查点 →", focusHash: checkpointHash },
      });
    } else {
      appendNotice({
        sessionId,
        text: `磁盘文件恢复失败，已中止对话回溯：${fallbackMsg}`,
        level: "error",
        action: { kind: "open_checkpoints", label: "查看文件检查点 →", focusHash: checkpointHash },
      });
    }
    return { ok: false };
  }
}
