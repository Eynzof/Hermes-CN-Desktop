import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Download, FileText } from "lucide-react";
import { downloadGroupAttachment } from "@/lib/group-chat/client";
import type { GroupMessageAttachment } from "@/lib/group-chat/attachments";
import { groupErrorText } from "@/lib/group-chat/labels";
import s from "./group-timeline.module.css";

function formatSize(size: number): string {
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  if (size >= 1024) return `${Math.round(size / 1024)} KB`;
  return `${size} B`;
}

/** 附件内容按 data URL 缓存：同一条消息的图片翻回来不再下载。 */
function useAttachmentDataUrl(roomId: string, eventId: string, attachment: GroupMessageAttachment, enabled: boolean) {
  return useQuery({
    queryKey: ["group-attachment", roomId, eventId, attachment.attachmentId],
    queryFn: async () => {
      const saved = await downloadGroupAttachment({ roomId, eventId, attachmentId: attachment.attachmentId });
      return `data:${saved.mime || attachment.mime || "application/octet-stream"};base64,${saved.data_base64}`;
    },
    enabled,
    staleTime: Infinity,
    gcTime: 10 * 60_000,
    retry: 1,
  });
}

function GroupImageAttachment({ roomId, eventId, attachment }: { roomId: string; eventId: string; attachment: GroupMessageAttachment }) {
  const image = useAttachmentDataUrl(roomId, eventId, attachment, true);
  if (image.data) {
    return (
      <span className={s.attachmentImage} title={attachment.name}>
        <img src={image.data} alt={attachment.name} />
      </span>
    );
  }
  return (
    <span className={s.attachmentFile} data-kind="image" title={attachment.name}>
      <FileText aria-hidden="true" />
      <span className={s.attachmentName}>{attachment.name}</span>
      <span className={s.attachmentSize}>{image.isError ? "图片没能加载" : "加载中…"}</span>
    </span>
  );
}

function GroupFileAttachment({ roomId, eventId, attachment }: { roomId: string; eventId: string; attachment: GroupMessageAttachment }) {
  const [wanted, setWanted] = useState(false);
  const [error, setError] = useState("");
  const file = useAttachmentDataUrl(roomId, eventId, attachment, wanted);
  const save = async () => {
    setError("");
    setWanted(true);
    try {
      const dataUrl = file.data ?? (await file.refetch({ throwOnError: true })).data;
      if (!dataUrl) return;
      const anchor = document.createElement("a");
      anchor.href = dataUrl;
      anchor.download = attachment.name;
      anchor.click();
    } catch (cause) {
      setError(groupErrorText(cause));
    }
  };
  return (
    <span className={s.attachmentFile} data-kind={attachment.kind} title={error || attachment.name}>
      <FileText aria-hidden="true" />
      <span className={s.attachmentName}>{attachment.name}</span>
      <span className={s.attachmentSize}>{error ? "没能下载" : formatSize(attachment.size)}</span>
      <button
        type="button"
        className={s.attachmentSave}
        aria-label={`下载 ${attachment.name}`}
        title="下载"
        disabled={file.isFetching}
        onClick={() => void save()}
      >
        <Download aria-hidden="true" />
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
            <FileText aria-hidden="true" />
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
