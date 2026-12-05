import { useState, type ReactNode } from "react";
import { ChevronRight, Hand, LoaderCircle, Square } from "lucide-react";
import { formatSpan, type ActivityEvent } from "@/lib/activity";
import { useNow, useSteadyActivity } from "@/lib/activity/use-steady-activity";
import s from "./activity-line.module.css";

/** 与上一段文字的公共前缀长度（按字符，不拆代理对）。 */
export function commonPrefixLength(a: string, b: string): number {
  const x = Array.from(a);
  const y = Array.from(b);
  let i = 0;
  while (i < x.length && i < y.length && x[i] === y[i]) i += 1;
  return x.slice(0, i).join("").length;
}

/**
 * 逐字过渡：文字切换时公共前缀原地不动，只有变了的后半段淡入。
 * 「正在运行 pnpm check」→「正在运行 pnpm build」只有 build 在动。
 */
function TransitionText({ text }: { text: string }) {
  const [state, setState] = useState({ text, prefix: text.length, version: 0 });
  if (state.text !== text) {
    // 渲染期间按新 props 派生状态（React 允许，且只会多渲染这一个组件）。
    setState({ text, prefix: commonPrefixLength(state.text, text), version: state.version + 1 });
  }
  const prefix = state.text === text ? state.prefix : commonPrefixLength(state.text, text);
  const head = text.slice(0, prefix);
  const tail = text.slice(prefix);
  return (
    <span className={s.text}>
      {head}
      {tail ? (
        <span key={state.version} className={state.version > 0 ? s.fresh : undefined}>
          {tail}
        </span>
      ) : null}
    </span>
  );
}

/** 只有这个小组件每秒重渲染；整行不动。 */
function Timer({ since }: { since: number }) {
  const now = useNow(1000);
  const ms = now - since;
  if (ms < 1000) return null;
  return (
    <span className={s.timer} aria-hidden="true">
      {" · "}
      {formatSpan(ms)}
    </span>
  );
}

export interface ActivityLineProps {
  /** 这个会话的事件（session-2 的适配器 toActivityEvents 给出）。 */
  events: readonly ActivityEvent[] | undefined;
  /** 回复是否在进行中。不传时看事件本身：回合没结束就算在进行。 */
  running?: boolean;
  /** 点这一行：打开右侧执行历史。 */
  onOpen?: () => void;
  /** 传了就在右边显示「停止」。 */
  onStop?: () => void;
  /** chat：聊天底部那一行（ui 13）；list：会话列表第二行（meta 12，单行截断、无图标）。 */
  variant?: "chat" | "list";
  /** 不在进行时显示的内容（会话列表里的结果摘要）；不传就什么都不渲染。 */
  idleText?: ReactNode;
  className?: string;
}

/**
 * 一行稳定的状态：`◐ 正在运行 pnpm check · 21 秒`。
 * 防抖规则见 lib/activity/steady.ts：每步至少 700ms、常规步骤合并、重要步骤保证轮到。
 */
export function ActivityLine({ events, running, onOpen, onStop, variant = "chat", idleText, className }: ActivityLineProps) {
  const step = useSteadyActivity(events);
  const active = running ?? step !== null;

  if (!active) {
    if (idleText === undefined || idleText === null || idleText === false) return null;
    return (
      <div className={[s.line, className].filter(Boolean).join(" ")} data-variant={variant} data-state="idle">
        <span className={s.text}>{idleText}</span>
      </div>
    );
  }

  const text = step?.text ?? "正在处理";
  const waiting = step?.waiting === true;
  const since = step?.sinceMs;
  const icon =
    variant === "list" ? null : waiting ? (
      <Hand className={s.icon} size={16} aria-hidden="true" />
    ) : (
      <LoaderCircle className={`${s.icon} ${s.spin}`} size={16} aria-hidden="true" />
    );
  const body = (
    <>
      {icon}
      <TransitionText text={text} />
      {!waiting && since !== undefined ? <Timer since={since} /> : null}
    </>
  );

  return (
    <div
      className={[s.line, className].filter(Boolean).join(" ")}
      data-variant={variant}
      data-state={waiting ? "waiting" : "running"}
      role="status"
      aria-live="polite"
    >
      {onOpen ? (
        <button type="button" className={s.main} onClick={onOpen} title="打开执行历史">
          {body}
          {variant === "chat" ? <ChevronRight className={s.chevron} size={16} aria-hidden="true" /> : null}
        </button>
      ) : (
        <span className={s.main}>{body}</span>
      )}
      {onStop ? (
        <button type="button" className={s.stop} onClick={onStop}>
          <Square size={12} aria-hidden="true" />
          停止
        </button>
      ) : null}
    </div>
  );
}
