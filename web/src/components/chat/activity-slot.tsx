// 右侧「执行历史」面板和聊天底部状态行的挂载点（规格 §7）。
// 面板和状态行来自 components/activity（activity-panel 会话负责）；这里只保留
// 聊天栏自己画的「回合摘要」链接。

import { ChevronRight } from "lucide-react";
import s from "./activity-slot.module.css";

export { ActivityPanel as ActivityPanelSlot, ActivityLine as ActivityLineSlot } from "@/components/activity";

/** 回合结束后聊天里最终回复下面那一行：`用时 2 分 13 秒 · 运行 5 条命令 ›`。 */
export function TurnSummaryLink({ text, onOpen }: { text: string; onOpen: () => void }) {
  return (
    <button type="button" className={s.turnSummary} onClick={onOpen} title="在执行历史里查看这一轮">
      <span>{text}</span>
      <ChevronRight size={16} aria-hidden className={s.lineChevron} />
    </button>
  );
}

