import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { useSetAtom } from "jotai";
import { CtrlCheckIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { isSafeRasterImageDataUrl, openPreviewModalAtom } from "@/features/preview";
import { previewPanelStorageKey } from "@/hooks/use-session-preview-panel";
import { isImagePath } from "@/lib/composer-prompt";
import {
  isExecutableLocalPath,
  isHomeRelativePath,
  isSafeLocalOpenDefaultPath,
  isSafeLocalRevealPath,
} from "@/lib/markdown-local-path";
import { runtime } from "@/lib/runtime";
import { launchProfile } from "@/lib/session-profile";
import { truncateMiddle } from "@/lib/truncate-middle";
import { writeUiValue } from "@/lib/ui-store";
import { formatUserClampToggleLabel, shouldClampUserText } from "@/lib/user-bubble-clamp";
import type { UserMessageAttachment } from "@/lib/user-attachments";
import { EMPTY_PREVIEW_RAIL_SELECTION, previewRailSelectionMapAtom } from "@/stores/preview-rail";
import {
  formatSentAttachmentSubtitle,
  renderAttachmentSemanticIcon,
  resolveAttachmentVisualMeta,
} from "../attachment-visuals";
import type { ChatImageItem } from "../chat-types";
import { MessageImage } from "../message-image";
import { MessageText } from "../message-text";
import b from "./message-bubble.module.css";
import u from "./user-message-attachments.module.css";

interface UserMessageAttachmentsProps {
  images?: readonly ChatImageItem[];
  attachments?: readonly UserMessageAttachment[];
  sessionId?: string;
  profile?: string;
  compact?: boolean;
}

type CardFeedback = { tone: "ok" | "error"; label: string } | null;

async function copyTextSafe(value: string): Promise<boolean> {
  try {
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) return false;
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

const URI_SCHEME_RE = /^[a-z][a-z0-9+.-]+:/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function isSafeAttachmentPath(value: string | undefined): value is string {
  if (!value) return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed !== value) return false;
  if (CONTROL_CHAR_RE.test(trimmed)) return false;
  if (trimmed.startsWith("//") || trimmed.startsWith("\\\\")) return false;
  if (URI_SCHEME_RE.test(trimmed) || trimmed.includes("://")) return false;
  if (trimmed.split(/[\\/]/).some((segment) => segment === "..")) return false;
  return true;
}

function isAbsoluteFilePath(value: string | undefined): value is string {
  if (!isSafeAttachmentPath(value)) return false;
  return /^(?:\/(?!\/)|[A-Za-z]:[\\/])/.test(value);
}

function SentAttachmentCard({
  attachment,
  sessionId,
  profile,
}: {
  attachment: UserMessageAttachment;
  sessionId?: string;
  profile?: string;
}) {
  const openModal = useSetAtom(openPreviewModalAtom);
  const setSelectionMap = useSetAtom(previewRailSelectionMapAtom);
  const [feedback, setFeedback] = useState<CardFeedback>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => () => {
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
  }, []);

  const flash = useCallback((next: CardFeedback) => {
    setFeedback(next);
    if (typeof window === "undefined") return;
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setFeedback(null), 1800);
  }, []);

  const { tone } = resolveAttachmentVisualMeta(attachment.kind, attachment.name);
  const displayName = truncateMiddle(attachment.name, 26);
  const subtitle = formatSentAttachmentSubtitle(attachment);
  const path = attachment.path?.trim();
  const isSafeDataImage =
    Boolean(path) &&
    (attachment.kind === "image" || isImagePath(path!)) &&
    isSafeRasterImageDataUrl(path!);
  const isSafePath = isSafeAttachmentPath(path);
  const interactive = Boolean(path && (isSafeDataImage || isSafePath));

  const canRevealLocal =
    Boolean(path) &&
    !runtime.isRemote() &&
    !runtime.isGatewayWebapp() &&
    isSafeLocalRevealPath(path!) &&
    typeof window !== "undefined" &&
    typeof window.hermesDesktop?.revealInFileManager === "function";

  const canOpenWorkspaceFile =
    Boolean(path) &&
    !runtime.isRemote() &&
    !runtime.isGatewayWebapp() &&
    !isHomeRelativePath(path!) &&
    !isExecutableLocalPath(path!) &&
    isSafeLocalOpenDefaultPath(path!) &&
    typeof window !== "undefined" &&
    typeof window.hermesDesktop?.openWorkspacePath === "function";

  const handleClick = useCallback(async () => {
    if (!path || !interactive) return;
    const resolvedProfile = profile?.trim() || launchProfile();

    if (attachment.kind === "directory") {
      if (canRevealLocal) {
        try {
          await window.hermesDesktop?.revealInFileManager?.(path);
          flash({ tone: "ok", label: "已在文件夹中显示" });
          return;
        } catch {
          // Fall back to copying the path below.
        }
      }
      const copied = await copyTextSafe(path);
      flash(copied ? { tone: "ok", label: "已复制路径" } : { tone: "error", label: "无法打开目录" });
      return;
    }

    if (attachment.kind === "image" || isImagePath(path)) {
      if (isSafeDataImage) {
        openModal({
          items: [
            {
              id: `sent-att:${path}`,
              title: attachment.name,
              fileName: attachment.name,
              ownerProfile: resolvedProfile,
              category: "image",
              source: {
                kind: "media",
                src: path,
                alt: attachment.name,
              },
            },
          ],
          activeIndex: 0,
          originKey: `sent-att:${path}`,
        });
        return;
      }
      if (sessionId && isAbsoluteFilePath(path)) {
        setSelectionMap((map) => ({
          ...map,
          [sessionId]: {
            ...(map[sessionId] ?? EMPTY_PREVIEW_RAIL_SELECTION),
            filePath: path,
          },
        }));
        writeUiValue(previewPanelStorageKey(resolvedProfile, sessionId), "files");
        flash({ tone: "ok", label: "已在右侧打开" });
        return;
      }
      if (
        isAbsoluteFilePath(path) &&
        typeof window !== "undefined" &&
        typeof window.hermesDesktop?.readAttachmentDataUrl === "function"
      ) {
        openModal({
          items: [
            {
              id: `sent-att:${path}`,
              title: attachment.name,
              fileName: attachment.name,
              ownerProfile: resolvedProfile,
              category: "image",
              source: {
                kind: "composer",
                attachmentId: `sent-att:${path}`,
                path,
              },
              onRevealPath: isSafeLocalRevealPath(path) ? path : undefined,
            },
          ],
          activeIndex: 0,
          originKey: `sent-att:${path}`,
        });
        return;
      }
    }

    if (sessionId && isAbsoluteFilePath(path)) {
      setSelectionMap((map) => ({
        ...map,
        [sessionId]: {
          ...(map[sessionId] ?? EMPTY_PREVIEW_RAIL_SELECTION),
          filePath: path,
        },
      }));
      writeUiValue(previewPanelStorageKey(resolvedProfile, sessionId), "files");
      flash({ tone: "ok", label: "已在右侧打开" });
      return;
    }

    if (canOpenWorkspaceFile) {
      try {
        const res = await window.hermesDesktop?.openWorkspacePath?.({ path });
        if (res && res.ok === false) throw new Error(res.body || "open failed");
        flash({ tone: "ok", label: "已打开" });
        return;
      } catch {
        // Fall back to reveal or copy below.
      }
    }

    if (canRevealLocal) {
      try {
        await window.hermesDesktop?.revealInFileManager?.(path);
        flash({ tone: "ok", label: "已在文件夹中显示" });
        return;
      } catch {
        // Fall back to copy below.
      }
    }

    const copied = await copyTextSafe(path);
    flash(copied ? { tone: "ok", label: "已复制路径" } : { tone: "error", label: "无法打开文件" });
  }, [
    attachment.kind,
    attachment.name,
    canOpenWorkspaceFile,
    canRevealLocal,
    flash,
    interactive,
    isSafeDataImage,
    openModal,
    path,
    profile,
    sessionId,
    setSelectionMap,
  ]);

  const titleHint = interactive && path
    ? attachment.kind === "directory"
      ? `${path}（点击定位文件夹）`
      : sessionId && isAbsoluteFilePath(path)
        ? `${path}（点击在预览栏查看）`
        : `${path}（点击查看或复制路径）`
    : attachment.name;

  const content = (
    <>
      <span className={u.iconWell} data-tone={tone} aria-hidden="true">
        {renderAttachmentSemanticIcon(attachment.kind, attachment.name, 16)}
      </span>
      <span className={u.meta}>
        <span className={u.name}>{displayName}</span>
        <span className={u.subtitle} data-feedback-tone={feedback?.tone}>
          {feedback ? (
            <span className={u.feedbackRow} role="status">
              {feedback.tone === "ok" ? <CtrlCheckIcon size={12} aria-hidden="true" /> : null}
              <span>{feedback.label}</span>
            </span>
          ) : (
            subtitle
          )}
        </span>
      </span>
    </>
  );

  if (!interactive) {
    return (
      <div
        className={u.cardStatic}
        data-part="user-attachment-card"
        data-kind={attachment.kind}
        title={titleHint}
      >
        {content}
      </div>
    );
  }

  const kindLabel =
    attachment.kind === "directory"
      ? "文件夹"
      : attachment.kind === "image"
        ? "图片"
        : "文件";

  return (
    <Button
      type="button"
      variant="plain"
      className={u.card}
      data-part="user-attachment-card"
      data-kind={attachment.kind}
      title={titleHint}
      aria-label={`${kindLabel}附件：${attachment.name}`}
      onClick={() => void handleClick()}
    >
      {content}
    </Button>
  );
}

export function UserMessageAttachments({
  images,
  attachments,
  sessionId,
  profile,
  compact = false,
}: UserMessageAttachmentsProps) {
  const hasImages = Boolean(images?.length);
  const hasAttachments = Boolean(attachments?.length);
  if (!hasImages && !hasAttachments) return null;

  return (
    <div
      className={compact ? `${u.stack} ${u.stackCompact}` : u.stack}
      data-testid="user-message-attachments"
    >
      {hasImages ? (
        <div className={u.imageGrid} data-part="user-attachment-images">
          {images!.map((image, index) => (
            <span
              key={`${image.url ?? image.name ?? image.alt ?? "image"}-${index}`}
              className={u.imageCell}
            >
              <MessageImage image={image} />
            </span>
          ))}
        </div>
      ) : null}
      {hasAttachments ? (
        <div className={u.fileGrid} data-part="user-attachment-files">
          {attachments!.map((att, index) => (
            <SentAttachmentCard
              key={`${att.kind}:${att.path ?? att.name}:${index}`}
              attachment={att}
              sessionId={sessionId}
              profile={profile}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function UserProseBody({
  text,
  streaming,
  editing,
  bubbleElRef,
}: {
  text: string;
  streaming: boolean;
  editing: boolean;
  bubbleElRef: RefObject<HTMLDivElement | null>;
}) {
  const [expanded, setExpanded] = useState(false);
  const shouldClamp = !editing && shouldClampUserText(text);
  const collapsed = shouldClamp && !expanded;

  if (!shouldClamp) {
    return <MessageText text={text} streaming={streaming} />;
  }

  return (
    <>
      <div
        className={collapsed ? b.userBubbleClamped : undefined}
        data-clamped={collapsed ? "true" : undefined}
      >
        <MessageText text={text} streaming={streaming} />
      </div>
      <Button
        type="button"
        variant="plain"
        className={b.userClampToggle}
        data-testid="user-bubble-clamp-toggle"
        aria-expanded={expanded}
        onMouseDown={(event) => event.stopPropagation()}
        onDoubleClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onClick={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setExpanded((open) => {
            if (open) {
              try {
                bubbleElRef.current?.scrollIntoView?.({ block: "nearest" });
              } catch {}
            }
            return !open;
          });
        }}
      >
        {formatUserClampToggleLabel(text, expanded)}
      </Button>
    </>
  );
}
