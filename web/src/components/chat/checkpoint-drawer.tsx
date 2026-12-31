import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChatUndoIcon,
  CtrlCloseIcon,
  ImRefreshIcon,
  SysClockIcon,
  SysInfoIcon,
  SysShieldOkIcon,
  SysWarnIcon,
} from "@hermes/icons";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { MutationOkResponse, type RollbackDiffResult, type RollbackListResult, type RollbackRestoreResult } from "@hermes/protocol";
import { putJSON } from "@/lib/transport";
import { classifyOperationError, formatOperationError } from "@/lib/error-normalizer";
import { wireProfile } from "@/lib/session-profile";
import { useOptionalConfirm } from "@/lib/use-confirm";
import {
  formatCheckpointTime,
  normalizeCheckpoints,
  parseRollbackDiff,
  resolveCheckpointSelection,
  type NormalizedCheckpoint,
} from "@/lib/checkpoint-diff";
import {
  isContainerCheckpointError,
  isRollbackUnsupportedError,
  requestRollbackDiff,
  requestRollbackList,
  requestRollbackRestore,
} from "@/lib/rollback-rpc";
import { formatChangedFilesSummary, formatRollbackRestoreSummary } from "@/lib/rollback-slash";
import {
  hasBlockingOverlay,
  isEditableTarget,
  registerEscapeHandler,
} from "@/lib/shortcut-registry";
import type { ChatMessage } from "./chat-types";
import { CheckpointDiffView } from "./checkpoint-diff-view";
import { CheckpointEnableCard } from "./checkpoint-enable-card";
import { PanelResizeHandle, usePanelWidth } from "./panel-resize";
import {
  RIGHT_PANEL_MIN_WIDTH,
  useRightPanelLayout,
  type RightPanelOverlayState,
} from "./use-right-panel-layout";
import s from "./checkpoint-drawer.module.css";

export interface CheckpointDrawerProps {
  open: boolean;
  /** Live or persistent session resolver. */
  ensureGatewaySession: () => Promise<string>;
  /**
   * Optional idle-session recycler used after enabling checkpoints when an
   * already-live Core session still reports `enabled: false` (Core freezes
   * `agent._checkpoint_mgr` at session creation and `PUT /api/config` does not
   * live-sync checkpoints into existing agents). Returns the refreshed session
   * id, or `null` if recycling is unavailable (e.g. busy turn).
   */
  recycleGatewaySession?: (staleSessionId: string) => Promise<string | null>;
  ownerProfile?: string | null;
  messages: readonly ChatMessage[];
  /** True while a turn is actively streaming (blocks whole-tree restore, allows single-file restore). */
  busy?: boolean;
  /** Optional commit hash or 1-based index to focus when opened (e.g. from `/rollback diff`). */
  initialTargetHash?: string | null;
  /** Optional file names highlighted from a recent `/undo` notice. */
  highlightFiles?: readonly string[];
  onClose: () => void;
  /** Reports overlay layout state so header & drilldown coordinate with right overlay. */
  onOverlayStateChange?: (state: RightPanelOverlayState) => void;
  /** Invoked when a restore also rewound session history (`history_removed > 0`). */
  onHistoryRewound?: (sessionId: string) => Promise<void> | void;
  /** Optional injection hooks for unit tests. */
  rpc?: {
    list?: typeof requestRollbackList;
    diff?: typeof requestRollbackDiff;
    restore?: typeof requestRollbackRestore;
    enableCheckpoints?: (profile?: string | null) => Promise<void>;
  };
}

interface RestoreFeedback {
  tone: "success" | "warning" | "error";
  headline: string;
  restoredFiles?: string[];
  skippedUserEdits?: string[];
  skippedOversize?: string[];
  failedDeletes?: string[];
}

function buildRestoreFeedback(
  result: RollbackRestoreResult,
  opts: { target: string; filePath?: string; all?: boolean },
): RestoreFeedback {
  if (!result.success) {
    return {
      tone: "error",
      headline: formatRollbackRestoreSummary(result, opts),
    };
  }
  const hasWarnings = Boolean(
    result.skipped_user_edits?.length ||
      result.skipped_oversize?.length ||
      result.failed_deletes?.length,
  );
  return {
    tone: hasWarnings ? "warning" : "success",
    headline: formatRollbackRestoreSummary(result, opts),
    restoredFiles: result.restored_files ?? undefined,
    skippedUserEdits: result.skipped_user_edits ?? undefined,
    skippedOversize: result.skipped_oversize ?? undefined,
    failedDeletes: result.failed_deletes ?? undefined,
  };
}

export function buildEnableCheckpointsConfigPayload(
  profile?: string | null,
): Record<string, unknown> {
  const wire = wireProfile(profile);
  return {
    config: { checkpoints: { enabled: true } },
    ...(wire ? { profile: wire } : {}),
  };
}

async function defaultEnableCheckpoints(profile?: string | null): Promise<void> {
  await putJSON("/api/config", buildEnableCheckpointsConfigPayload(profile), MutationOkResponse);
}

export function CheckpointDrawer({
  open,
  ensureGatewaySession,
  recycleGatewaySession,
  ownerProfile,
  messages,
  busy = false,
  initialTargetHash,
  highlightFiles,
  onClose,
  onOverlayStateChange,
  onHistoryRewound,
  rpc,
}: CheckpointDrawerProps) {
  const drawerRef = useRef<HTMLElement>(null);
  const { preferredWidth, resizing, onResizeStart } = usePanelWidth(
    440,
    RIGHT_PANEL_MIN_WIDTH,
    720,
    { storedMax: 720 },
  );
  const layout = useRightPanelLayout({
    containerRef: drawerRef,
    open,
    onAutoDismiss: onClose,
    preferredWidth,
    fallbackWidth: 440,
    minPanelWidth: RIGHT_PANEL_MIN_WIDTH,
    maxPanelWidth: 720,
  });
  const width = layout.renderedWidth;
  const queryClient = useQueryClient();
  const confirm = useOptionalConfirm()?.confirm;

  useEffect(() => {
    onOverlayStateChange?.({
      open,
      isOverlay: open && layout.isOverlay,
      renderedWidth: layout.renderedWidth,
      hostWidth: layout.hostWidth,
    });
  }, [layout.hostWidth, layout.isOverlay, layout.renderedWidth, onOverlayStateChange, open]);

  useEffect(
    () => () => {
      onOverlayStateChange?.({
        open: false,
        isOverlay: false,
        renderedWidth: 0,
        hostWidth: undefined,
      });
    },
    [onOverlayStateChange],
  );

  useEffect(() => {
    if (!open) return;
    return registerEscapeHandler({
      id: "checkpoint-drawer.escape",
      priority: layout.isOverlay ? 28 : 10,
      allowInEditable: false,
      handler: (event) => {
        if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) {
          return false;
        }
        if (hasBlockingOverlay()) return false;
        event.preventDefault();
        onClose();
        return true;
      },
    });
  }, [layout.isOverlay, onClose, open]);

  const handleResizePointerDown = useCallback(
    (event: ReactPointerEvent) => {
      if (!layout.resizable) return;
      onResizeStart(event, width, layout.maxSplitWidth);
    },
    [layout.maxSplitWidth, layout.resizable, onResizeStart, width],
  );

  const listFn = rpc?.list ?? requestRollbackList;
  const diffFn = rpc?.diff ?? requestRollbackDiff;
  const restoreFn = rpc?.restore ?? requestRollbackRestore;
  const enableFn = rpc?.enableCheckpoints ?? defaultEnableCheckpoints;

  const [listState, setListState] = useState<
    | { kind: "idle" }
    | { kind: "loading" }
    | { kind: "ready"; data: RollbackListResult }
    | { kind: "unsupported"; reason: string }
    | { kind: "error"; message: string }
  >({ kind: "idle" });

  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [diffByHash, setDiffByHash] = useState<Record<string, RollbackDiffResult>>({});
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);
  const [enableNotice, setEnableNotice] = useState<string | null>(null);

  const [restoringMode, setRestoringMode] = useState<"safe" | "force" | null>(null);
  const [restoringFile, setRestoringFile] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<RestoreFeedback | null>(null);

  const sessionIdRef = useRef<string | null>(null);

  const checkpoints: NormalizedCheckpoint[] = useMemo(() => {
    if (listState.kind !== "ready") return [];
    return normalizeCheckpoints(listState.data.checkpoints, messages);
  }, [listState, messages]);

  const selectedCheckpoint = useMemo(
    () => checkpoints.find((cp) => cp.hash === selectedHash) ?? null,
    [checkpoints, selectedHash],
  );

  const applyListResult = useCallback(
    (data: RollbackListResult, preferredTarget?: string | null) => {
      setListState({ kind: "ready", data });
      const normalized = normalizeCheckpoints(data.checkpoints, messages);
      const nextHash = resolveCheckpointSelection(
        normalized,
        preferredTarget ?? initialTargetHash,
      );
      setSelectedHash(nextHash);
    },
    [initialTargetHash, messages],
  );

  const loadList = useCallback(
    async (preferredTarget?: string | null) => {
      setListState({ kind: "loading" });
      setDiffError(null);
      try {
        const sid = await ensureGatewaySession();
        sessionIdRef.current = sid;
        const data = await listFn(sid, { profile: ownerProfile });
        applyListResult(data, preferredTarget);
      } catch (error) {
        if (isRollbackUnsupportedError(error)) {
          setListState({
            kind: "unsupported",
            reason: "当前连接的 Hermes 内核暂不支持文件检查点接口（rollback.list）。请升级内核后使用。",
          });
        } else if (isContainerCheckpointError(error)) {
          setListState({
            kind: "unsupported",
            reason: "当前会话运行在容器或远程终端中，宿主机文件快照不适用于此环境。",
          });
        } else {
          setListState({
            kind: "error",
            message: formatOperationError(error, "加载文件检查点", "connection"),
          });
        }
      }
    },
    [applyListResult, ensureGatewaySession, listFn, ownerProfile],
  );

  const loadDiff = useCallback(
    async (hash: string, force = false) => {
      if (!hash) return;
      if (!force && diffByHash[hash]) return;
      setDiffLoading(true);
      setDiffError(null);
      try {
        const sid = sessionIdRef.current ?? (await ensureGatewaySession());
        sessionIdRef.current = sid;
        const result = await diffFn(sid, hash, { profile: ownerProfile });
        setDiffByHash((prev) => ({ ...prev, [hash]: result }));
      } catch (error) {
        setDiffError(
          isContainerCheckpointError(error)
            ? "当前为容器会话，无法对比宿主机工作区差异。"
            : formatOperationError(error, "加载文件差异", "connection"),
        );
      } finally {
        setDiffLoading(false);
      }
    },
    [diffByHash, diffFn, ensureGatewaySession, ownerProfile],
  );

  const listEnabled = listState.kind === "ready" && listState.data.enabled;

  useEffect(() => {
    if (!open) return;
    setFeedback(null);
    setEnableError(null);
    setEnableNotice(null);
    setDiffByHash({});
    void loadList(initialTargetHash);
    // Intentionally triggered on drawer open or target focus change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialTargetHash]);

  useEffect(() => {
    if (!open || !selectedHash || !listEnabled) return;
    void loadDiff(selectedHash);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, selectedHash, listEnabled]);

  const handleEnable = useCallback(async () => {
    if (enabling) return;
    setEnabling(true);
    setEnableError(null);
    setEnableNotice(null);
    try {
      await enableFn(ownerProfile);
      await queryClient.invalidateQueries({ queryKey: ["config"] });

      let sid = sessionIdRef.current ?? (await ensureGatewaySession());
      sessionIdRef.current = sid;
      let data = await listFn(sid, { profile: ownerProfile });

      if (!data.enabled && !busy && recycleGatewaySession) {
        const recycledSid = await recycleGatewaySession(sid);
        if (recycledSid) {
          sid = recycledSid;
          sessionIdRef.current = sid;
          data = await listFn(sid, { profile: ownerProfile });
        }
      }

      applyListResult(data, null);

      if (!data.enabled) {
        if (busy) {
          setEnableNotice(
            "已保存本地文件快照配置；当前回复进行中，待本轮结束后再次点击即可在当前会话生效。",
          );
        } else {
          setEnableError(
            "已写入本地文件快照配置，但当前内核会话仍显示未开启（可能受环境变量覆盖或会话未重载）。请新建对话或重启应用后重试。",
          );
        }
      }
    } catch (error) {
      setEnableError(formatOperationError(error, "开启本地文件快照"));
    } finally {
      setEnabling(false);
    }
  }, [
    applyListResult,
    busy,
    enableFn,
    enabling,
    ensureGatewaySession,
    listFn,
    ownerProfile,
    queryClient,
    recycleGatewaySession,
  ]);

  const handleRestoreFile = useCallback(
    async (filePath: string) => {
      if (!selectedCheckpoint || restoringFile || restoringMode) return;
      setRestoringFile(filePath);
      setFeedback(null);
      try {
        const sid = sessionIdRef.current ?? (await ensureGatewaySession());
        sessionIdRef.current = sid;
        const result = await restoreFn(sid, {
          hash: selectedCheckpoint.hash,
          filePath,
          profile: ownerProfile,
        });
        setFeedback(
          buildRestoreFeedback(result, {
            target: selectedCheckpoint.shortHash,
            filePath,
          }),
        );
        if (result.success) {
          await loadDiff(selectedCheckpoint.hash, true);
        }
      } catch (error) {
        setFeedback({
          tone: "error",
          headline: classifyOperationError(error, {
            domain: "operation",
            action: `恢复文件 ${filePath}`,
          }).title,
        });
      } finally {
        setRestoringFile(null);
      }
    },
    [ensureGatewaySession, loadDiff, ownerProfile, restoreFn, restoringFile, restoringMode, selectedCheckpoint],
  );

  const handleRestoreWorkspace = useCallback(
    async (forceAll: boolean) => {
      if (!selectedCheckpoint || restoringMode || restoringFile || busy) return;

      if (forceAll && confirm) {
        const ok = await confirm({
          title: "强制全量覆盖工作区",
          body: (
            <>
              将把当前工作区强制覆盖回检查点 <code>{selectedCheckpoint.shortHash}</code>（
              {selectedCheckpoint.reasonLabel}）。
              <br />
              <strong>
                你在该快照之后手动修改的所有本地文件都将被覆盖且无法撤销
              </strong>
              ，确定继续吗？
            </>
          ),
          confirmLabel: "确认强制覆盖",
          cancelLabel: "取消",
          danger: true,
          focusMessage: true,
        });
        if (!ok) return;
      }

      setRestoringMode(forceAll ? "force" : "safe");
      setFeedback(null);
      try {
        const sid = sessionIdRef.current ?? (await ensureGatewaySession());
        sessionIdRef.current = sid;
        const result = await restoreFn(sid, {
          hash: selectedCheckpoint.hash,
          all: forceAll,
          profile: ownerProfile,
        });
        setFeedback(
          buildRestoreFeedback(result, {
            target: selectedCheckpoint.shortHash,
            all: forceAll,
          }),
        );
        if (result.success) {
          if ((result.history_removed ?? 0) > 0) {
            await onHistoryRewound?.(sid);
          }
          await loadDiff(selectedCheckpoint.hash, true);
        }
      } catch (error) {
        setFeedback({
          tone: "error",
          headline: formatOperationError(error, "恢复工作区"),
        });
      } finally {
        setRestoringMode(null);
      }
    },
    [
      busy,
      confirm,
      ensureGatewaySession,
      loadDiff,
      onHistoryRewound,
      ownerProfile,
      restoreFn,
      restoringFile,
      restoringMode,
      selectedCheckpoint,
    ],
  );

  if (!open) return null;

  const activeDiff = selectedHash ? diffByHash[selectedHash] : undefined;
  const parsedSections = parseRollbackDiff(activeDiff);

  return (
    <aside
      ref={drawerRef}
      className={s.drawer}
      style={{ width, flexBasis: layout.isOverlay ? 0 : width }}
      aria-label="文件检查点"
      data-testid="checkpoint-drawer"
      data-overlay={layout.isOverlay ? "true" : undefined}
      data-resizing={resizing ? "true" : undefined}
      data-snap={layout.snap ? "true" : undefined}
    >
      {layout.resizable ? (
        <PanelResizeHandle
          ariaLabel="调整文件检查点面板宽度"
          resizing={resizing}
          onPointerDown={handleResizePointerDown}
        />
      ) : null}

      <div className={s.header}>
        <div className={s.headerTitle}>
          <SysClockIcon size={16} aria-hidden="true" />
          <span>文件检查点</span>
          {listState.kind === "ready" && listState.data.enabled ? (
            <span className={s.countBadge}>{checkpoints.length}</span>
          ) : null}
        </div>
        <div className={s.headerActions}>
          <button
            type="button"
            className={s.iconButton}
            onClick={() => {
              setDiffByHash({});
              void loadList(selectedHash);
            }}
            disabled={listState.kind === "loading"}
            title="刷新检查点"
            aria-label="刷新检查点"
          >
            <ImRefreshIcon size={12} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={s.iconButton}
            onClick={onClose}
            data-testid="checkpoint-drawer-close"
            title={layout.isOverlay ? "收起侧栏 (Esc)" : "关闭面板"}
            aria-label="关闭文件检查点"
          >
            <CtrlCloseIcon size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      {highlightFiles && highlightFiles.length > 0 ? (
        <div className={s.highlightBanner} role="status">
          <SysInfoIcon size={12} aria-hidden="true" />
          <span>
            最近回溯涉及改动：{formatChangedFilesSummary(highlightFiles, 4)}
          </span>
        </div>
      ) : null}

      <div className={s.body}>
        {listState.kind === "loading" || listState.kind === "idle" ? (
          <div className={s.stateCenter}>
            <LoadingIndicator size="sm" />
            <span>正在读取本地文件检查点…</span>
          </div>
        ) : listState.kind === "unsupported" ? (
          <div className={s.stateCenter}>
            <SysInfoIcon size={20} aria-hidden="true" />
            <p className={s.stateText}>{listState.reason}</p>
          </div>
        ) : listState.kind === "error" ? (
          <div className={s.stateCenter}>
            <SysWarnIcon size={20} aria-hidden="true" />
            <p className={s.stateText}>加载检查点失败：{listState.message}</p>
            <Button variant="outline" size="sm" onClick={() => void loadList(selectedHash)}>
              重试
            </Button>
          </div>
        ) : !listState.data.enabled ? (
          <CheckpointEnableCard
            enabling={enabling}
            error={enableError}
            notice={enableNotice}
            onEnable={() => void handleEnable()}
          />
        ) : checkpoints.length === 0 ? (
          <div className={s.stateCenter} data-testid="checkpoint-empty-state">
            <SysShieldOkIcon size={20} aria-hidden="true" />
            <p className={s.stateTitle}>本地文件快照已开启</p>
            <p className={s.stateText}>
              当前工作区暂无检查点。当 Hermes 准备编辑或写入本地文件时，会自动在此记录可回溯快照。
            </p>
          </div>
        ) : (
          <>
            <div className={s.timelineSection}>
              <div className={s.sectionLabel}>快照时间线（最新优先）</div>
              <div className={s.checkpointList} role="listbox" aria-label="检查点列表">
                {checkpoints.map((cp) => {
                  const active = cp.hash === selectedHash;
                  return (
                    <button
                      key={cp.hash || cp.index}
                      type="button"
                      role="option"
                      aria-selected={active}
                      className={s.checkpointItem}
                      data-active={active ? "true" : undefined}
                      data-testid={`checkpoint-item-${cp.index}`}
                      onClick={() => {
                        setSelectedHash(cp.hash);
                        setFeedback(null);
                      }}
                    >
                      <div className={s.checkpointTopRow}>
                        <span className={s.checkpointHash}>
                          #{cp.index} · {cp.shortHash}
                        </span>
                        <span className={s.checkpointTime}>
                          {formatCheckpointTime(cp.timestampMs, cp.rawTimestamp)}
                        </span>
                      </div>
                      <div className={s.checkpointReason} title={cp.reason || cp.reasonLabel}>
                        <span>{cp.reasonLabel}</span>
                        {cp.reason && cp.reason !== cp.reasonLabel ? (
                          <span className={s.checkpointRawReason}>{cp.reason}</span>
                        ) : null}
                      </div>
                      {cp.linkedTurn ? (
                        <div className={s.checkpointTurnTag}>
                          第 {cp.linkedTurn.ordinal} 轮 · {cp.linkedTurn.preview}
                        </div>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            </div>

            {selectedCheckpoint ? (
              <div className={s.detailSection}>
                <div className={s.detailHead}>
                  <div className={s.sectionLabel}>
                    变更预览 · <code>{selectedCheckpoint.shortHash}</code>
                  </div>
                  <button
                    type="button"
                    className={s.textButton}
                    disabled={diffLoading}
                    onClick={() => void loadDiff(selectedCheckpoint.hash, true)}
                  >
                    重新比对
                  </button>
                </div>

                {feedback ? (
                  <div
                    className={s.feedbackBanner}
                    data-tone={feedback.tone}
                    role={feedback.tone === "error" ? "alert" : "status"}
                    data-testid="checkpoint-restore-feedback"
                  >
                    <div className={s.feedbackHeadline}>{feedback.headline}</div>
                  </div>
                ) : null}

                {diffLoading && !activeDiff ? (
                  <div className={s.diffLoading}>
                    <LoadingIndicator size="xs" />
                    <span>正在对比当前工作区差异…</span>
                  </div>
                ) : diffError ? (
                  <div className={s.inlineError} role="alert">
                    获取 Diff 失败：{diffError}
                  </div>
                ) : (
                  <CheckpointDiffView
                    sections={parsedSections}
                    statText={activeDiff?.stat}
                    restoringFile={restoringFile}
                    disabled={Boolean(restoringMode)}
                    onRestoreFile={(filePath) => void handleRestoreFile(filePath)}
                  />
                )}
              </div>
            ) : null}
          </>
        )}
      </div>

      {listState.kind === "ready" && listState.data.enabled && selectedCheckpoint ? (
        <div className={s.footer}>
          {busy ? (
            <div className={s.busyHint}>
              回复进行中仅支持单文件恢复，等待本轮结束后可恢复整个工作区。
            </div>
          ) : null}
          <div className={s.footerActions}>
            <Button
              variant="solid"
              tone="accent"
              size="sm"
              disabled={busy || Boolean(restoringMode) || Boolean(restoringFile)}
              onClick={() => void handleRestoreWorkspace(false)}
              data-testid="checkpoint-restore-safe-btn"
            >
              {restoringMode === "safe" ? (
                <LoadingIndicator size="xs" />
              ) : (
                <ChatUndoIcon size={12} aria-hidden="true" />
              )}
              <span>安全恢复工作区（保留手改）</span>
            </Button>
            <Button
              variant="outline"
              tone="danger"
              size="sm"
              disabled={busy || Boolean(restoringMode) || Boolean(restoringFile)}
              onClick={() => void handleRestoreWorkspace(true)}
              data-testid="checkpoint-restore-force-btn"
            >
              {restoringMode === "force" ? <LoadingIndicator size="xs" /> : null}
              <span>强制全量覆盖</span>
            </Button>
          </div>
        </div>
      ) : null}
    </aside>
  );
}
