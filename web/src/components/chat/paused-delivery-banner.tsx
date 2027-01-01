import { useState } from "react";
import { Alert, Button } from "@hermes/shared-ui";
import type { OutboxNotice } from "@hermes/gateway-client";
import s from "./route-guard-banners.module.css";

export function PausedDeliveryBanner({ notice, onDismiss }: { notice: OutboxNotice; onDismiss: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const message = notice.paused === "unknown"
    ? "本轮执行结果未知，后续消息可能仍在等待。清除本地记录不会重发消息或更改内核队列。"
    : notice.rewind_confirmed
      ? "会话已回退，但后续消息未发送。请核对记录和模型后重新提交。"
      : notice.branch_confirmed
        ? "原会话已保留为分支，后续操作未完成。请先核对会话记录。"
        : "无法确认上次操作的结果，请先核对会话记录。";
  return (
    <Alert
      tone="warning"
      size="sm"
      layout="inline"
      role="alert"
      className={s.banner}
      data-testid="paused-delivery-banner"
      actions={
        <Button
          variant="outline"
          size="sm"
          loading={busy}
          onClick={async () => {
            setBusy(true);
            setFailed(false);
            try { await onDismiss(); }
            catch { setFailed(true); }
            finally { setBusy(false); }
          }}
        >
          已核对，清除本地记录
        </Button>
      }
    >
      <span>{message}{failed && " 清除失败，请重试。"}</span>
    </Alert>
  );
}
