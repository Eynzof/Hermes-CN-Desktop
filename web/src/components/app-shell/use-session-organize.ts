import { useCallback, useEffect, useRef, useState } from "react";
import type { SessionSummary } from "@hermes/protocol";
import type { SessionFolder } from "@/lib/session-folders";
import {
  applySessionOrganizePlan,
  readUncategorizedCollapsed,
  subscribeUncategorizedCollapsed,
  undoSessionOrganizePlan,
  writeUncategorizedCollapsed,
  type SessionOrganizeUndoEntry,
} from "@/lib/session-folders-organize";
import {
  formatOrganizeErrorMessage,
  requestSessionOrganizePlan,
  type EffectiveOrganizeSelection,
  type OrganizePlan,
} from "@/lib/session-organize";
import {
  captureConnectionFence,
  isConnectionFenceValid,
  isConnectionSwitchedError,
  isConnectionTransitioning,
  type BackendConnectionFence,
} from "@/lib/connection-fence";
import { currentConnectionScope, scopedSessionKey } from "@/lib/session-key";
import { explicitProfile } from "@/lib/session-profile";
import type { WorkbenchFeedbackToast } from "./workbench-sidebar-overlays";

export interface UseSessionOrganizeOptions {
  folders: readonly SessionFolder[];
  uncategorizedSessions: readonly SessionSummary[];
  ownerOf: (sess: SessionSummary) => string;
  profile: string;
}

export function useSessionOrganize({
  folders,
  uncategorizedSessions,
  ownerOf,
  profile,
}: UseSessionOrganizeOptions) {
  const [uncategorizedCollapsed, setUncategorizedCollapsed] = useState(
    readUncategorizedCollapsed,
  );
  const [feedbackToast, setFeedbackToast] = useState<WorkbenchFeedbackToast | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [previewPlan, setPreviewPlan] = useState<OrganizePlan | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const serialRef = useRef(0);
  const planFenceRef = useRef<BackendConnectionFence | null>(null);
  const planOwnerKeysRef = useRef<ReadonlySet<string>>(new Set());

  useEffect(
    () =>
      subscribeUncategorizedCollapsed(() => {
        setUncategorizedCollapsed(readUncategorizedCollapsed());
      }),
    [],
  );

  const toggleUncategorizedCollapsed = useCallback(() => {
    setUncategorizedCollapsed((prev) => writeUncategorizedCollapsed(!prev));
  }, []);

  const clearFeedbackToast = useCallback(() => {
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setFeedbackToast(null);
  }, []);

  const showRichToast = useCallback(
    (toast: Omit<WorkbenchFeedbackToast, "id">, durationMs?: number | null) => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
      setFeedbackToast({ id: Date.now(), ...toast });
      if (durationMs !== null) {
        const ms = durationMs ?? (toast.tone === "error" ? 4000 : 2400);
        toastTimerRef.current = window.setTimeout(() => {
          setFeedbackToast(null);
          toastTimerRef.current = null;
        }, ms);
      }
    },
    [],
  );

  const showFeedbackToast = useCallback(
    (text: string, tone: "ok" | "error" = "ok") => {
      showRichToast({ text, tone });
    },
    [showRichToast],
  );

  const cancelOrganize = useCallback(() => {
    serialRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    setIsAnalyzing(false);
    clearFeedbackToast();
  }, [clearFeedbackToast]);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
      serialRef.current += 1;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const triggerOrganize = useCallback(() => {
    if (isAnalyzing) {
      cancelOrganize();
      return;
    }
    if (isConnectionTransitioning()) {
      showRichToast({ text: "连接环境正在切换，请稍后再试", tone: "error" }, 3200);
      return;
    }
    if (uncategorizedSessions.length === 0) {
      showRichToast({ text: "对话都已归好类，暂时没有要整理的", tone: "ok" }, 2600);
      return;
    }

    const launchFence = captureConnectionFence();
    if (!isConnectionFenceValid(launchFence, { checkAttachmentGen: true })) {
      showRichToast({ text: "连接环境正在切换，请稍后再试", tone: "error" }, 3200);
      return;
    }

    serialRef.current += 1;
    const serial = serialRef.current;
    const launchConnection = launchFence.connectionScope || currentConnectionScope();
    const capturedOwnerKeys = new Set(
      uncategorizedSessions.map((sess) =>
        scopedSessionKey({ id: sess.id, profile: ownerOf(sess), connection: launchConnection }),
      ),
    );
    const controller = new AbortController();
    abortRef.current = controller;
    setIsAnalyzing(true);
    showRichToast(
      { text: "正在分析对话并生成整理方案…", tone: "ok", loading: true },
      null,
    );

    void requestSessionOrganizePlan({
      folders,
      sessions: uncategorizedSessions,
      ownerOf,
      locale: "zh-CN",
      profile,
      signal: controller.signal,
      fence: launchFence,
    })
      .then((plan) => {
        if (serialRef.current !== serial) return;
        abortRef.current = null;
        setIsAnalyzing(false);
        clearFeedbackToast();
        if (!isConnectionFenceValid(launchFence, { checkAttachmentGen: true })) {
          showRichToast({ text: "连接环境已切换，已取消本次整理方案", tone: "error" }, 3200);
          return;
        }
        if (plan.moves.length === 0) {
          showRichToast(
            {
              text:
                plan.source === "local_fallback"
                  ? "当前内核暂不支持 AI 整理接口，本地启发式未发现可聚合的对话"
                  : "对话都已归好类，暂时没有要整理的",
              tone: "ok",
            },
            3200,
          );
          return;
        }
        planFenceRef.current = launchFence;
        planOwnerKeysRef.current = capturedOwnerKeys;
        setPreviewPlan(plan);
      })
      .catch((error: unknown) => {
        if (serialRef.current !== serial) return;
        abortRef.current = null;
        setIsAnalyzing(false);
        if (
          (error instanceof DOMException && error.name === "AbortError") ||
          (error instanceof Error && error.name === "AbortError")
        ) {
          clearFeedbackToast();
          return;
        }
        if (isConnectionSwitchedError(error)) {
          showRichToast({ text: "连接环境已切换，已取消本次整理方案", tone: "error" }, 3200);
          return;
        }
        showRichToast({ text: formatOrganizeErrorMessage(error), tone: "error" }, 4500);
      });
  }, [
    cancelOrganize,
    clearFeedbackToast,
    folders,
    isAnalyzing,
    ownerOf,
    profile,
    showRichToast,
    uncategorizedSessions,
  ]);

  const closePreview = useCallback(() => {
    planFenceRef.current = null;
    planOwnerKeysRef.current = new Set();
    setPreviewPlan(null);
  }, []);

  const handleUndo = useCallback(
    (undoEntries: readonly SessionOrganizeUndoEntry[]) => {
      const restored = undoSessionOrganizePlan(undoEntries);
      showRichToast(
        {
          text: restored > 0 ? `已撤销整理，恢复 ${restored} 个对话` : "没有可恢复的未更改归类",
          tone: "ok",
        },
        3000,
      );
    },
    [showRichToast],
  );

  const applyPreview = useCallback(
    (selection: EffectiveOrganizeSelection) => {
      const fence = planFenceRef.current;
      if (!fence || !isConnectionFenceValid(fence, { checkAttachmentGen: true })) {
        planFenceRef.current = null;
        planOwnerKeysRef.current = new Set();
        setPreviewPlan(null);
        showRichToast({ text: "连接环境已切换，已取消应用整理方案", tone: "error" }, 3200);
        return;
      }
      const currentConn = fence.connectionScope || currentConnectionScope();
      const liveKeys = new Set(
        uncategorizedSessions.map((sess) =>
          scopedSessionKey({ id: sess.id, profile: ownerOf(sess), connection: currentConn }),
        ),
      );
      const validatedMoves = selection.moves.filter((move) => {
        const owner = explicitProfile(move.profile);
        const key = scopedSessionKey({ id: move.sessionId, profile: owner, connection: currentConn });
        if (!planOwnerKeysRef.current.has(key)) return false;
        if (!liveKeys.has(key)) return false;
        return true;
      });
      const usedNewFolderNames = new Set(
        validatedMoves.map((m) => m.newFolderName).filter((name): name is string => Boolean(name)),
      );
      const result = applySessionOrganizePlan({
        newFolders: selection.newFolders
          .filter((f) => usedNewFolderNames.has(f.name))
          .map((f) => ({ name: f.name })),
        moves: validatedMoves,
      });
      planFenceRef.current = null;
      planOwnerKeysRef.current = new Set();
      setPreviewPlan(null);
      if (result.appliedCount === 0) {
        showRichToast({ text: "没有需要移动的对话", tone: "ok" }, 2400);
        return;
      }
      const undoSnapshot = result.undoEntries;
      showRichToast(
        {
          text: `已整理 ${result.appliedCount} 个对话`,
          tone: "ok",
          actionLabel: "撤销",
          onAction: () => handleUndo(undoSnapshot),
        },
        8000,
      );
    },
    [handleUndo, ownerOf, showRichToast, uncategorizedSessions],
  );

  return {
    uncategorizedCollapsed,
    toggleUncategorizedCollapsed,
    feedbackToast,
    showFeedbackToast,
    isAnalyzing,
    previewPlan,
    triggerOrganize,
    cancelOrganize,
    closePreview,
    applyPreview,
  };
}
