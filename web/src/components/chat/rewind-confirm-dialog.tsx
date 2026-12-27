import { useCallback, useEffect, useRef, useState } from "react";
import {
  ChatUndoIcon,
  CtrlChevronDownIcon,
  CtrlChevronUpIcon,
  DocCodeIcon,
  SysClockIcon,
  SysInfoIcon,
  SysShieldOkIcon,
} from "@hermes/icons";
import { Button, Dialog, LoadingIndicator } from "@hermes/shared-ui";
import type { MessageCheckpoint } from "@hermes/protocol";
import type { RemovedTurnPreview } from "@/lib/message-actions";
import { parseRollbackDiff } from "@/lib/checkpoint-diff";
import {
  isContainerCheckpointError,
  isRollbackUnsupportedError,
  requestRollbackDiff,
  requestRollbackList,
} from "@/lib/rollback-rpc";
import s from "./rewind-confirm-dialog.module.css";

export type RewindConfirmKind = "rewind" | "edit" | "regenerate";

export interface RewindConfirmRequest {
  kind: RewindConfirmKind;
  title: string;
  description: string;
  confirmLabel: string;
  danger?: boolean;
  /** User turns that will be removed (or re-run). */
  removedTurns: RemovedTurnPreview[];
  /** Earliest impacted user message rowId / timestamp (for `rollback.list({ undo_message_id })`). */
  firstImpactedRowId?: number;
  firstImpactedCreatedAt?: number;
  /** Bound P-190 checkpoint from `display_metadata.checkpoint`, if present. */
  boundCheckpoint: MessageCheckpoint | null;
}

export interface RewindConfirmDecision {
  confirmed: boolean;
  restoreFiles: boolean;
  checkpointHash?: string;
}

export interface RewindConfirmDialogProps {
  request: RewindConfirmRequest | null;
  ensureGatewaySession?: () => Promise<string>;
  ownerProfile?: string | null;
  onResolve: (decision: RewindConfirmDecision) => void;
  onOpenCheckpoints?: (opts?: { focusHash?: string; highlightFiles?: string[] }) => void;
  /** Optional RPC overrides for unit tests. */
  rpc?: {
    list?: typeof requestRollbackList;
    diff?: typeof requestRollbackDiff;
  };
}

interface ProbeState {
  loading: boolean;
  enabled: boolean | null;
  affectedFiles: string[];
  containerUnsupported: boolean;
  rollbackUnsupported: boolean;
}

const MAX_COLLAPSED_TURNS = 4;
const MAX_PREVIEW_FILES = 6;

export function RewindConfirmDialog({
  request,
  ensureGatewaySession,
  ownerProfile,
  onResolve,
  onOpenCheckpoints,
  rpc,
}: RewindConfirmDialogProps) {
  const [restoreMode, setRestoreMode] = useState<"chat-only" | "chat-and-files">("chat-only");
  const [turnsExpanded, setTurnsExpanded] = useState(false);
  const [probe, setProbe] = useState<ProbeState>({
    loading: false,
    enabled: null,
    affectedFiles: [],
    containerUnsupported: false,
    rollbackUnsupported: false,
  });

  const listFn = rpc?.list ?? requestRollbackList;
  const diffFn = rpc?.diff ?? requestRollbackDiff;

  useEffect(() => {
    if (!request) return;
    setRestoreMode("chat-only");
    setTurnsExpanded(false);

    if (!ensureGatewaySession) {
      setProbe({
        loading: false,
        enabled: request.boundCheckpoint ? true : null,
        affectedFiles: [],
        containerUnsupported: false,
        rollbackUnsupported: false,
      });
      return;
    }

    let cancelled = false;
    setProbe({
      loading: true,
      enabled: null,
      affectedFiles: [],
      containerUnsupported: false,
      rollbackUnsupported: false,
    });

    void (async () => {
      try {
        const sid = await ensureGatewaySession();
        const listRes = await listFn(sid, {
          profile: ownerProfile,
          ...(request.firstImpactedRowId !== undefined
            ? { undoMessageId: request.firstImpactedRowId }
            : {}),
          ...(request.firstImpactedCreatedAt !== undefined
            ? { undoSince: Math.floor(request.firstImpactedCreatedAt / 1000) }
            : {}),
        });
        if (cancelled) return;

        let files = listRes.undo_hint?.files ?? [];
        if (files.length === 0 && listRes.enabled && request.boundCheckpoint?.hash) {
          try {
            const diffRes = await diffFn(sid, request.boundCheckpoint.hash, {
              profile: ownerProfile,
            });
            if (!cancelled) {
              files = parseRollbackDiff(diffRes)
                .map((sec) => sec.path)
                .filter((p) => p && p !== "工作区变更");
            }
          } catch {
            // Diff probe is best-effort for preview only.
          }
        }
        if (cancelled) return;

        setProbe({
          loading: false,
          enabled: listRes.enabled,
          affectedFiles: files,
          containerUnsupported: false,
          rollbackUnsupported: false,
        });
      } catch (error) {
        if (cancelled) return;
        setProbe({
          loading: false,
          enabled: false,
          affectedFiles: [],
          containerUnsupported: isContainerCheckpointError(error),
          rollbackUnsupported: isRollbackUnsupportedError(error),
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [diffFn, ensureGatewaySession, listFn, ownerProfile, request]);

  const open = request !== null;
  const canRestoreBoundFiles = Boolean(
    request?.boundCheckpoint?.hash &&
      !probe.containerUnsupported &&
      !probe.rollbackUnsupported &&
      probe.enabled !== false,
  );
  const shortHash = request?.boundCheckpoint?.hash?.slice(0, 7) ?? "";
  const turns = request?.removedTurns ?? [];
  const collapsibleTurns = turns.length > MAX_COLLAPSED_TURNS;
  const visibleTurns = collapsibleTurns && !turnsExpanded ? turns.slice(0, MAX_COLLAPSED_TURNS) : turns;
  const hiddenTurnCount = Math.max(0, turns.length - MAX_COLLAPSED_TURNS);

  const handleCancel = () => {
    onResolve({ confirmed: false, restoreFiles: false });
  };

  const handleConfirm = () => {
    const restoreFiles = canRestoreBoundFiles && restoreMode === "chat-and-files";
    onResolve({
      confirmed: true,
      restoreFiles,
      ...(restoreFiles && request?.boundCheckpoint?.hash
        ? { checkpointHash: request.boundCheckpoint.hash }
        : {}),
    });
  };

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) handleCancel();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content
          className={s.dialog}
          data-testid="rewind-confirm-dialog"
        >
          <div className={s.head}>
            <Dialog.Title asChild>
              <h2 className={s.title}>
                <ChatUndoIcon size={16} aria-hidden="true" />
                <span>{request?.title ?? "确认回溯"}</span>
              </h2>
            </Dialog.Title>
          </div>

          <div className={s.body}>
            {request?.description ? (
              <Dialog.Description asChild>
                <p className={s.desc}>{request.description}</p>
              </Dialog.Description>
            ) : null}

            {turns.length > 0 ? (
              <div className={s.section} data-testid="rewind-turns-preview">
                <div className={s.sectionHead}>
                  <span>
                    {request?.kind === "edit"
                      ? `将被清除的后续对话（${turns.length} 轮）`
                      : `将被移除的对话轮次（${turns.length} 轮）`}
                  </span>
                </div>
                <ul className={s.turnList}>
                  {visibleTurns.map((turn) => (
                    <li key={turn.messageId} className={s.turnRow}>
                      <span className={s.turnIndex}>第 {turn.ordinal} 轮</span>
                      <span className={s.turnText} title={turn.text}>
                        {turn.text}
                      </span>
                      {turn.checkpoint?.hash ? (
                        <span
                          className={s.turnCheckpointBadge}
                          title={`已绑定磁盘快照 ${turn.checkpoint.hash}`}
                        >
                          <SysClockIcon size={12} aria-hidden="true" />
                          <span>{turn.checkpoint.hash.slice(0, 7)}</span>
                        </span>
                      ) : null}
                    </li>
                  ))}
                </ul>
                {collapsibleTurns ? (
                  <button
                    type="button"
                    className={s.expandBtn}
                    onClick={() => setTurnsExpanded((v) => !v)}
                    data-testid="rewind-turns-toggle"
                  >
                    {turnsExpanded ? (
                      <>
                        <CtrlChevronUpIcon size={12} aria-hidden="true" />
                        <span>收起轮次预览</span>
                      </>
                    ) : (
                      <>
                        <CtrlChevronDownIcon size={12} aria-hidden="true" />
                        <span>展开其余 {hiddenTurnCount} 轮提问</span>
                      </>
                    )}
                  </button>
                ) : null}
              </div>
            ) : null}

            <div className={s.section} data-testid="rewind-files-section">
              <div className={s.sectionHead}>
                <span>磁盘工作区文件处理</span>
                {probe.loading ? (
                  <span className={s.probeLoading}>
                    <LoadingIndicator size="xs" />
                    <span>检测关联快照…</span>
                  </span>
                ) : null}
              </div>

              {canRestoreBoundFiles ? (
                <div className={s.radioGroup} role="radiogroup" aria-label="回溯范围选择">
                  <label
                    className={s.radioOption}
                    data-selected={restoreMode === "chat-only" ? "true" : undefined}
                  >
                    <input
                      type="radio"
                      name="rewind-file-mode"
                      value="chat-only"
                      checked={restoreMode === "chat-only"}
                      onChange={() => setRestoreMode("chat-only")}
                      data-testid="rewind-option-chat-only"
                    />
                    <div className={s.radioContent}>
                      <div className={s.radioTitle}>
                        <span>仅回溯对话</span>
                        <span className={s.safeTag}>默认安全</span>
                      </div>
                      <div className={s.radioDesc}>
                        仅撤销对话历史，不改动当前磁盘上的任何本地文件。
                      </div>
                    </div>
                  </label>

                  <label
                    className={s.radioOption}
                    data-selected={restoreMode === "chat-and-files" ? "true" : undefined}
                  >
                    <input
                      type="radio"
                      name="rewind-file-mode"
                      value="chat-and-files"
                      checked={restoreMode === "chat-and-files"}
                      onChange={() => setRestoreMode("chat-and-files")}
                      data-testid="rewind-option-chat-and-files"
                    />
                    <div className={s.radioContent}>
                      <div className={s.radioTitle}>
                        <span>同时将磁盘文件恢复到此轮快照（安全模式）</span>
                        {shortHash ? <code className={s.hashChip}>{shortHash}</code> : null}
                      </div>
                      <div className={s.radioDesc}>
                        先按安全模式恢复工作区文件（自动保留你手动编辑的文件），成功后再回溯对话；若文件恢复失败将中止回溯。
                      </div>
                      {probe.affectedFiles.length > 0 ? (
                        <div className={s.filePreviewWrap} data-testid="rewind-affected-files">
                          {probe.affectedFiles.slice(0, MAX_PREVIEW_FILES).map((file) => (
                            <span key={file} className={s.fileChip} title={file}>
                              <DocCodeIcon size={12} aria-hidden="true" />
                              <span className={s.fileChipText}>{file}</span>
                            </span>
                          ))}
                          {probe.affectedFiles.length > MAX_PREVIEW_FILES ? (
                            <span className={s.fileMoreChip}>
                              +{probe.affectedFiles.length - MAX_PREVIEW_FILES} 个文件
                            </span>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  </label>
                </div>
              ) : (
                <div className={s.fallbackBox} data-testid="rewind-no-checkpoint-note">
                  <div className={s.fallbackHeader}>
                    {probe.containerUnsupported ? (
                      <SysInfoIcon size={16} aria-hidden="true" />
                    ) : (
                      <SysShieldOkIcon size={16} aria-hidden="true" />
                    )}
                    <span>
                      {probe.containerUnsupported
                        ? "当前为容器或远程终端会话，无宿主机绑定文件快照，将仅回溯对话。"
                        : "当前轮无绑定文件快照，仅回溯对话（可随时打开文件检查点手动恢复）。"}
                    </span>
                  </div>
                  {probe.affectedFiles.length > 0 ? (
                    <div className={s.filePreviewWrap} data-testid="rewind-hint-files">
                      {probe.affectedFiles.slice(0, MAX_PREVIEW_FILES).map((file) => (
                        <span key={file} className={s.fileChip} title={file}>
                          <DocCodeIcon size={12} aria-hidden="true" />
                          <span className={s.fileChipText}>{file}</span>
                        </span>
                      ))}
                      {probe.affectedFiles.length > MAX_PREVIEW_FILES ? (
                        <span className={s.fileMoreChip}>
                          +{probe.affectedFiles.length - MAX_PREVIEW_FILES} 个文件
                        </span>
                      ) : null}
                    </div>
                  ) : null}
                  {onOpenCheckpoints && !probe.containerUnsupported && !probe.rollbackUnsupported ? (
                    <button
                      type="button"
                      className={s.openDrawerLink}
                      onClick={() => {
                        handleCancel();
                        onOpenCheckpoints({ highlightFiles: probe.affectedFiles });
                      }}
                    >
                      去「文件检查点」抽屉手动查看 →
                    </button>
                  ) : null}
                </div>
              )}
            </div>
          </div>

          <div className={s.foot}>
            <Button variant="outline" onClick={handleCancel} data-testid="rewind-cancel-btn">
              取消
            </Button>
            <Button
              variant="solid"
              tone={request?.danger ? "danger" : "accent"}
              onClick={handleConfirm}
              data-testid="rewind-confirm-btn"
            >
              {canRestoreBoundFiles && restoreMode === "chat-and-files"
                ? "确认并同步恢复文件"
                : request?.confirmLabel ?? "确认回溯"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** Imperative controller hook matching `useConfirm()` ergonomics for `RewindConfirmDialog`. */
export function useRewindConfirmDialog() {
  const [request, setRequest] = useState<RewindConfirmRequest | null>(null);
  const resolverRef = useRef<((decision: RewindConfirmDecision) => void) | null>(null);

  const ask = useCallback((nextRequest: RewindConfirmRequest): Promise<RewindConfirmDecision> => {
    if (resolverRef.current) {
      resolverRef.current({ confirmed: false, restoreFiles: false });
      resolverRef.current = null;
    }
    setRequest(nextRequest);
    return new Promise<RewindConfirmDecision>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  const onResolve = useCallback((decision: RewindConfirmDecision) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setRequest(null);
    resolve?.(decision);
  }, []);

  useEffect(() => {
    return () => {
      if (resolverRef.current) {
        resolverRef.current({ confirmed: false, restoreFiles: false });
        resolverRef.current = null;
      }
    };
  }, []);

  return {
    ask,
    dialogProps: {
      request,
      onResolve,
    },
  };
}
