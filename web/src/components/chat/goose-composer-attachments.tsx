import { useCallback, useEffect, useId, useMemo, useRef, useState, type MutableRefObject } from "react";
import { useSetAtom } from "jotai";
import type { PendingRouteView } from "@hermes/protocol";
import { DocFolderIcon } from "@hermes/icons";
import { Button, LoadingIndicator } from "@hermes/shared-ui";
import { MicrophonePermissionRecovery } from "@/components/microphone-permission-recovery";
import {
  closePreviewModalAtom,
  isSafeRasterImageDataUrl,
  openPreviewModalAtom,
  syncPreviewModalItemsAtom,
  type PreviewItem,
} from "@/features/preview";
import { useActiveProfileName } from "@/hooks/use-profiles";
import { fileNameFromPath, isImagePath } from "@/lib/composer-prompt";
import { isSafeLocalRevealPath } from "@/lib/markdown-local-path";
import { SAVED_MICROPHONE_BLOCK } from "@/lib/microphone-permission";
import { reasoningEffortShortLabel, type ReasoningEffort } from "@/lib/reasoning-effort";
import { readAttachmentDataUrl } from "@/lib/transport";
import { truncateMiddle } from "@/lib/truncate-middle";
import { isVoiceSetupErrorMessage } from "@/lib/voice";
import type { ComposerAttachment, ComposerModelSelection } from "./composer-types";
import type { RetryModelSwitchAction } from "./timeline/retry-model-switch-button";
import { formatVoiceElapsed, type ComposerVoiceStatus } from "./use-composer-voice";
import s from "./goose-composer.module.css";
import a from "./goose-composer-attachments.module.css";

export function ComposerErrorMessage({
  message,
  onConfigureVoice,
}: {
  message: string;
  onConfigureVoice?: () => void;
}) {
  if (message === SAVED_MICROPHONE_BLOCK) {
    return <div className={s.errorText}><MicrophonePermissionRecovery recordingError className={s.errorAction} /></div>;
  }
  const showVoiceSetup = isVoiceSetupErrorMessage(message);
  return (
    <div className={s.errorText}>
      <span>{message}</span>
      {showVoiceSetup && onConfigureVoice ? (
        <button type="button" className={s.errorAction} onClick={onConfigureVoice}>
          去配置语音
        </button>
      ) : null}
    </div>
  );
}

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const LONG_PASTE_CHAR_THRESHOLD = 2500;
export const LONG_PASTE_LINE_THRESHOLD = 35;

export interface PastedTextAttachment {
  id: string;
  text: string;
  preview: string;
  lineCount: number;
  charCount: number;
}

export function countTextLines(text: string): number {
  if (!text) return 0;
  return text.split(/\r\n|\r|\n/).length;
}

export function shouldFoldPastedText(text: string): boolean {
  if (!text) return false;
  return text.length > LONG_PASTE_CHAR_THRESHOLD || countTextLines(text) > LONG_PASTE_LINE_THRESHOLD;
}

export function createPastedTextAttachment(text: string, index = 0): PastedTextAttachment {
  const lines = text.split(/\r\n|\r|\n/);
  const firstNonEmpty = lines.find((line) => line.trim().length > 0)?.trim() ?? "长文本粘贴";
  const preview = firstNonEmpty.length > 48 ? `${firstNonEmpty.slice(0, 48)}…` : firstNonEmpty;
  return {
    id: `paste-${Date.now()}-${index}-${Math.random().toString(16).slice(2)}`,
    text,
    preview,
    lineCount: lines.length,
    charCount: text.length,
  };
}

/** Combine user prompt text with any folded pasted-text cards cleanly without Core changes. */
export function assemblePromptWithPastedTexts(
  text: string,
  pastedTexts: readonly PastedTextAttachment[],
): string {
  const parts: string[] = [];
  const trimmed = text.trim();
  if (trimmed) parts.push(trimmed);
  for (const item of pastedTexts) {
    if (item.text) parts.push(item.text);
  }
  return parts.join("\n\n");
}

/** Cohesive state + synchronized ref for folded long-paste attachment cards. */
export function usePastedTextAttachments(draftRevision: MutableRefObject<number>) {
  const [pastedTexts, setPastedTexts] = useState<PastedTextAttachment[]>([]);
  const pastedTextsRef = useRef<PastedTextAttachment[]>([]);
  pastedTextsRef.current = pastedTexts;

  const clear = useCallback(() => {
    pastedTextsRef.current = [];
    setPastedTexts([]);
  }, []);

  const fold = useCallback((rawText: string): boolean => {
    if (!shouldFoldPastedText(rawText)) return false;
    setPastedTexts((current) => {
      draftRevision.current += 1;
      const next = [...current, createPastedTextAttachment(rawText, current.length)];
      pastedTextsRef.current = next;
      return next;
    });
    return true;
  }, [draftRevision]);

  const take = useCallback((id: string): PastedTextAttachment | null => {
    const target = pastedTextsRef.current.find((item) => item.id === id) ?? null;
    if (!target) return null;
    setPastedTexts((current) => {
      const next = current.filter((item) => item.id !== id);
      pastedTextsRef.current = next;
      return next;
    });
    return target;
  }, []);

  const remove = useCallback((id: string) => {
    setPastedTexts((current) => {
      if (!current.some((item) => item.id === id)) return current;
      draftRevision.current += 1;
      const next = current.filter((item) => item.id !== id);
      pastedTextsRef.current = next;
      return next;
    });
  }, [draftRevision]);

  const removeIds = useCallback((ids: ReadonlySet<string>) => {
    if (!ids.size) return;
    setPastedTexts((current) => {
      const next = current.filter((item) => !ids.has(item.id));
      pastedTextsRef.current = next;
      return next;
    });
  }, []);

  return { items: pastedTexts, ref: pastedTextsRef, clear, fold, take, remove, removeIds };
}

function normalizeDroppedPath(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (text.startsWith("file://")) {
    try {
      const decoded = decodeURIComponent(new URL(text).pathname);
      return /^\/[A-Za-z]:[\\/]/.test(decoded) ? decoded.slice(1) : decoded;
    } catch {
      return text;
    }
  }
  if (text.startsWith("/") || text.startsWith("~/") || /^[A-Za-z]:[\\/]/.test(text)) {
    return text;
  }
  return null;
}

export function uniquePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const path = normalizeDroppedPath(raw);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    result.push(path);
  }
  return result;
}

function createAttachmentId(index: number): string {
  return `att-${Date.now()}-${index}-${Math.random().toString(16).slice(2)}`;
}

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || isImagePath(file.name);
}

function dataUrlMimeType(value?: string): string | undefined {
  if (!value) return undefined;
  const match = /^data:(image\/[a-z0-9.+-]+)(?:;[^,]*)?,/i.exec(value.trim());
  return match?.[1]?.toLowerCase();
}

export function createPathAttachment(
  path: string,
  index: number,
  options?: { isDirectory?: boolean },
): ComposerAttachment {
  const kind = options?.isDirectory ? "directory" : isImagePath(path) ? "image" : "file";
  return {
    id: createAttachmentId(index),
    source: "path",
    path,
    name: fileNameFromPath(path),
    kind,
    status: "ready",
  };
}

export function createFileAttachment(file: File, index: number): ComposerAttachment {
  const image = isImageFile(file);
  return {
    id: createAttachmentId(index),
    source: "browser",
    file,
    name: file.name || `attachment-${index + 1}`,
    kind: image ? "image" : "file",
    status: "ready",
    size: file.size,
    mimeType: file.type || undefined,
    previewUrl: image && typeof URL !== "undefined" ? URL.createObjectURL(file) : undefined,
  };
}

export function attachmentIdentity(attachment: ComposerAttachment): string {
  if (attachment.path) return `path:${attachment.path}`;
  if (attachment.file) {
    return `file:${attachment.file.name}:${attachment.file.size}:${attachment.file.lastModified}`;
  }
  return `name:${attachment.name}:${attachment.size ?? ""}`;
}

export function revokeAttachmentPreview(attachment: ComposerAttachment) {
  if (attachment.previewUrl?.startsWith("blob:")) {
    URL.revokeObjectURL(attachment.previewUrl);
  }
}

export function isAttachmentBusy(attachment: ComposerAttachment): boolean {
  return attachment.status === "uploading" || attachment.status === "processing";
}

export function isIndeterminateUpload(attachment: ComposerAttachment): boolean {
  return (
    attachment.status === "uploading" &&
    (attachment.progress === undefined || !Number.isFinite(attachment.progress) || attachment.progress <= 0)
  );
}

function formatAttachmentSize(size?: number): string {
  if (!Number.isFinite(size)) return "";
  const value = Number(size);
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(value >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  if (value >= 1024) return `${(value / 1024).toFixed(value >= 100 * 1024 ? 0 : 1)} KB`;
  return `${Math.max(0, Math.round(value))} B`;
}

export function attachmentDetail(attachment: ComposerAttachment): string {
  if (attachment.error) return attachment.error;
  if (attachment.status === "uploading") {
    if (isIndeterminateUpload(attachment)) return "上传中…";
    const pct = Math.round(attachment.progress ?? 0);
    if (pct >= 100) return "确认中…";
    return `上传中 ${pct}%`;
  }
  if (attachment.status === "processing") return "处理中…";
  if (attachment.status === "done") return "已添加";
  const size = formatAttachmentSize(attachment.size);
  if (size) return size;
  if (attachment.kind === "image") return "图片";
  if (attachment.kind === "directory") return "文件夹";
  return "文件";
}

export function AttachmentTray({
  attachments,
  onRemove,
  onRetry,
  pastedTexts,
  onExpandPastedText,
  onRemovePastedText,
  ownerProfile,
}: {
  attachments: ComposerAttachment[];
  onRemove: (id: string) => void;
  onRetry?: (id: string) => void;
  pastedTexts?: readonly PastedTextAttachment[];
  onExpandPastedText?: (id: string) => void;
  onRemovePastedText?: (id: string) => void;
  ownerProfile?: string;
}) {
  const trayOriginKey = `composer-tray:${useId()}`;
  const activeProfile = useActiveProfileName();
  const resolvedOwnerProfile = ownerProfile?.trim() || activeProfile?.trim() || "default";
  const openModal = useSetAtom(openPreviewModalAtom);
  const syncModalItems = useSetAtom(syncPreviewModalItemsAtom);
  const closeModal = useSetAtom(closePreviewModalAtom);

  const canReadDesktopAttachment =
    typeof window !== "undefined" && typeof window.hermesDesktop?.readAttachmentDataUrl === "function";

  // Resolve pre-send desktop image thumbnails via PR #1136 attachment capability grants.
  // Component-level mountedRef + activeKeysRef keep in-flight reads alive across
  // React StrictMode double-effects and concurrent attachment appends.
  const [resolvedPathPreviews, setResolvedPathPreviews] = useState<Record<string, string>>({});
  const [failedThumbKeys, setFailedThumbKeys] = useState<Record<string, true>>({});
  const requestedKeysRef = useRef<Set<string>>(new Set());
  const activeKeysRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    const activeKeys = new Set<string>();
    const pending: Array<{ cacheKey: string; path: string }> = [];

    for (const item of attachments) {
      if (item.kind !== "image" || item.previewUrl || item.source !== "path" || !item.path) continue;
      const cacheKey = `${item.id}:${item.path}`;
      activeKeys.add(cacheKey);
      if (canReadDesktopAttachment && !requestedKeysRef.current.has(cacheKey)) {
        pending.push({ cacheKey, path: item.path });
      }
    }

    activeKeysRef.current = activeKeys;

    for (const key of Array.from(requestedKeysRef.current)) {
      if (!activeKeys.has(key)) requestedKeysRef.current.delete(key);
    }

    setResolvedPathPreviews((prev) => {
      let changed = false;
      const next: Record<string, string> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (activeKeys.has(k)) next[k] = v;
        else changed = true;
      }
      return changed ? next : prev;
    });

    const activeAttachmentIds = new Set(attachments.map((item) => item.id));
    setFailedThumbKeys((prev) => {
      let changed = false;
      const next: Record<string, true> = {};
      for (const k of Object.keys(prev)) {
        const sep = k.indexOf(":");
        const id = sep >= 0 ? k.slice(0, sep) : k;
        if (activeAttachmentIds.has(id)) next[k] = true;
        else changed = true;
      }
      return changed ? next : prev;
    });

    if (!pending.length) return;
    for (const entry of pending) {
      requestedKeysRef.current.add(entry.cacheKey);
      void readAttachmentDataUrl(entry.path)
        .then((dataUrl) => {
          if (!mountedRef.current || !activeKeysRef.current.has(entry.cacheKey)) return;
          if (!isSafeRasterImageDataUrl(dataUrl)) return;
          setResolvedPathPreviews((prev) =>
            prev[entry.cacheKey] === dataUrl ? prev : { ...prev, [entry.cacheKey]: dataUrl },
          );
        })
        .catch(() => {});
    }
  }, [attachments, canReadDesktopAttachment]);

  const previewableImages = useMemo<Array<{ attachment: ComposerAttachment; item: PreviewItem; thumbUrl?: string }>>(() => {
    const out: Array<{ attachment: ComposerAttachment; item: PreviewItem; thumbUrl?: string }> = [];
    for (const att of attachments) {
      if (att.kind !== "image") continue;
      const cacheKey = att.path ? `${att.id}:${att.path}` : "";
      const thumbUrl = att.previewUrl || (cacheKey ? resolvedPathPreviews[cacheKey] : undefined);
      const canPreview = Boolean(thumbUrl || (att.source === "path" && att.path && canReadDesktopAttachment));
      if (!canPreview) continue;
      const resolvedMimeType = dataUrlMimeType(thumbUrl) || att.mimeType;
      out.push({
        attachment: att,
        thumbUrl,
        item: {
          id: `composer:${att.id}`,
          title: att.name,
          fileName: att.name,
          mimeType: resolvedMimeType,
          ownerProfile: resolvedOwnerProfile,
          category: "image",
          source: {
            kind: "composer",
            attachmentId: att.id,
            src: thumbUrl,
            path: att.path,
            file: att.file,
            mimeType: resolvedMimeType,
            size: att.size,
          },
          onRevealPath:
            att.source === "path" && att.path && isSafeLocalRevealPath(att.path) ? att.path : undefined,
        },
      });
    }
    return out;
  }, [attachments, canReadDesktopAttachment, resolvedOwnerProfile, resolvedPathPreviews]);

  // Keep global modal in sync when attachments change or are removed (never ghost-reopen).
  useEffect(() => {
    syncModalItems({
      originKey: trayOriginKey,
      items: previewableImages.map((entry) => entry.item),
      closeIfActiveMissing: true,
    });
  }, [previewableImages, syncModalItems, trayOriginKey]);

  useEffect(() => () => {
    closeModal(trayOriginKey);
  }, [closeModal, trayOriginKey]);

  const handleOpenAttachmentPreview = useCallback(
    (attachmentId: string, triggerEl: HTMLElement) => {
      const idx = previewableImages.findIndex((entry) => entry.attachment.id === attachmentId);
      if (idx < 0) return;
      openModal({
        items: previewableImages.map((entry) => entry.item),
        activeIndex: idx,
        originKey: trayOriginKey,
        returnFocusEl: triggerEl,
      });
    },
    [openModal, previewableImages, trayOriginKey],
  );

  const hasPasted = Boolean(pastedTexts?.length);
  if (!attachments.length && !hasPasted) return null;

  return (
    <div className={s.attachmentTray}>
      {attachments.map((attachment) => {
        const indeterminate = isIndeterminateUpload(attachment);
        const displayName = truncateMiddle(attachment.name, 28);
        const previewEntry = previewableImages.find((entry) => entry.attachment.id === attachment.id);
        return (
          <span
            key={attachment.id}
            className={s.attachmentChip}
            data-kind={attachment.kind}
            data-status={attachment.status}
            title={attachment.error || attachment.path || attachment.name}
          >
            {previewEntry ? (
              <button
                type="button"
                className={a.previewButton}
                onClick={(event) => handleOpenAttachmentPreview(attachment.id, event.currentTarget)}
                aria-label={`预览图片 ${attachment.name}`}
                title={`点击放大预览 ${attachment.name}`}
              >
                {previewEntry.thumbUrl && !failedThumbKeys[`${attachment.id}:${previewEntry.thumbUrl}`] ? (
                  <span className={s.attachmentPreview}>
                    <img
                      src={previewEntry.thumbUrl}
                      alt={attachment.name}
                      onError={() => {
                        const failedKey = `${attachment.id}:${previewEntry.thumbUrl}`;
                        setFailedThumbKeys((prev) => (prev[failedKey] ? prev : { ...prev, [failedKey]: true }));
                      }}
                    />
                  </span>
                ) : (
                  <span className={s.attachmentIcon} aria-hidden="true">▧</span>
                )}
              </button>
            ) : (
              <span
                className={attachment.kind === "directory" ? `${s.attachmentIcon} ${a.directoryIcon}` : s.attachmentIcon}
                aria-hidden="true"
              >
                {attachment.kind === "directory" ? (
                  <DocFolderIcon size={16} aria-hidden="true" />
                ) : attachment.kind === "image" ? "▧" : "▤"}
              </span>
            )}
            <span className={s.attachmentMeta}>
              <span className={s.attachmentName}>{displayName}</span>
              <span className={s.attachmentDetail}>
                {indeterminate || attachment.status === "processing" ? (
                  <span className={a.uploadStatusRow}>
                    <LoadingIndicator size="xs" />
                    <span>{attachmentDetail(attachment)}</span>
                  </span>
                ) : (
                  attachmentDetail(attachment)
                )}
              </span>
              {attachment.status === "uploading" ? (
                indeterminate ? (
                  <span className={a.indeterminateBar} aria-hidden="true" data-indeterminate="true">
                    <span />
                  </span>
                ) : (
                  <span className={s.attachmentProgress} aria-hidden="true">
                    <span
                      style={{
                        transform: `scaleX(${Math.max(0, Math.min(100, attachment.progress ?? 0)) / 100})`,
                      }}
                    />
                  </span>
                )
              ) : null}
            </span>
            <span className={a.pastedActions}>
              {attachment.status === "error" && onRetry ? (
                <button
                  type="button"
                  className={a.retryButton}
                  onClick={() => onRetry(attachment.id)}
                  aria-label={`重试 ${attachment.name}`}
                >
                  ↻ 重试
                </button>
              ) : null}
              <button
                type="button"
                onClick={() => onRemove(attachment.id)}
                disabled={isAttachmentBusy(attachment)}
                aria-label={`移除 ${attachment.name}`}
              >
                ×
              </button>
            </span>
          </span>
        );
      })}

      {pastedTexts?.map((card) => (
        <span
          key={card.id}
          className={a.pastedCard}
          data-kind="pasted-text"
          data-testid="pasted-text-card"
          title={card.preview}
        >
          <span className={a.pastedIcon} aria-hidden="true">▤</span>
          <span className={a.pastedMeta}>
            <span className={a.pastedPreview}>{card.preview}</span>
            <span className={a.pastedStats}>{`${card.lineCount} 行 · ${card.charCount} 字`}</span>
          </span>
          <span className={a.pastedActions}>
            {onExpandPastedText ? (
              <button
                type="button"
                className={a.expandButton}
                onClick={() => onExpandPastedText(card.id)}
                aria-label="展开为正文"
              >
                ✎ 展开为正文
              </button>
            ) : null}
            {onRemovePastedText ? (
              <button
                type="button"
                className={a.removeButton}
                onClick={() => onRemovePastedText(card.id)}
                aria-label="移除粘贴文本"
              >
                ×
              </button>
            ) : null}
          </span>
        </span>
      ))}
    </div>
  );
}

export function VoiceRecordingCapsule({
  status,
  elapsedSeconds,
  waveSamples,
  cancelArmed,
  onCancel,
  onDone,
}: {
  status: ComposerVoiceStatus;
  elapsedSeconds: number;
  waveSamples: readonly number[];
  cancelArmed: boolean;
  onCancel: () => void;
  onDone: () => void;
}) {
  if (status === "idle") return null;
  return (
    <div
      className={a.voiceCapsule}
      role="status"
      aria-live="polite"
      data-status={status}
      data-cancel-armed={cancelArmed ? "true" : undefined}
      data-testid="voice-recording-capsule"
    >
      {status === "recording" ? (
        <button type="button" className={a.voiceCancelBtn} onClick={onCancel} aria-label="取消录音" title="取消录音（Esc）">
          × 取消
        </button>
      ) : (
        <span className={s.voiceActivityIcon} data-status={status}>
          <LoadingIndicator size="xs" />
        </span>
      )}
      <span className={s.voiceActivityText}>
        {cancelArmed ? "松手取消录音" : status === "recording" ? "正在录音" : "正在识别…"}
      </span>
      <span className={a.voiceBars} aria-hidden="true">
        {waveSamples.map((sample, index) => (
          <span key={index} style={{ transform: `scaleY(${(0.2 + Math.min(0.8, sample * 0.95)).toFixed(3)})` }} />
        ))}
      </span>
      <span className={s.voiceActivityTime}>{formatVoiceElapsed(elapsedSeconds)}</span>
      {status === "recording" ? (
        <button type="button" className={a.voiceDoneBtn} onClick={onDone} aria-label="完成录音" title="完成并转写">
          ✓ 完成
        </button>
      ) : null}
    </div>
  );
}

export function PendingRoutePills({
  pendingRoute,
  onCancelPendingRoute,
  retryModelSwitch,
  pendingReasoningEffort,
  onCancelPendingReasoning,
}: {
  pendingRoute?: PendingRouteView | null;
  onCancelPendingRoute?: () => void | Promise<void>;
  retryModelSwitch?: RetryModelSwitchAction;
  pendingReasoningEffort?: ReasoningEffort | "default" | null;
  onCancelPendingReasoning?: () => void | Promise<void>;
}) {
  const routeLabel = pendingRoute
    ? pendingRoute.state === "awaiting_confirm"
      ? `待确认切换为 ${pendingRoute.model}`
      : `下轮将切换为 ${pendingRoute.model}`
    : "";
  const showRetryInterrupt = Boolean(
    pendingRoute && pendingRoute.state !== "awaiting_confirm" && retryModelSwitch,
  );
  const routeTitle = onCancelPendingRoute ? routeLabel : `${routeLabel}（可在模型选择器中改选）`;
  return (
    <>
      {pendingRoute ? (
        <span
          className={a.pendingPill}
          data-testid="composer-pending-route"
          data-retry-action={showRetryInterrupt ? "true" : undefined}
          title={routeTitle}
        >
          <span className={a.pendingPillText}>{routeLabel}</span>
          {showRetryInterrupt && retryModelSwitch ? (
            <Button
              type="button"
              variant="soft"
              tone="accent"
              size="xs"
              disabled={retryModelSwitch.switching}
              className={a.pendingPillAction}
              data-testid="composer-pending-route-interrupt"
              title={`中断当前重试并改用 ${pendingRoute.model}`}
              onClick={() => void retryModelSwitch.onInterruptAndSwitch()}
            >
              {retryModelSwitch.switching ? "正在切换…" : "立即中断切换"}
            </Button>
          ) : null}
          {onCancelPendingRoute ? (
            <button
              type="button"
              className={a.pendingPillClose}
              onClick={() => void onCancelPendingRoute()}
              aria-label="取消下轮模型切换"
              title="取消下轮切换"
            >
              ×
            </button>
          ) : null}
        </span>
      ) : null}
      {pendingReasoningEffort ? (
        <span
          className={a.pendingPill}
          data-testid="composer-pending-reasoning"
          title={
            pendingReasoningEffort === "default"
              ? "下轮思考深度将恢复跟随默认"
              : `下轮思考深度将切换为 ${reasoningEffortShortLabel(pendingReasoningEffort)}`
          }
        >
          <span className={a.pendingPillText}>
            {pendingReasoningEffort === "default"
              ? "下轮思考：跟随默认"
              : `下轮思考：${reasoningEffortShortLabel(pendingReasoningEffort)}`}
          </span>
          {onCancelPendingReasoning ? (
            <button
              type="button"
              className={a.pendingPillClose}
              onClick={() => void onCancelPendingReasoning()}
              aria-label="取消下轮思考深度切换"
              title="取消下轮思考深度"
            >
              ×
            </button>
          ) : null}
        </span>
      ) : null}
    </>
  );
}

export function ComposerRecallHint({ visible }: { visible: boolean }) {
  if (!visible) return null;
  return (
    <div className={a.recallHint} role="status" data-testid="composer-recall-hint">
      回忆历史消息 · Esc 返回草稿
    </div>
  );
}

export interface ClosedModelSwitchFailure {
  selection: ComposerModelSelection;
  asDefault: boolean;
  message: string;
}

export function ComposerModelSwitchErrorBanner({
  failure,
  disabled,
  onRetry,
  onReopenPicker,
  onConfigureProvider,
  onDismiss,
}: {
  failure: ClosedModelSwitchFailure | null;
  disabled?: boolean;
  onRetry: () => void;
  onReopenPicker: () => void;
  onConfigureProvider?: (providerId: string) => void;
  onDismiss: () => void;
}) {
  if (!failure) return null;
  return (
    <div className={a.modelSwitchError} role="alert" data-testid="composer-model-switch-error">
      <span className={a.modelSwitchErrorText}>
        切换模型失败（{failure.selection.model}）：{failure.message}
      </span>
      <span className={a.modelSwitchErrorActions}>
        <button type="button" className={a.retryButton} disabled={disabled} onClick={onRetry}>
          重试
        </button>
        <button type="button" className={a.expandButton} disabled={disabled} onClick={onReopenPicker}>
          重选模型
        </button>
        {failure.selection.provider && onConfigureProvider ? (
          <button
            type="button"
            className={a.expandButton}
            onClick={() => onConfigureProvider(failure.selection.provider!)}
          >
            模型设置
          </button>
        ) : null}
        <button
          type="button"
          className={a.removeButton}
          aria-label="关闭模型切换错误提示"
          onClick={onDismiss}
        >
          ×
        </button>
      </span>
    </div>
  );
}
