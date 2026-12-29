import { useEffect, useRef, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { ChatAttachIcon, DocUploadIcon } from "@hermes/icons";
import { Button } from "@hermes/shared-ui";
import { isRemoteConnection } from "@/lib/transport";
import { estimateTask, KANBAN_ATTACHMENT_MAX_BYTES } from "@/lib/kanban/api";
import { compactNumber, errText } from "@/lib/kanban/format";
import { K } from "@/lib/kanban/text";
import { kanbanNotify } from "@/lib/kanban/toast";
import type { KanbanAttachment, TaskEstimate } from "@/lib/kanban/types";
import { Section } from "./primitives";
import s from "./kanban.module.css";

/**
 * 附件：上传到内核；本机内核时点文件名在 Finder / 资源管理器里选中它。不直接用系统
 * 程序打开：附件可能是智能体上传的可执行文件（.exe / .cmd / .command …）。
 */
export function AttachmentsSection({
  attachments,
  onUpload,
  pending,
}: {
  attachments: KanbanAttachment[];
  onUpload: (file: File) => void;
  pending: boolean;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const canOpen = !isRemoteConnection() && typeof window.hermesDesktop?.revealKanbanAttachment === "function";
  return (
    <Section
      label={K.attachments(attachments.length)}
      action={
        <>
          <input
            hidden
            type="file"
            ref={fileRef}
            aria-label={K.uploadAttachment}
            data-testid="kanban-attachment-input"
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              if (file.size > KANBAN_ATTACHMENT_MAX_BYTES) {
                kanbanNotify({
                  kind: "warning",
                  message: K.attachmentTooLarge(file.name, KANBAN_ATTACHMENT_MAX_BYTES / (1024 * 1024)),
                });
                return;
              }
              onUpload(file);
            }}
          />
          <button
            type="button"
            className={s.iconButton}
            aria-label={K.uploadAttachment}
            title={K.uploadAttachment}
            disabled={pending}
            onClick={() => fileRef.current?.click()}
          >
            <DocUploadIcon size={12} />
          </button>
        </>
      }
    >
      {attachments.length > 0 ? (
        <ul className={s.attachmentList}>
          {attachments.map((attachment) => {
            const path = attachment.stored_path?.trim();
            return (
              <li key={attachment.id}>
                <button
                  type="button"
                  className={s.linkButton}
                  title={canOpen ? K.revealAttachment(attachment.filename) : attachment.filename}
                  disabled={!canOpen || !path}
                  onClick={() => {
                    if (path) {
                      void window.hermesDesktop?.revealKanbanAttachment?.({ path }).catch((err) =>
                        kanbanNotify({ kind: "error", message: errText(err) }),
                      );
                    }
                  }}
                >
                  <ChatAttachIcon size={12} aria-hidden="true" />
                  <span className={s.truncate}>{attachment.filename}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className={s.muted}>{K.noAttachments}</p>
      )}
    </Section>
  );
}

/** 用辅助模型粗估 token 数和复杂度（从不估钱）。会调模型，所以要点了才发。 */
export function EstimateSection({
  boardSlug,
  id,
  onEstimate,
}: {
  boardSlug?: string;
  id: string;
  onEstimate?: () => Promise<TaskEstimate>;
}) {
  const [result, setResult] = useState<null | TaskEstimate>(null);
  const est = useMutation({
    mutationFn: () => (onEstimate ? onEstimate() : estimateTask(id, boardSlug)),
    onError: (err) => kanbanNotify({ kind: "error", message: errText(err) }),
    onSuccess: (r) => {
      if (r.ok) setResult(r);
      else kanbanNotify({ kind: "warning", message: r.reason || K.couldNotEstimate });
    },
  });
  useEffect(() => setResult(null), [boardSlug, id]);
  return (
    <Section label={K.estimate}>
      {result?.ok ? (
        <div className={s.stack}>
          <div className={s.row}>
            <span className={s.strongNumber}>
              ~{compactNumber(result.est_tokens)} {K.tokUnit}
            </span>
            {result.complexity ? <span className={s.muted}>· {K.complexity[result.complexity] ?? result.complexity}</span> : null}
            <Button size="xs" variant="ghost" loading={est.isPending} onClick={() => est.mutate()}>
              {K.reEstimate}
            </Button>
          </div>
          {result.rationale ? <p className={s.hint}>{result.rationale}</p> : null}
        </div>
      ) : (
        <div className={s.row}>
          <Button size="xs" variant="outline" loading={est.isPending} disabled={est.isPending} onClick={() => est.mutate()}>
            {est.isPending ? K.estimating : K.estimateEffort}
          </Button>
          <span className={s.hint} title={K.estimateTipLong}>
            {K.makesModelCall}
          </span>
        </div>
      )}
    </Section>
  );
}
