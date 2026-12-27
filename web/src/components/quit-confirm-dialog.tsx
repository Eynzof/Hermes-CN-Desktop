import { useEffect, useState } from "react";
import { SysWarnIcon } from "@hermes/icons";
import { Button, Dialog } from "@hermes/shared-ui";
import type { QuitConfirmPayload } from "@/lib/runtime";
import { formatQuitConfirmSummary } from "@/lib/background-service";
import s from "./quit-confirm-dialog.module.css";

/**
 * Confirmation modal shown when the user explicitly requests "停止后台服务并完全退出"
 * while IM gateways or background tasks are actively running.
 */
export function QuitConfirmDialog() {
  const [payload, setPayload] = useState<QuitConfirmPayload | null>(null);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const subscribe = window.hermesDesktop?.onQuitConfirmRequested;
    if (typeof subscribe !== "function") return;
    return subscribe((next) => {
      setDontAskAgain(false);
      setSubmitting(false);
      setPayload(next);
    });
  }, []);

  const handleStayInBackground = () => {
    if (submitting) return;
    setPayload(null);
    void window.hermesDesktop?.backgroundCancelQuit?.({ keepInBackground: true }).catch(() => {});
  };

  const handleConfirmQuit = async () => {
    if (submitting) return;
    setSubmitting(true);
    try {
      await window.hermesDesktop?.backgroundConfirmQuit?.({ dontAskAgain });
    } catch {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root
      open={payload !== null}
      onOpenChange={(open) => {
        if (!open) handleStayInBackground();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} />
        <Dialog.Content className={s.content} aria-describedby="quit-confirm-desc">
          <div className={s.header}>
            <span className={s.iconWrap} aria-hidden="true">
              <SysWarnIcon size={20} />
            </span>
            <div className={s.titleGroup}>
              <Dialog.Title className={s.title}>停止后台服务并完全退出？</Dialog.Title>
              <Dialog.Description id="quit-confirm-desc" className={s.desc}>
                {payload ? formatQuitConfirmSummary(payload) : ""}
              </Dialog.Description>
            </div>
          </div>

          <div className={s.hintBox}>
            提示：关闭主窗口时默认只会转入状态栏后台常驻，不会中断 IM 消息回复或定时任务。
          </div>

          <label className={s.checkboxRow}>
            <input
              type="checkbox"
              checked={dontAskAgain}
              onChange={(event) => setDontAskAgain(event.target.checked)}
              disabled={submitting}
            />
            <span>下次不再提示</span>
          </label>

          <div className={s.actions}>
            <Button
              variant="solid"
              tone="accent"
              disabled={submitting}
              onClick={handleStayInBackground}
            >
              继续留在后台（推荐）
            </Button>
            <Button
              variant="outline"
              tone="danger"
              disabled={submitting}
              onClick={() => void handleConfirmQuit()}
            >
              {submitting ? "正在停止后台服务…" : "停止后台并完全退出"}
            </Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
