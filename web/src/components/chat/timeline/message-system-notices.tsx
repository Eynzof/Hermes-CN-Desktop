import { useState } from "react";
import { ImResetIcon, NavExternalIcon } from "@hermes/icons";
import { presentError } from "@/lib/error-presentation";
import { openExternalUrl } from "@/lib/external-links";
import { SmoothCollapse } from "../tool-trace";
import s from "../message-timeline.module.css";
import b from "./message-bubble.module.css";

export function CompressedSummaryNotice({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={s.systemNoticeTitle}>历史上下文已压缩摘要</div>
      {text ? (
        <>
          <SmoothCollapse open={open}>
            <div className={`${s.systemNoticeText} ${b.noticeExtraText}`}>{text}</div>
          </SmoothCollapse>
          <button
            type="button"
            className={s.systemNoticeToggle}
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? "收起摘要" : "查看压缩摘要"}
          </button>
        </>
      ) : null}
    </>
  );
}

export function ErrorNotice({ text, onRetry }: { text: string; onRetry?: () => void }) {
  const shown = presentError(text);
  const showRetry = Boolean(onRetry && shown.retryable);
  const showActions = showRetry || Boolean(shown.action);
  return (
    <>
      <div className={s.systemNoticeTitle}>{shown.title}</div>
      <div className={s.systemNoticeText}>{shown.hint}</div>
      {shown.detail && shown.detail !== shown.title ? (
        <details className={s.errorDetail}>
          <summary>详情</summary>
          <pre>{shown.detail}</pre>
        </details>
      ) : null}
      {showActions ? (
        <div className={s.errorActions}>
          {shown.action ? (
            <button
              type="button"
              onClick={() => void openExternalUrl(shown.action!.url)}
            >
              <NavExternalIcon size={16} strokeWidth={1.75} aria-hidden="true" />
              {shown.action.label}
            </button>
          ) : null}
          {showRetry ? (
            <button type="button" onClick={onRetry}>
              <ImResetIcon size={16} strokeWidth={1.75} aria-hidden="true" />
              重试
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
