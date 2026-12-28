import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ChatCopyIcon,
  CtrlArrowRightIcon,
  DocDownloadIcon,
  DocFileIcon,
  DocImageIcon,
  NavArtifactsIcon,
  NavExternalIcon,
} from "@hermes/icons";
import { saveGroupAttachment } from "@/lib/group-chat/attachments";
import {
  normalizeArtifactLibraryHref,
  type GroupAggregatedAttachment,
  type GroupDeliverableRef,
} from "@/lib/group-chat/artifacts-extract";
import { downloadGroupAttachment } from "@/lib/group-chat/client";
import { groupErrorText } from "@/lib/group-chat/labels";
import { copyTextToClipboard } from "@/lib/workbench-clipboard";
import s from "./group-collab-rail.module.css";

type FilesFilter = "all" | "attachments" | "deliverables";

function formatSize(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

function shortClock(at: number): string {
  const d = new Date(at * 1000);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export interface CollabFilesTabProps {
  roomId: string;
  attachments: readonly GroupAggregatedAttachment[];
  deliverables: readonly GroupDeliverableRef[];
  onJumpToMessage: (seq: number) => void;
}

export function CollabFilesTab({
  roomId,
  attachments,
  deliverables,
  onJumpToMessage,
}: CollabFilesTabProps) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<FilesFilter>("all");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState("");

  const showAttachments = filter === "all" || filter === "attachments";
  const showDeliverables = filter === "all" || filter === "deliverables";
  const hasVisible =
    (showAttachments && attachments.length > 0) ||
    (showDeliverables && deliverables.length > 0);

  const handleDownload = async (item: GroupAggregatedAttachment) => {
    setError("");
    setBusyKey(item.key);
    try {
      const saved = await downloadGroupAttachment({
        roomId,
        eventId: item.eventId,
        attachmentId: item.attachment.attachmentId,
      });
      await saveGroupAttachment(item.attachment.name, saved.data_base64);
    } catch (err) {
      setError(groupErrorText(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleCopyCode = async (item: GroupDeliverableRef) => {
    const text = item.code || item.href || item.title;
    const ok = await copyTextToClipboard(text);
    if (ok) {
      setCopiedKey(item.key);
      window.setTimeout(() => setCopiedKey((curr) => (curr === item.key ? null : curr)), 1500);
    }
  };

  return (
    <>
      <div className={s.filterBar} role="tablist" aria-label="文件筛选">
        {(
          [
            ["all", `全部 (${attachments.length + deliverables.length})`],
            ["attachments", `群聊附件 (${attachments.length})`],
            ["deliverables", `成员产物 (${deliverables.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={s.filterChip}
            data-active={filter === key ? "true" : undefined}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {error ? (
        <div className={s.errorBox} role="alert">
          {error}
        </div>
      ) : null}

      {!hasVisible ? (
        <div className={s.emptyPane} data-testid="collab-files-empty">
          {filter === "attachments"
            ? "群里还没有上传过附件。"
            : filter === "deliverables"
              ? "成员发言中还没有归档产物或产物链接。"
              : "群里上传的文件附件，以及成员发言中产出的归档编号与产物链接，都会自动汇总在这里。"}
        </div>
      ) : (
        <div className={s.fileList} data-testid="collab-files-list">
          {showDeliverables
            ? deliverables.map((item) => (
                <div key={item.key} className={s.fileCard} data-kind="deliverable">
                  <span className={s.fileIcon} aria-hidden="true">
                    <NavArtifactsIcon size={16} />
                  </span>
                  <div className={s.fileInfo}>
                    <span className={s.fileName} title={item.title}>
                      {item.code ? `${item.title} · ${item.code}` : item.title}
                    </span>
                    <span className={s.fileMeta}>
                      {item.authorName} · {item.kindLabel} · {shortClock(item.createdAt)}
                    </span>
                  </div>
                  <div className={s.fileActions}>
                    <button
                      type="button"
                      className={s.iconActionBtn}
                      aria-label={`复制 ${item.code || item.title}`}
                      title={copiedKey === item.key ? "已复制" : "复制编号/名称"}
                      onClick={() => void handleCopyCode(item)}
                    >
                      <ChatCopyIcon size={12} aria-hidden="true" />
                    </button>
                    {item.href ? (
                      <button
                        type="button"
                        className={s.iconActionBtn}
                        aria-label={`打开产物 ${item.title}`}
                        title="前往产物库查看"
                        onClick={() => navigate(normalizeArtifactLibraryHref(item.href!))}
                      >
                        <NavExternalIcon size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={s.iconActionBtn}
                      aria-label={`定位到消息 ${item.title}`}
                      title="定位到原消息"
                      onClick={() => onJumpToMessage(item.seq)}
                    >
                      <CtrlArrowRightIcon size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))
            : null}

          {showAttachments
            ? attachments.map((item) => (
                <div key={item.key} className={s.fileCard} data-kind="attachment">
                  <span className={s.fileIcon} aria-hidden="true">
                    {item.attachment.kind === "image" ? (
                      <DocImageIcon size={16} />
                    ) : (
                      <DocFileIcon size={16} />
                    )}
                  </span>
                  <div className={s.fileInfo}>
                    <span className={s.fileName} title={item.attachment.name}>
                      {item.attachment.name}
                    </span>
                    <span className={s.fileMeta}>
                      {item.senderName} · {formatSize(item.attachment.size)} ·{" "}
                      {shortClock(item.createdAt)}
                    </span>
                  </div>
                  <div className={s.fileActions}>
                    <button
                      type="button"
                      className={s.iconActionBtn}
                      aria-label={`下载 ${item.attachment.name}`}
                      title="下载附件"
                      disabled={busyKey === item.key}
                      onClick={() => void handleDownload(item)}
                    >
                      <DocDownloadIcon size={12} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={s.iconActionBtn}
                      aria-label={`定位到消息 ${item.attachment.name}`}
                      title="定位到原消息"
                      onClick={() => onJumpToMessage(item.seq)}
                    >
                      <CtrlArrowRightIcon size={12} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ))
            : null}
        </div>
      )}
    </>
  );
}
