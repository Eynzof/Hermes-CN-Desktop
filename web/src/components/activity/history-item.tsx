import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight, LoaderCircle, RotateCcw } from "lucide-react";
import { MarkdownText } from "@/components/chat/markdown-renderer";
import {
  KIND_LABEL,
  explainError,
  formatSpan,
  formatStepDuration,
  previewLines,
  stepText,
  thoughtLine,
  type ActivityEvent,
  type GroupRow,
  type HistoryGroup,
  type HistoryItem as HistoryItemData,
  type StateEvent,
  type StepRow,
} from "@/lib/activity";
import { useNow } from "@/lib/activity/use-steady-activity";
import { itemIcon } from "./activity-icons";
import { Collapse } from "./collapse";
import { TextBlock, ToolStepDetail } from "./tool-step-detail";
import s from "./history-item.module.css";

/** 组展开后先渲染这么多行，其余分帧补上：500+ 步的组展开也不卡。 */
const FIRST_ROWS = 60;
const ROWS_PER_FRAME = 120;
const MESSAGE_PREVIEW_LINES = 3;

/** 只有进行中的条目计时；结束了的显示固定时长。 */
function Elapsed({ since }: { since: number }) {
  const now = useNow(1000);
  const ms = Math.max(0, now - since);
  return <span className={s.timer}>进行中{ms >= 1000 ? ` · ${formatSpan(ms)}` : ""}</span>;
}

function useProgressiveCount(total: number): number {
  const [count, setCount] = useState(() => Math.min(total, FIRST_ROWS));
  useEffect(() => {
    if (count >= total) return undefined;
    const frame = requestAnimationFrame(() => setCount((c) => Math.min(total, c + ROWS_PER_FRAME)));
    return () => cancelAnimationFrame(frame);
  }, [count, total]);
  return Math.min(count, total);
}

function rowMeta(row: StepRow): ReactNode {
  const { event } = row;
  if (event.status === "running") return <Elapsed since={event.at} />;
  if (event.status === "error") return <span className={s.failed}>失败</span>;
  return formatStepDuration(event.durationMs);
}

const Row = memo(function Row({ row }: { row: GroupRow }) {
  const [open, setOpen] = useState(false);
  const isStep = row.type === "step";
  const label = isStep ? KIND_LABEL[row.kind] : "思考";
  const text = isStep ? stepText(row.event) : thoughtLine(row.event.text, 120);
  const status = isStep ? row.event.status : undefined;
  return (
    <li className={s.row} data-status={status} data-event-id={row.event.id}>
      <button
        type="button"
        className={s.rowHead}
        aria-expanded={open}
        data-activity-nav=""
        onClick={() => setOpen((v) => !v)}
      >
        <span className={s.rowLabel}>{label}</span>
        <span className={s.rowText}>{text}</span>
        <span className={s.rowMeta}>{isStep ? rowMeta(row) : null}</span>
      </button>
      <Collapse open={open} className={s.rowBody}>
        {() =>
          isStep ? (
            <ToolStepDetail event={row.event} childEvents={row.children} />
          ) : (
            <div className={s.thought}>{row.event.text}</div>
          )
        }
      </Collapse>
    </li>
  );
}, (prev, next) => sameRow(prev.row, next.row));

function GroupRows({ group }: { group: HistoryGroup }) {
  const count = useProgressiveCount(group.rows.length);
  const rows = group.rows.slice(0, count);
  return (
    <ul className={s.rows}>
      {rows.map((row) => (
        <Row key={row.event.id} row={row} />
      ))}
      {count < group.rows.length ? <li className={s.rowsPending}>还有 {group.rows.length - count} 项…</li> : null}
    </ul>
  );
}

function groupMeta(group: HistoryGroup): ReactNode {
  if (group.running > 0) {
    const running = group.rows.find((row) => row.type === "step" && row.event.status === "running");
    return running ? <Elapsed since={running.event.at} /> : null;
  }
  if (group.failures > 0) return <span className={s.failed}>{group.failures} 项失败</span>;
  return null;
}

const TABLE_RULE = /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
/** 占位符用私用区字符：表格里转义的竖线、行内代码。 */
const ESCAPED_PIPE = "";
const CODE_MARK = "";

/**
 * 哪些行是表格行：分隔行（|---|---|）上面那行和下面连续带竖线的行（GFM 允许省略首尾竖线），
 * 以及任何以竖线开头的行（被截断、没有结尾竖线的那种）。
 */
function tableRows(lines: readonly string[]): boolean[] {
  const rows = lines.map((line) => /^\s*\|/.test(line));
  lines.forEach((line, i) => {
    if (!line.includes("|") || !TABLE_RULE.test(line)) return;
    if (i > 0 && lines[i - 1].includes("|")) rows[i - 1] = true;
    for (let j = i + 1; j < lines.length && lines[j].includes("|"); j += 1) rows[j] = true;
  });
  return rows;
}

function tableCells(line: string): string {
  return line
    .replace(/\\\|/g, ESCAPED_PIPE)
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => cell.replaceAll(ESCAPED_PIPE, "|").trim())
    .filter(Boolean)
    .join(" · ");
}

/** 行内记号：链接、粗体、斜体、删除线、<br>、行内代码。代码里的 * 和 _ 原样保留。 */
function plainInline(text: string): string {
  const codes: string[] = [];
  const kept = text.replace(/`([^`]+)`/g, (_m, code: string) => `${CODE_MARK}${codes.push(code) - 1}${CODE_MARK}`);
  return kept
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a: string | undefined, b: string | undefined) => a ?? b ?? "")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)\*(?!\*)/g, "$1$2")
    .replace(/(^|[^\p{L}\p{N}_])_(?!\s)([^_\n]+?)_(?![\p{L}\p{N}_])/gu, "$1$2")
    .replace(new RegExp(`${CODE_MARK}(\\d+)${CODE_MARK}`, "g"), (_m, i: string) => codes[Number(i)] ?? "");
}

/**
 * 收起时的预览只是几行纯文本：去掉 Markdown 记号（**、*、_、~~、`、#、>、链接、代码围栏），
 * 表格行变成「格 · 格」、分隔行去掉，免得露出星号和竖线；展开后才交给 Markdown 渲染。
 */
export function plainPreview(text: string): string {
  const lines = text.split("\n");
  const rows = tableRows(lines);
  return lines
    .flatMap((line, i) => {
      if (TABLE_RULE.test(line) || FENCE.test(line)) return [];
      const plain = rows[i]
        ? tableCells(line)
        : line
            .replace(/^\s{0,3}#{1,6}\s+/, "")
            .replace(/^\s{0,3}>\s?/, "")
            .replace(/^(\s*)[-*+]\s+/, "$1· ")
            .replace(/^(\s*)\d+[.)]\s+/, "$1");
      return [plainInline(plain)];
    })
    .join("\n");
}

function MoreButton({ hidden, open, onToggle }: { hidden: number; open: boolean; onToggle: () => void }) {
  return (
    <button type="button" className={s.more} aria-expanded={open} onClick={onToggle}>
      {open ? "收起" : `展开 · 还有 ${hidden} 行`}
      <ChevronDown className={s.moreChevron} size={16} aria-hidden="true" />
    </button>
  );
}

/**
 * 收到/发出的消息：先显示前几行，「展开 · 还有 N 行 ▾」放在标题行右边（规格 §2.2）。
 * markdown：收起时去掉记号显示纯文本，展开后按 Markdown 渲染。
 */
function MessageItem({
  title,
  text,
  markdown,
  lines,
  frame,
  jump,
}: {
  title: string;
  text: string;
  markdown: boolean;
  lines: number;
  frame: "quote" | "card";
  jump: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { shown, hidden } = useMemo(
    () => previewLines(markdown ? plainPreview(text.trim()) : text.trim(), lines),
    [text, lines, markdown],
  );
  return (
    <>
      <div className={s.head}>
        <span className={s.title}>{title}</span>
        {hidden > 0 ? <MoreButton hidden={hidden} open={open} onToggle={() => setOpen((v) => !v)} /> : null}
        {jump}
      </div>
      <div className={frame === "quote" ? s.quote : s.card}>
        {open && markdown ? (
          <div className={s.markdown}>
            <MarkdownText text={text} />
          </div>
        ) : (
          <div className={s.previewText}>{open ? text.trim() : shown}</div>
        )}
      </div>
    </>
  );
}

/**
 * Agent 自己说的话：时间线上只占一行（去掉 Markdown 记号、压成一行、超长截断），
 * 点开才按 Markdown 显示全文。
 */
function Narration({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const line = useMemo(() => plainPreview(text.trim()).replace(/\s*\n+\s*/g, " "), [text]);
  return (
    <>
      <button
        type="button"
        className={s.narrationHead}
        aria-expanded={open}
        data-activity-nav=""
        title={open ? undefined : line}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={s.narrationText}>{line}</span>
        <ChevronRight className={s.chevron} size={16} aria-hidden="true" />
      </button>
      <Collapse open={open} className={s.markdown}>
        {() => <MarkdownText text={text} />}
      </Collapse>
    </>
  );
}

const STATE_TEXT = {
  waiting_user: "已暂停，等待你的决定",
  done: "已完成",
  error: "出错了",
  compacted: "已压缩上下文",
  interrupted: "已中断",
} as const;

/** ❗ 出错：中文原因，「原文」折叠，最后一项出错时给「重试」。 */
function ErrorState({ event, onRetry }: { event: StateEvent; onRetry?: (eventId: string) => void }) {
  const [open, setOpen] = useState(false);
  const { reason, raw } = useMemo(() => explainError(event.detail), [event.detail]);
  return (
    <>
      <div className={s.head}>
        <span className={s.title}>
          {STATE_TEXT.error}
          {reason !== STATE_TEXT.error ? <span className={s.detail}> · {reason}</span> : null}
        </span>
        {raw ? (
          <button type="button" className={s.more} aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            原文
            <ChevronDown className={s.moreChevron} size={16} aria-hidden="true" />
          </button>
        ) : null}
        {onRetry ? (
          <button type="button" className={s.retry} onClick={() => onRetry(event.id)}>
            <RotateCcw size={12} aria-hidden="true" />
            重试
          </button>
        ) : null}
      </div>
      <Collapse open={open && raw !== undefined} className={s.raw}>
        {() => <TextBlock text={raw ?? ""} tone="failed" label="错误原文" />}
      </Collapse>
    </>
  );
}

export interface HistoryItemProps {
  item: HistoryItemData;
  expanded: boolean;
  onToggle: (id: string) => void;
  onJumpToMessage?: (messageId: string) => void;
  /** 回合结束那一项后面接的总结：「用时 2 分 13 秒 · 运行 5 条命令」。 */
  turnSummary?: string;
  /** 首次渲染之后才到的新项：播放进入动画。 */
  entering?: boolean;
  /** 从聊天里点「用时 … ›」定位过来的那一项：短暂高亮。 */
  focused?: boolean;
  /** 出错那一项上的「重试」（面板只给最后一项出错时传）。 */
  onRetry?: (eventId: string) => void;
}

function JumpButton({ id, onJump }: { id: string; onJump?: (id: string) => void }) {
  if (!onJump) return null;
  return (
    <button type="button" className={s.jump} aria-label="在对话中定位" title="在对话中定位" onClick={() => onJump(id)}>
      <ArrowUpRight size={16} aria-hidden="true" />
    </button>
  );
}

function HistoryItemView({
  item,
  expanded,
  onToggle,
  onJumpToMessage,
  turnSummary,
  entering,
  focused,
  onRetry,
}: HistoryItemProps) {
  if (item.type === "divider") {
    return (
      <li className={s.divider} data-item-id={item.id} data-motion={entering ? "enter" : undefined}>
        <span>{item.label}</span>
      </li>
    );
  }
  const Icon = itemIcon(item);
  const running = item.type === "group" && item.status === "running";
  const tone =
    item.type === "group"
      ? item.status === "error"
        ? "error"
        : item.status === "running"
          ? "running"
          : undefined
      : item.type === "state"
        ? item.event.state
        : item.type === "sent"
          ? "sent"
          : undefined;

  let body: ReactNode;
  switch (item.type) {
    case "received":
      body = (
        <MessageItem
          title={item.event.steer ? "收到你的补充" : "收到你的消息"}
          text={item.event.text}
          markdown={false}
          lines={MESSAGE_PREVIEW_LINES}
          frame="quote"
          jump={<JumpButton id={item.event.id} onJump={onJumpToMessage} />}
        />
      );
      break;
    case "sent":
      body = (
        <MessageItem
          title="发送到对话"
          text={item.event.text}
          markdown
          lines={4}
          frame="card"
          jump={<JumpButton id={item.event.id} onJump={onJumpToMessage} />}
        />
      );
      break;
    case "narration":
      body = <Narration text={item.event.text} />;
      break;
    case "state": {
      if (item.event.state === "error") {
        body = <ErrorState event={item.event} onRetry={onRetry} />;
        break;
      }
      const detail = item.event.state === "done" ? turnSummary : item.event.detail;
      body = (
        <div className={s.head}>
          <span className={s.title}>
            {STATE_TEXT[item.event.state]}
            {detail ? <span className={s.detail}> · {detail}</span> : null}
          </span>
        </div>
      );
      break;
    }
    case "group":
      body = (
        <>
          <button
            type="button"
            className={s.groupHead}
            aria-expanded={expanded}
            data-activity-nav=""
            onClick={() => onToggle(item.id)}
          >
            <span className={s.summary}>{item.summary}</span>
            <span className={s.groupMeta}>{groupMeta(item)}</span>
            <ChevronRight className={s.chevron} size={16} aria-hidden="true" />
          </button>
          <Collapse open={expanded}>{() => <GroupRows group={item} />}</Collapse>
        </>
      );
      break;
  }

  return (
    <li
      className={s.item}
      data-item-id={item.id}
      data-tone={tone}
      data-focus={focused ? "true" : undefined}
      data-motion={entering ? "enter" : undefined}
    >
      <span className={s.icon} aria-hidden="true">
        {running ? <LoaderCircle className={s.spin} size={16} /> : Icon ? <Icon size={16} /> : null}
      </span>
      <div className={s.content}>{body}</div>
    </li>
  );
}

/**
 * 适配器每次都重新生成事件对象，这里按显示用到的字段比较。args 按引用比
 * （来自消息里的 input，消息没变时引用不变）。
 */
export function sameEvent(a: ActivityEvent, b: ActivityEvent): boolean {
  if (a === b) return true;
  if (a.kind !== b.kind || a.id !== b.id || a.at !== b.at) return false;
  switch (a.kind) {
    case "tool": {
      const t = b as typeof a;
      return (
        a.status === t.status &&
        a.durationMs === t.durationMs &&
        a.result === t.result &&
        a.name === t.name &&
        a.description === t.description &&
        a.parentId === t.parentId &&
        a.args === t.args
      );
    }
    case "user":
      return a.text === (b as typeof a).text && a.steer === (b as typeof a).steer;
    case "assistant_text":
      return a.text === (b as typeof a).text && a.final === (b as typeof a).final;
    case "reasoning":
      return a.text === (b as typeof a).text;
    case "state":
      return a.state === (b as typeof a).state && a.detail === (b as typeof a).detail;
  }
}

function sameRow(a: GroupRow, b: GroupRow): boolean {
  if (a === b) return true;
  if (!sameEvent(a.event, b.event)) return false;
  if (a.type !== "step" || b.type !== "step") return a.type === b.type;
  return a.children.length === b.children.length && a.children.every((child, j) => sameEvent(child, b.children[j]));
}

function sameItem(a: HistoryItemData, b: HistoryItemData): boolean {
  if (a === b) return true;
  if (a.type !== b.type || a.id !== b.id) return false;
  if (a.type === "group" && b.type === "group") {
    return (
      a.summary === b.summary &&
      a.status === b.status &&
      a.rows.length === b.rows.length &&
      a.rows.every((row, i) => sameRow(row, b.rows[i]))
    );
  }
  if (a.type === "divider" && b.type === "divider") return a.label === b.label;
  return "event" in a && "event" in b && sameEvent(a.event, b.event);
}

/**
 * 时间线一项。groupHistory 每次都生成新对象，这里按内容比较：流式更新时只有
 * 真正变了的那一项重渲染。
 */
export const HistoryItem = memo(HistoryItemView, (prev, next) =>
  prev.expanded === next.expanded &&
  prev.onToggle === next.onToggle &&
  prev.onJumpToMessage === next.onJumpToMessage &&
  prev.turnSummary === next.turnSummary &&
  prev.entering === next.entering &&
  prev.focused === next.focused &&
  prev.onRetry === next.onRetry &&
  sameItem(prev.item, next.item),
);
