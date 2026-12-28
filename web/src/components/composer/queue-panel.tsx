import { useState } from "react";
import {
  ChatAttachIcon,
  ChatDeleteIcon,
  ChatEditIcon,
  ChatSendIcon,
  CtrlChevronDownIcon,
  SysClockIcon,
} from "@hermes/icons";
import { canSteerQueuedEntry, type QueuedPromptEntry } from "@/stores/composer-queue";
import s from "./queue-panel.module.css";

interface QueuePanelProps {
  entries: QueuedPromptEntry[];
  busy: boolean;
  editingId: string | null;
  /** 正在「立即发送」的那一条（等 Core 回执期间禁用按钮）。 */
  sendingId?: string | null;
  /** 上一次「立即发送」没能送达时的说明，显示在列表下方。 */
  notice?: string;
  /** 出队发送失败时的显式报错（替代吞错的 console.error）。 */
  errorNotice?: string;
  /** 外部路由变更或待确认导致自动出队暂停时的确认条。 */
  routeDriftHold?: {
    currentModel: string;
    queuedModel?: string;
    awaitingConfirm?: boolean;
    onContinueWithCurrentRoute: () => void;
  } | null;
  onSendNow: (id: string) => void;
  onEdit: (entry: QueuedPromptEntry) => void;
  onDelete: (id: string) => void;
}

function previewText(entry: QueuedPromptEntry): string {
  const text = entry.text.trim();
  if (text) return text;
  return entry.attachments.length > 0 ? "仅附件" : "空消息";
}

/** Compact list of prompts queued while the agent is busy. */
function sendNowTitle(entry: QueuedPromptEntry, busy: boolean): string {
  if (!busy) return "立即发送";
  if (canSteerQueuedEntry(entry)) return "立即发送：不用等这次回复结束，Hermes 会马上看到这条消息";
  return entry.attachments.length > 0
    ? "带附件的消息要等这次回复结束后发送"
    : "指令要等这次回复结束后发送";
}

export function QueuePanel({
  entries,
  busy,
  editingId,
  sendingId = null,
  notice,
  errorNotice,
  routeDriftHold,
  onSendNow,
  onEdit,
  onDelete,
}: QueuePanelProps) {
  const [collapsed, setCollapsed] = useState(false);
  if (entries.length === 0) return null;

  return (
    <div className={s.panel} data-part="queue-panel">
      <button
        type="button"
        className={s.head}
        onClick={() => setCollapsed((value) => !value)}
        aria-expanded={!collapsed}
      >
        <SysClockIcon aria-hidden="true" />
        <span className={s.headLabel}>已排队 {entries.length} 条</span>
        <CtrlChevronDownIcon className={s.chevron} data-collapsed={collapsed || undefined} aria-hidden="true" />
      </button>
      {!collapsed ? (
        <ul className={s.list}>
          {entries.map((entry) => (
            <li key={entry.id} className={s.row} data-editing={entry.id === editingId || undefined}>
              <span className={s.preview} title={entry.text}>
                {previewText(entry)}
              </span>
              {entry.attachments.length > 0 ? (
                <span className={s.badge}>
                  <ChatAttachIcon aria-hidden="true" />
                  {entry.attachments.length}
                </span>
              ) : null}
              <span className={s.rowActions}>
                <button
                  type="button"
                  className={s.action}
                  onClick={() => onEdit(entry)}
                  title="编辑"
                  aria-label="编辑这条排队消息"
                >
                  <ChatEditIcon aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className={s.sendNow}
                  onClick={() => onSendNow(entry.id)}
                  disabled={Boolean(routeDriftHold) || sendingId !== null || (busy && !canSteerQueuedEntry(entry))}
                  title={routeDriftHold ? "会话模型已变化或未绑定，请先确认下方模型提示" : sendNowTitle(entry, busy)}
                  aria-label="立即发送这条排队消息"
                >
                  <ChatSendIcon aria-hidden="true" />
                  <span>{entry.id === sendingId ? "发送中…" : "立即发送"}</span>
                </button>
                <button
                  type="button"
                  className={s.action}
                  data-danger="true"
                  onClick={() => onDelete(entry.id)}
                  title="删除"
                  aria-label="删除这条排队消息"
                >
                  <ChatDeleteIcon aria-hidden="true" />
                </button>
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      {routeDriftHold ? (
        <div className={s.driftBanner} role="alert" data-testid="queue-route-drift-banner">
          {routeDriftHold.awaitingConfirm ? (
            <span>当前会话模型路由待确认，已暂停排队发送，请先完成确认。</span>
          ) : (
            <>
              <span>
                会话模型已由外部变更为 {routeDriftHold.currentModel}
                {routeDriftHold.queuedModel ? `（入队时为 ${routeDriftHold.queuedModel}）` : ""}，已暂停自动发送。
              </span>
              <button
                type="button"
                className={s.driftAction}
                onClick={routeDriftHold.onContinueWithCurrentRoute}
              >
                改用 {routeDriftHold.currentModel} 继续发送
              </button>
            </>
          )}
        </div>
      ) : null}
      {errorNotice ? (
        <div className={s.errorNotice} role="alert" data-testid="queue-drain-error">
          {errorNotice}
        </div>
      ) : null}
      {notice ? <div className={s.notice} role="status">{notice}</div> : null}
    </div>
  );
}
