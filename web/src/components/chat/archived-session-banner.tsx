import { ChatArchiveIcon, ChatUnarchiveIcon } from "@hermes/icons";
import { Alert, Button } from "@hermes/shared-ui";
import s from "./archived-session-banner.module.css";

export interface ArchivedSessionBannerProps {
  /** Whether the current session is archived; renders nothing when false. */
  archived?: boolean;
  /** True while an unarchive request is in flight. */
  restoring?: boolean;
  /** Optional error text if restoring failed. */
  error?: string | null;
  /** Invoked when the user clicks "恢复到对话列表". */
  onRestore: () => void | Promise<void>;
}

/**
 * Contextual banner for archived conversations (ready for 1-line mount in `detail.tsx`).
 * Informs the user that replying auto-restores the conversation and offers a one-click restore button.
 */
export function ArchivedSessionBanner({
  archived = true,
  restoring = false,
  error,
  onRestore,
}: ArchivedSessionBannerProps) {
  if (!archived) return null;

  return (
    <Alert
      tone="neutral"
      size="sm"
      layout="inline"
      role="status"
      aria-live="polite"
      icon={<ChatArchiveIcon size={16} aria-hidden="true" />}
      className={s.banner}
      data-testid="archived-session-banner"
      actions={
        <Button
          variant="outline"
          size="sm"
          data-testid="archived-session-restore-btn"
          loading={restoring}
          leadingIcon={<ChatUnarchiveIcon size={12} aria-hidden="true" />}
          onClick={() => {
            void onRestore();
          }}
        >
          {restoring ? "恢复中…" : "恢复到对话列表"}
        </Button>
      }
    >
      <div className={s.textStack}>
        <span className={s.message}>当前为已归档对话，发送消息将自动恢复</span>
        {error ? (
          <span className={s.error} role="alert" data-testid="archived-session-banner-error">
            {error}
          </span>
        ) : null}
      </div>
    </Alert>
  );
}
