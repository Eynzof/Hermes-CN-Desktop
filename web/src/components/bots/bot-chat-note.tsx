import { useState } from "react";
import { SysInfoIcon } from "@hermes/icons";
import { readUiValue, writeUiValue } from "@/lib/ui-store";
import s from "./bots.module.css";

const DISMISSED_KEY = "hermes.bot-chat-note-dismissed";

/**
 * 常驻对话顶部的说明，关掉后不再出现。
 *
 * 第二句是已知限制：别的智能体叫它干活时，那一轮跑在内核网关里，碰到要审批的命令，
 * 桌面端收不到审批请求，内核等 300 秒后自动拒绝。要修得改 Core，1.0.3 先说明。
 */
export function BotChatNote({ label }: { label: string }) {
  const [dismissed, setDismissed] = useState(() => readUiValue<boolean>(DISMISSED_KEY, false));
  if (dismissed) return null;
  return (
    <div className={s.chatNote} role="note">
      <SysInfoIcon size={12} aria-hidden="true" />
      <div className={s.chatNoteText}>
        这是和 {label} 的常驻对话，一直用这一个；输入 /new 会压缩上下文，不会另开新对话。
        在这里说「问问 @某某……」，它会去找别的智能体，对方回完再告诉你。
        <br />
        别的智能体在后台叫它干活时，如果碰到需要你批准的命令，这里看不到，5 分钟后会自动拒绝。
      </div>
      <button
        type="button"
        className={s.chatNoteClose}
        onClick={() => {
          writeUiValue(DISMISSED_KEY, true);
          setDismissed(true);
        }}
      >
        知道了
      </button>
    </div>
  );
}
