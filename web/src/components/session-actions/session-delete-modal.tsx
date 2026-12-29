import { Dialog } from "@hermes/shared-ui";
import type { SessionSummary } from "@hermes/protocol";
import { scopedSessionKey } from "@/lib/session-key";
import { sessionDisplayTitle } from "@/lib/session-title";
import s from "./session-actions.module.css";

const DELETE_ERROR_ID = "session-delete-error";

export interface SessionDeleteModalProps {
  sessions: SessionSummary[];
  deleting: boolean;
  /** 上一次删除的失败原因；有值时对话框不关，列表只剩失败的对话，按钮变成“重试”。 */
  error?: string | null;
  onClose: () => void;
  onConfirm: () => void;
}

/**
 * Confirmation dialog for (bulk) session deletion. Supports a single session or
 * many; shows a capped preview list. Shared by history + workbench sidebar.
 */
export function SessionDeleteModal({
  sessions,
  deleting,
  error,
  onClose,
  onConfirm,
}: SessionDeleteModalProps) {
  const count = sessions.length;
  const preview = sessions.slice(0, 5);
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open && !deleting) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.modalBackdrop} />
        <Dialog.Content
          className={s.confirmModal}
          onEscapeKeyDown={(event) => {
            if (deleting) event.preventDefault();
          }}
        >
          <Dialog.Title asChild>
            <h2>{count === 1 ? "删除对话" : "删除多个对话"}</h2>
          </Dialog.Title>
          <Dialog.Description className={s.confirmText}>
            将删除 {count} 个对话，删除后无法恢复。
          </Dialog.Description>
          <div className={s.confirmList}>
            {preview.map((session) => {
              const owner = session.profile?.trim();
              return (
                <div
                  key={scopedSessionKey({ id: session.id, profile: owner })}
                  className={s.confirmListItem}
                >
                  <span className={s.confirmListTitle}>{sessionDisplayTitle(session)}</span>
                  {owner ? (
                    <span className={s.confirmListProfile} title={`所属档案：${owner}`}>
                      {owner}
                    </span>
                  ) : null}
                </div>
              );
            })}
            {count > preview.length ? (
              <div className={s.confirmListMore}>另有 {count - preview.length} 个对话</div>
            ) : null}
          </div>
          {error ? (
            <div id={DELETE_ERROR_ID} role="alert" className={s.confirmError}>
              {error}
            </div>
          ) : null}
          <div className={s.confirmActions}>
            <button type="button" className={s.confirmCancel} onClick={onClose} disabled={deleting}>
              取消
            </button>
            <button type="button" className={s.confirmDanger} onClick={onConfirm} disabled={deleting}>
              {deleting ? "删除中…" : error ? "重试删除" : "确认删除"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
