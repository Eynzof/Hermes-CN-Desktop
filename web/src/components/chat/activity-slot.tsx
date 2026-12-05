// 右侧「执行历史」面板和聊天底部状态行的挂载点（规格 §7）。
//
// 正式组件由 components/activity/ 提供（activity-panel 会话负责）。在它合入之前，
// 这里用 lib/activity 的纯函数画一个够用的简版，接口与正式组件一致：
//   <ActivityPanelSlot events running focusId onClose />
//   <ActivityLineSlot events running onOpen />
// 正式组件到了以后，只需把下面两个实现换成 re-export。

import { useEffect, useMemo, useRef } from "react";
import { ChevronRight, History, X } from "lucide-react";
import {
  groupHistory,
  stepText,
  thoughtLine,
  toolActivityText,
  type ActivityEvent,
  type HistoryItem,
} from "@/lib/activity";
import s from "./activity-slot.module.css";

export interface ActivityPanelSlotProps {
  events: readonly ActivityEvent[];
  running: boolean;
  /** 打开时滚到这个事件（回合第一个事件的 id）。 */
  focusId?: string;
  onClose: () => void;
}

export interface ActivityLineSlotProps {
  events: readonly ActivityEvent[];
  running: boolean;
  onOpen: () => void;
}

/** 简版面板里的叙述只看一行：去掉 Markdown 记号（表格竖线、标题、强调、代码围栏、链接）。 */
export function plainLine(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*\|?\s*:?-{2,}.*$/gm, " ")
    .replace(/[|#>*_`~]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function itemText(item: HistoryItem): string {
  switch (item.type) {
    case "received":
      return item.event.steer ? `补充：${item.event.text}` : `收到：${item.event.text}`;
    case "narration":
    case "sent":
      return plainLine(item.event.text);
    case "state":
      return item.event.detail ? `出错：${item.event.detail}` : "出错";
    case "divider":
      return item.label;
    case "group":
      return item.summary;
  }
}

function containsEvent(item: HistoryItem, id: string): boolean {
  if (item.type !== "group") return "event" in item && item.event.id === id;
  return item.rows.some((row) => row.event.id === id);
}

export function ActivityPanelSlot({ events, running, focusId, onClose }: ActivityPanelSlotProps) {
  const items = useMemo(() => groupHistory(events), [events]);
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusId) return;
    const target = scrollRef.current?.querySelector(`[data-focus="true"]`);
    target?.scrollIntoView({ block: "start" });
  }, [focusId]);

  return (
    <aside className={s.panel} aria-label="执行历史">
      <header className={s.header}>
        <span className={s.title}>
          <History size={16} aria-hidden />
          执行历史
        </span>
        <button className={s.close} type="button" onClick={onClose} aria-label="关闭执行历史">
          <X size={16} aria-hidden />
        </button>
      </header>
      <div className={s.scroll} ref={scrollRef}>
        {items.length === 0 ? <p className={s.empty}>{running ? "正在开始…" : "这个会话还没有执行记录"}</p> : null}
        {items.map((item) => (
          <div
            key={item.id}
            className={s.item}
            data-type={item.type}
            data-status={item.type === "group" ? item.status : undefined}
            data-focus={focusId && containsEvent(item, focusId) ? "true" : undefined}
          >
            <div className={s.itemTitle}>{itemText(item)}</div>
            {item.type === "group" && item.rows.length > 1 ? (
              <ul className={s.rows}>
                {item.rows.map((row) => (
                  <li key={row.event.id} data-status={row.type === "step" ? row.event.status : undefined}>
                    {row.type === "step" ? stepText(row.event) : `思考：${thoughtLine(row.event.text)}`}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ))}
      </div>
    </aside>
  );
}

/** 回复进行中，聊天底部那一行「正在做什么」。 */
export function currentActivityText(events: readonly ActivityEvent[]): string {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event.kind === "tool" && event.status === "running") return toolActivityText(event);
    if (event.kind === "user" && !event.steer) break;
  }
  const last = events.at(-1);
  if (!last || last.kind === "user") return "正在思考";
  if (last.kind === "reasoning") return "正在思考";
  if (last.kind === "assistant_text") return "正在回复";
  return "正在处理";
}

export function ActivityLineSlot({ events, running, onOpen }: ActivityLineSlotProps) {
  if (!running) return null;
  return (
    <button type="button" className={s.line} onClick={onOpen} aria-label="打开执行历史">
      <span className={s.lineDot} aria-hidden />
      <span className={s.lineText}>{currentActivityText(events)}</span>
      <ChevronRight size={16} aria-hidden className={s.lineChevron} />
    </button>
  );
}

/** 回合结束后聊天里最终回复下面那一行：`用时 2 分 13 秒 · 运行 5 条命令 ›`。 */
export function TurnSummaryLink({ text, onOpen }: { text: string; onOpen: () => void }) {
  return (
    <button type="button" className={s.turnSummary} onClick={onOpen} title="在执行历史里查看这一轮">
      <span>{text}</span>
      <ChevronRight size={16} aria-hidden className={s.lineChevron} />
    </button>
  );
}
