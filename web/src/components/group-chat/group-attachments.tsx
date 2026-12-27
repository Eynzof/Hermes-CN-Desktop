import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { DocDownloadIcon, DocMarkdownIcon } from "@hermes/icons";
import { downloadGroupAttachment } from "@/lib/group-chat/client";
import { base64ToBytes, saveGroupAttachment, type GroupMessageAttachment } from "@/lib/group-chat/attachments";
import { groupErrorText } from "@/lib/group-chat/labels";
import s from "./group-timeline.module.css";

function formatSize(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

/** 附件内容（base64）按消息和附件缓存：同一条消息的图片翻回来不再下载。 */
function useAttachmentContent(roomId: string, eventId: string, attachment: GroupMessageAttachment, enabled: boolean) {
  return useQuery({
    queryKey: ["group-attachment", roomId, eventId, attachment.attachmentId],
    queryFn: async () => {
      const saved = await downloadGroupAttachment({ roomId, eventId, attachmentId: attachment.attachmentId });
      return { base64: saved.data_base64, mime: saved.mime || attachment.mime || "application/octet-stream" };
    },
    enabled,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: 1,
  });
}

/** 图片用 Blob URL 显示（大图的 data URL 在 Chromium 里不稳），卸载时释放。 */
function useBlobUrl(content: { base64: string; mime: string } | undefined): string | undefined {
  const url = useMemo(
    () => (content ? URL.createObjectURL(new Blob([base64ToBytes(content.base64) as BlobPart], { type: content.mime })) : undefined),
    [content],
  );
  useEffect(() => () => {
    if (url) URL.revokeObjectURL(url);
  }, [url]);
  return url;
}

function GroupImageAttachment({ roomId, eventId, attachment }: { roomId: string; eventId: string; attachment: GroupMessageAttachment }) {
  const image = useAttachmentContent(roomId, eventId, attachment, true);
  const url = useBlobUrl(image.data);
  if (url) {
    return (
      <span className={s.attachmentImage} title={attachment.name}>
        <img src={url} alt={attachment.name} />
      </span>
    );
  }
  return (
    <span className={s.attachmentFile} data-kind="image" title={attachment.name}>
      <DocMarkdownIcon aria-hidden="true" />
      <span className={s.attachmentName}>{attachment.name}</span>
      <span className={s.attachmentSize}>{image.isError ? "图片没能加载" : "加载中…"}</span>
    </span>
  );
}

function GroupFileAttachment({ roomId, eventId, attachment }: { roomId: string; eventId: string; attachment: GroupMessageAttachment }) {
  const [wanted, setWanted] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const file = useAttachmentContent(roomId, eventId, attachment, wanted);
  const save = async () => {
    setError("");
    setWanted(true);
    setSaving(true);
    try {
      const content = file.data ?? (await file.refetch({ throwOnError: true })).data;
      if (content) await saveGroupAttachment(attachment.name, content.base64);
    } catch (cause) {
      setError(groupErrorText(cause));
    } finally {
      setSaving(false);
    }
  };
  return (
    <span className={s.attachmentFile} data-kind={attachment.kind} title={error || attachment.name}>
      <DocMarkdownIcon aria-hidden="true" />
      <span className={s.attachmentName}>{attachment.name}</span>
      <span className={s.attachmentSize}>{error ? "没能下载" : formatSize(attachment.size)}</span>
      <button
        type="button"
        className={s.attachmentSave}
        aria-label={`下载 ${attachment.name}`}
        title="下载"
        disabled={saving}
        onClick={() => void save()}
      >
        <DocDownloadIcon aria-hidden="true" />
      </button>
    </span>
  );
}

/** 用户消息里带的图片和文件：图片直接显示，文件显示名字和大小、可以下载。 */
export function GroupMessageAttachments({
  roomId,
  eventId,
  attachments,
}: {
  roomId?: string;
  eventId: string;
  attachments: readonly GroupMessageAttachment[];
}) {
  if (!attachments.length) return null;
  return (
    <div className={s.attachments} data-testid="group-message-attachments">
      {attachments.map((attachment) =>
        !roomId ? (
          <span key={attachment.attachmentId} className={s.attachmentFile} data-kind={attachment.kind}>
            <DocMarkdownIcon aria-hidden="true" />
            <span className={s.attachmentName}>{attachment.name}</span>
          </span>
        ) : attachment.kind === "image" ? (
          <GroupImageAttachment key={attachment.attachmentId} roomId={roomId} eventId={eventId} attachment={attachment} />
        ) : (
          <GroupFileAttachment key={attachment.attachmentId} roomId={roomId} eventId={eventId} attachment={attachment} />
        ),
      )}
    </div>
  );
}
